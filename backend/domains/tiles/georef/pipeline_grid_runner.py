# -*- coding: utf-8 -*-
"""大范围分幅 AI 影像重建一键流水线 Stages 1–3 并行执行器。

职责：
- Stage 1 (`prepare`)：在线底图 `export_tiled_pngs` 或自有 GeoTIFF `slice_geotiff_to_grid`，
  并一次性落盘全部子图参照 PNG 与 `manifest.georef-grid.json` 到检查点；
- Stage 2 (`generate`)：按 `GEOREF_TILE_CONCURRENCY`（1..16，默认 9）并行调用生图 API，
  单幅瞬时错误（429/502/503/504）自动退避重试 1 次；单幅成功立即落盘检查点；
  波次结束后精准退还失败/未执行子图的预扣额度；若存在失败幅则保留已完成成果并支持
  40 分钟窗口内仅补跑失败幅（零重复扣费）；
- Stage 3 (`restore`)：调用 `stitch_grid_to_geotiff` 无缝融合拼接并写入 `raster_cache`。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, List, Optional, Tuple

from fastapi.concurrency import run_in_threadpool

from api.auth.quota import (
    _consume_api_quota_sync,
    _precheck_api_quota_sync,
    _refund_api_quota_sync,
    quota_exceeded_detail,
)
from config import get_int
from core.log_sanitizer import sanitize_log_text

from .ai_generate_engine import AiImageUpstreamError, _redact_token, generate_image_via_api
from .ai_generate_router import _acquire_ai_gen_slot
from .grid_engine import (
    GridManifest,
    export_tiled_pngs,
    slice_geotiff_to_grid,
)
from .grid_mosaic import stitch_grid_to_geotiff
from .metadata import GeorefMetadata
from .pipeline_checkpoint import (
    PipelineCheckpointRecord,
    read_checkpoint_grid_gen_bytes,
    read_checkpoint_grid_ref_bytes,
    save_checkpoint_grid_prepare,
    save_checkpoint_grid_tile_gen,
    save_checkpoint_restore,
)
from .raster_cache import StagedRasterRecord, get_staged_raster, put_staged_raster, touch_staged_raster
from .router import _acquire_georef_slot

logger = logging.getLogger(__name__)
_TRANSIENT_UPSTREAM_CODES = frozenset({429, 502, 503, 504})


def _sync_tile_grid_counts(job: Any, tiles_state: List[Dict[str, Any]], cols: int, rows: int, overlap: float, blend_mode: str) -> None:
    completed = sum(1 for t in tiles_state if t["status"] == "done")
    failed = sum(1 for t in tiles_state if t["status"] == "error")
    running = sum(1 for t in tiles_state if t["status"] == "running")
    job.tile_grid = {
        "cols": cols, "rows": rows, "total": len(tiles_state),
        "overlap_ratio": overlap, "blend_mode": blend_mode,
        "completed": completed, "failed": failed, "running": running,
        "tiles": [dict(t) for t in tiles_state],
    }


async def run_tiled_pipeline_stages(
    job: Any,
    *,
    mark_stage_running,
    mark_stage_done,
    get_stage,
    append_warning,
    finish_failed,
    source_mode: str,
    tile_url_template: str,
    tiled_plan: Optional[Dict[str, Any]],
    basemap_name: str,
    geotiff_bytes: Optional[bytes],
    geotiff_filename: str,
    geotiff_max_edge: int,
    output_name: str,
    task_preset: str,
    prompt: str,
    ai_mode: str,
    target_url: str,
    target_token: str,
    target_model: str,
    target_protocol: str,
    size: str,
    merged_extra: Optional[Dict[str, Any]],
    username: str,
    role: str,
    unit_quota_cost: int,
    grid_cols: int,
    grid_rows: int,
    overlap_ratio: float,
    blend_mode: str,
    exported_at: str,
    resume_checkpoint: Optional[PipelineCheckpointRecord],
    resume_from_stage: Optional[str],
) -> Optional[Tuple[StagedRasterRecord, bytes, GeorefMetadata, str, str, str]]:
    """执行分幅流水线 Stages 1–3；失败已处理则返回 None，成功返回 Stage 4 所需元组。"""
    local_token = str(target_token or "")
    local_url = str(target_url or "")
    skip_prepare = bool(resume_checkpoint and resume_from_stage in {"generate", "restore", "vectorize"})
    skip_generate = bool(resume_checkpoint and resume_from_stage in {"restore", "vectorize"})
    skip_restore = bool(resume_checkpoint and resume_from_stage == "vectorize")

    # ── Stage 1: prepare ──
    manifest: GridManifest
    stem: str
    ref_bytes_map: Dict[str, bytes] = {}
    if skip_prepare and resume_checkpoint is not None and resume_checkpoint.grid_manifest_dict:
        manifest = GridManifest.model_validate(resume_checkpoint.grid_manifest_dict)
        stem = resume_checkpoint.stem
        job.ref_preview_data_url = resume_checkpoint.ref_preview_data_url
        prep_stage = get_stage(job, "prepare")
        prep_stage.status = "done"
        prep_stage.elapsed_ms = 0
        prep_stage.detail = f"复用分幅参照 · {resume_checkpoint.prepare_detail}".strip(" ·")
    elif source_mode == "basemap":
        mark_stage_running(job, "prepare", f"正在切分 {grid_cols}×{grid_rows} 分幅参照影像…")
        assert tiled_plan is not None
        async with _acquire_georef_slot():
            exp = await export_tiled_pngs(
                tile_url_template, tiled_plan, basemap_name=basemap_name,
                exported_at=exported_at, stem_seed=output_name,
            )
        manifest = exp["manifest"]
        stem = exp["stem"]
        info = exp["info"]
        job.ref_preview_data_url = exp["ref_preview_data_url"]
        if isinstance(info.get("planned_zoom"), int) and int(info["zoom"]) < int(info["planned_zoom"]):
            append_warning(job, f"所选底图在 z{info['planned_zoom']} 无有效影像，已自动回退至 z{info['zoom']}")
        ref_bytes_map = {t["tile_id"]: t["png_bytes"] for t in exp["tiles"]}
        detail = f"{grid_cols}×{grid_rows}（{len(exp['tiles'])}幅）· z{info['zoom']} · {info['mosaic_w']}×{info['mosaic_h']}"
        mark_stage_done(job, "prepare", detail)
        await run_in_threadpool(
            save_checkpoint_grid_prepare, job.job_id, job.owner_subject,
            tiles=exp["tiles"], manifest_dict=manifest.model_dump(),
            stem=stem, ref_preview_data_url=job.ref_preview_data_url,
            detail=detail, elapsed_ms=get_stage(job, "prepare").elapsed_ms,
        )
    else:
        mark_stage_running(job, "prepare", f"正在将 GeoTIFF 切分为 {grid_cols}×{grid_rows} 标准图幅…")
        assert geotiff_bytes is not None
        async with _acquire_georef_slot():
            exp = await run_in_threadpool(
                slice_geotiff_to_grid, geotiff_bytes,
                filename=output_name or geotiff_filename,
                grid_cols=grid_cols, grid_rows=grid_rows,
                max_edge=geotiff_max_edge, overlap_ratio=overlap_ratio, exported_at=exported_at,
            )
        manifest = exp["manifest"]
        stem = exp["stem"]
        info = exp["info"]
        job.ref_preview_data_url = exp["ref_preview_data_url"]
        ref_bytes_map = {t["tile_id"]: t["png_bytes"] for t in exp["tiles"]}
        detail = f"{grid_cols}×{grid_rows}（{len(exp['tiles'])}幅）· {info['mosaic_w']}×{info['mosaic_h']}"
        mark_stage_done(job, "prepare", detail)
        await run_in_threadpool(
            save_checkpoint_grid_prepare, job.job_id, job.owner_subject,
            tiles=exp["tiles"], manifest_dict=manifest.model_dump(),
            stem=stem, ref_preview_data_url=job.ref_preview_data_url,
            detail=detail, elapsed_ms=get_stage(job, "prepare").elapsed_ms,
        )

    existing_gen_map: Dict[str, bytes] = {}
    tiles_state: List[Dict[str, Any]] = []
    for spec in manifest.tiles:
        reused = None
        if resume_checkpoint is not None:
            reused = await run_in_threadpool(read_checkpoint_grid_gen_bytes, resume_checkpoint, spec.tile_id)
        if reused:
            existing_gen_map[spec.tile_id] = reused
            meta_info = (resume_checkpoint.tile_gen_meta or {}).get(spec.tile_id) or {}
            tiles_state.append({
                "id": spec.tile_id, "row": spec.row, "col": spec.col, "status": "done",
                "error": "", "width": int(meta_info.get("width") or 0), "height": int(meta_info.get("height") or 0),
            })
        else:
            tiles_state.append({
                "id": spec.tile_id, "row": spec.row, "col": spec.col, "status": "pending",
                "error": "", "width": 0, "height": 0,
            })
    _sync_tile_grid_counts(job, tiles_state, manifest.grid_cols, manifest.grid_rows, manifest.overlap_ratio, blend_mode)

    # ── Stage 2: parallel generate ──
    protocol_used = resume_checkpoint.protocol_used if resume_checkpoint else target_protocol
    text_note = ""
    pending_specs = [spec for spec in manifest.tiles if spec.tile_id not in existing_gen_map]
    if skip_generate and not pending_specs:
        if resume_checkpoint and resume_checkpoint.quota_snapshot:
            job.quota = resume_checkpoint.quota_snapshot
        job.ai_preview_data_url = resume_checkpoint.ai_preview_data_url if resume_checkpoint else ""
        gen_stage = get_stage(job, "generate")
        gen_stage.status = "done"
        gen_stage.elapsed_ms = 0
        gen_stage.detail = f"复用 {len(existing_gen_map)} 幅已生成子图（不重复扣费）"
    else:
        mark_stage_running(job, "generate", f"并行生图 {len(existing_gen_map)}/{len(manifest.tiles)}（待处理 {len(pending_specs)} 幅）…")
        precharged_total = 0
        if ai_mode == "platform" and unit_quota_cost > 0 and pending_specs:
            need_cost = unit_quota_cost * len(pending_specs)
            precheck = await asyncio.to_thread(_precheck_api_quota_sync, username, role, job.owner_subject, need_cost)
            if not precheck.get("sufficient", True):
                detail = quota_exceeded_detail(precheck, role)
                job.quota = {k: precheck.get(k) for k in ("limit", "used", "remaining", "usage_date", "quota_subject")}
                finish_failed("generate", detail["message"], "QUOTA_EXCEEDED")
                return None
            charged = await asyncio.to_thread(
                _consume_api_quota_sync, username, role, job.owner_subject,
                cost=need_cost, action="georef_ai_generate_grid", cap_on_exceed=False,
            )
            if not charged.get("allowed", True):
                detail = quota_exceeded_detail(charged, role)
                job.quota = {k: charged.get(k) for k in ("limit", "used", "remaining", "usage_date", "quota_subject")}
                finish_failed("generate", detail["message"], "QUOTA_EXCEEDED")
                return None
            job.quota = charged
            precharged_total = need_cost

        concurrency = get_int("GEOREF_TILE_CONCURRENCY", 9, minimum=1, maximum=16)
        tile_sem = asyncio.Semaphore(concurrency)
        state_by_id = {t["id"]: t for t in tiles_state}
        newly_succeeded = 0
        failed_ids: List[str] = []

        async def _gen_one(spec) -> None:
            nonlocal newly_succeeded, protocol_used
            ts = state_by_id[spec.tile_id]
            async with tile_sem:
                if job.state == "cancelled":
                    return
                ts["status"] = "running"
                _sync_tile_grid_counts(job, tiles_state, manifest.grid_cols, manifest.grid_rows, manifest.overlap_ratio, blend_mode)
                ref_bytes = ref_bytes_map.get(spec.tile_id)
                if not ref_bytes and resume_checkpoint is not None:
                    ref_bytes = await run_in_threadpool(read_checkpoint_grid_ref_bytes, resume_checkpoint, spec.tile_id)
                if not ref_bytes:
                    ts["status"] = "error"
                    ts["error"] = "参照子图缺失"
                    failed_ids.append(spec.tile_id)
                    _sync_tile_grid_counts(job, tiles_state, manifest.grid_cols, manifest.grid_rows, manifest.overlap_ratio, blend_mode)
                    return

                last_err = ""
                for attempt in range(2):
                    try:
                        async with _acquire_ai_gen_slot():
                            gen = await generate_image_via_api(
                                api_url=local_url, api_token=local_token, ref_bytes=ref_bytes,
                                ref_filename=spec.image_filename, prompt=prompt, model=target_model,
                                protocol=target_protocol, size=size, extra_body=merged_extra or {},
                            )
                        gb = gen["image_bytes"]
                        protocol_used = gen["protocol_used"]
                        existing_gen_map[spec.tile_id] = gb
                        await run_in_threadpool(
                            save_checkpoint_grid_tile_gen, job.job_id, job.owner_subject,
                            tile_id=spec.tile_id, gen_bytes=gb, gen_mime_type=gen["mime_type"],
                            width=gen["width"], height=gen["height"], protocol_used=protocol_used,
                            quota_charged=(ai_mode == "platform" and unit_quota_cost > 0),
                        )
                        newly_succeeded += 1
                        ts["status"] = "done"
                        ts["width"] = int(gen["width"])
                        ts["height"] = int(gen["height"])
                        ts["error"] = ""
                        break
                    except asyncio.CancelledError:
                        raise
                    except AiImageUpstreamError as exc:
                        last_err = _redact_token(str(exc), local_token)[:120]
                        if attempt == 0 and exc.upstream_status in _TRANSIENT_UPSTREAM_CODES:
                            await asyncio.sleep(2.0)
                            continue
                        break
                    except Exception as exc:
                        last_err = _redact_token(str(exc), local_token)[:120]
                        break

                if ts["status"] != "done":
                    ts["status"] = "error"
                    ts["error"] = last_err or "生图失败"
                    failed_ids.append(spec.tile_id)
                _sync_tile_grid_counts(job, tiles_state, manifest.grid_cols, manifest.grid_rows, manifest.overlap_ratio, blend_mode)
                g = job.tile_grid
                get_stage(job, "generate").detail = f"并行生图 {g['completed']}/{g['total']}（进行中 {g['running']} · 失败 {g['failed']}）"

        try:
            await asyncio.gather(*(_gen_one(sp) for sp in pending_specs))
        finally:
            local_token = ""
            local_url = ""
            if ai_mode == "platform" and precharged_total > 0:
                refund = max(0, precharged_total - newly_succeeded * unit_quota_cost)
                if refund > 0:
                    try:
                        ref_quota = await asyncio.to_thread(_refund_api_quota_sync, username, role, refund, job.owner_subject)
                        if isinstance(ref_quota, dict):
                            job.quota = ref_quota
                    except Exception:
                        logger.warning("分幅流水线退还失败子图额度异常：%s refund=%d", job.job_id, refund)

        if job.state == "cancelled":
            return None
        if failed_ids:
            done_cnt = len(manifest.tiles) - len(failed_ids)
            sample = ", ".join(sorted(failed_ids)[:4])
            finish_failed(
                "generate",
                f"已完成 {done_cnt}/{len(manifest.tiles)} 幅，失败 {len(failed_ids)} 幅（{sample}）；"
                "失败子图额度已自动退还，40 分钟内续跑仅补跑失败子图。",
                "GRID_PARTIAL_FAILED",
            )
            return None
        mark_stage_done(job, "generate", f"{len(manifest.tiles)}/{len(manifest.tiles)} 幅生成完成 · {protocol_used}")

    # ── Stage 3: stitch & restore GeoTIFF ──
    if skip_restore and resume_checkpoint is not None:
        hit = await run_in_threadpool(get_staged_raster, resume_checkpoint.staged_raster_id, job.owner_subject)
        if hit is None:
            raise ValueError("关联的暂存 GeoTIFF 已过期，请从拼接回注阶段续跑")
        rec, tif_bytes = hit
        touched = await run_in_threadpool(touch_staged_raster, rec.raster_id, job.owner_subject)
        if not touched:
            raise ValueError("关联的暂存 GeoTIFF 已过期，请从拼接回注阶段续跑")
        rs = get_stage(job, "restore")
        rs.status = "done"
        rs.elapsed_ms = 0
        rs.detail = f"复用拼接 GeoTIFF · {rec.width}×{rec.height}"
    else:
        mark_stage_running(job, "restore", f"正在无缝拼接 {len(existing_gen_map)} 幅子图并回注 GeoTIFF…")
        async with _acquire_georef_slot():
            stitched = await run_in_threadpool(
                stitch_grid_to_geotiff, existing_gen_map, manifest, blend_mode, task_preset
            )
        tif_bytes = stitched["tif_bytes"]
        job.ai_preview_data_url = stitched["preview_data_url"]
        rec = await run_in_threadpool(
            put_staged_raster, owner_subject=job.owner_subject, tif_bytes=tif_bytes,
            filename=f"{stem}_grid_{manifest.grid_cols}x{manifest.grid_rows}_mosaic.tif",
            width=stitched["width"], height=stitched["height"], band_count=stitched["band_count"],
            alpha_preserved=bool(stitched["alpha_preserved"]), aspect_warning=False, downscaled=False,
            source_image_bytes=stitched["preview_png_bytes"], source_image_mime="image/png",
        )
        r_detail = f"{rec.width}×{rec.height} · {stitched['blend_mode_used']} · {rec.size_bytes / (1024 * 1024):.1f} MB"
        mark_stage_done(job, "restore", r_detail)
        await run_in_threadpool(
            save_checkpoint_restore, job.job_id, job.owner_subject,
            staged_raster_id=rec.raster_id, detail=r_detail, elapsed_ms=get_stage(job, "restore").elapsed_ms,
        )

    return rec, tif_bytes, manifest.parent_metadata, stem, protocol_used, text_note
