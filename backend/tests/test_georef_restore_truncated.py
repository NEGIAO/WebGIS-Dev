# -*- coding: utf-8 -*-
"""坐标回注的「上传图片被截断」回归测试。

背景（2026-12-13 线上 400）：用户在外部 AI 平台生成的 4K PNG 经回注时，后端报
`OSError: image file is truncated`，而路由把它降级成
「无法解析上传图片（仅支持 PNG / JPEG / WebP）」——用户换格式重试也不会好，
因为文件格式本身没错，是**字节流被截断**。

本测试锁定三件事：

1. **仅缺 IEND**：块流完整、像素数据齐全，必须无损补齐后正常回注（不能拒绝）；
2. **真实数据缺失**（IDAT 声明长度超出文件剩余字节）：必须明确拒绝，且错误文案
   指向「文件被截断 / 请重新导出」而不是「格式不支持」；
3. 拒绝分支不得产出任何 GeoTIFF，避免写出一张「上半部正常、下半部填零」的错位图。
"""

from __future__ import annotations

import io
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from rasterio.io import MemoryFile

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from domains.tiles.georef.georef_engine import (  # noqa: E402
    _inspect_png_truncation,
    restore_geotiff,
)
from domains.tiles.georef.metadata import GeorefMetadata  # noqa: E402

IEND_CHUNK = b"\x00\x00\x00\x00IEND\xaeB`\x82"


def _chunk(kind: bytes, data: bytes) -> bytes:
    """封装真实 PNG 块，重算长度与 CRC，避免以损坏块冒充像素流缺失。"""
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def _replace_idat(png: bytes, transform) -> bytes:
    """替换 PNG 的压缩像素流，保留其余头部/辅助块及合法校验码。"""
    pos = 8
    chunks = []
    compressed = bytearray()
    while pos < len(png):
        length = int.from_bytes(png[pos:pos + 4], "big")
        kind = png[pos + 4:pos + 8]
        data = png[pos + 8:pos + 8 + length]
        chunks.append((kind, data))
        if kind == b"IDAT":
            compressed.extend(data)
        pos += length + 12
    replacement = transform(bytes(compressed))
    output = bytearray(png[:8])
    inserted = False
    for kind, data in chunks:
        if kind == b"IDAT":
            if not inserted:
                output.extend(_chunk(kind, replacement))
                inserted = True
        else:
            output.extend(_chunk(kind, data))
    return bytes(output)


def _metadata(width_px: int = 64, height_px: int = 64) -> GeorefMetadata:
    return GeorefMetadata(
        x0=0.0,
        y0=100.0,
        width_m=100.0,
        height_m=100.0,
        out_w=width_px,
        out_h=height_px,
        bbox_4326=[0.0, 0.0, 0.001, 0.001],
    )


def _rgb_png(width: int = 64, height: int = 64) -> bytes:
    array = np.random.default_rng(42).integers(0, 256, (height, width, 3), dtype=np.uint8)
    buffer = io.BytesIO()
    Image.fromarray(array, "RGB").save(buffer, format="PNG")
    return buffer.getvalue()


def test_complete_png_is_not_flagged():
    """结构完整的 PNG 不应被预检误判为截断。"""

    truncated, repaired, _detail = _inspect_png_truncation(_rgb_png())
    assert truncated is False
    assert repaired is None


def test_missing_iend_is_repaired_losslessly():
    """缺 IEND 只是少了结束标记：补齐后必须能正常解码并回注。"""

    png = _rgb_png()
    truncated_without_iend = png[: -len(IEND_CHUNK)]

    truncated, repaired, detail = _inspect_png_truncation(truncated_without_iend)
    assert truncated is True
    assert repaired is not None, detail
    assert repaired.endswith(IEND_CHUNK)

    result = restore_geotiff(truncated_without_iend, _metadata())
    with MemoryFile(result["tif_bytes"]) as mem, mem.open() as dataset:
        assert (dataset.width, dataset.height) == (64, 64)
        assert dataset.count == 3
        # 范围守恒：修复不得影响分辨率换算
        assert dataset.transform.a == pytest.approx(100.0 / 64)
        with Image.open(io.BytesIO(png)) as original:
            assert np.array_equal(dataset.read(), np.moveaxis(np.asarray(original), -1, 0))


@pytest.mark.parametrize("prefix_length", [8, 33])
def test_png_ending_before_image_data_is_not_repaired(prefix_length):
    """签名/IHDR 边界截断也属于缺像素，必须拒绝为不完整，不能只追加 IEND。"""

    prefix = _rgb_png()[:prefix_length]
    truncated, repaired, _detail = _inspect_png_truncation(prefix)
    assert truncated is True
    assert repaired is None
    with pytest.raises(ValueError, match="不完整.*重新上传"):
        restore_geotiff(prefix, _metadata())


def test_missing_iend_preserves_rgba_pixels():
    """补齐结束标记不得丢失透明度或改变任何像素通道。"""

    array = np.random.default_rng(7).integers(0, 256, (64, 64, 4), dtype=np.uint8)
    buffer = io.BytesIO()
    Image.fromarray(array).save(buffer, format="PNG")
    result = restore_geotiff(buffer.getvalue()[:-len(IEND_CHUNK)], _metadata())
    assert result["alpha_preserved"] is True
    with MemoryFile(result["tif_bytes"]) as mem, mem.open() as dataset:
        assert dataset.count == 4
        assert np.array_equal(dataset.read(), np.moveaxis(array, -1, 0))


def test_truncated_idat_is_rejected_with_actionable_message():
    """IDAT 中途断裂属于真实数据缺失：必须拒绝，且文案简短、只指向「检查后重新上传」。"""

    png = _rgb_png()
    cut = png[: len(png) // 2]

    truncated, repaired, detail = _inspect_png_truncation(cut)
    assert truncated is True
    assert repaired is None
    assert "IDAT" in detail

    with pytest.raises(ValueError) as excinfo:
        restore_geotiff(cut, _metadata())

    message = str(excinfo.value)
    assert "不完整" in message
    assert "重新上传" in message
    # 关键回归点：不能再误导用户去换格式
    assert "仅支持 PNG" not in message
    # 块级细节只进服务端日志，不回显给用户（避免响应文案冗长）
    assert "IDAT" not in message
    assert "字节" not in message


def test_truncated_tail_shorter_than_chunk_header_is_rejected():
    """尾部残留不足 8 字节时连块头都读不全，同样按截断拒绝。"""

    png = _rgb_png()
    cut = png[: -len(IEND_CHUNK) - 3]  # 去掉 IEND 后再砍 3 字节，落在块头中间

    with pytest.raises(ValueError) as excinfo:
        restore_geotiff(cut, _metadata())
    assert "不完整" in str(excinfo.value)


def test_non_png_bytes_are_left_to_pil():
    """非 PNG 输入不参与截断预检，交给 PIL 判定格式（JPEG 等不应被误伤）。"""

    truncated, repaired, _detail = _inspect_png_truncation(b"\xff\xd8\xff\xe0JFIF-fake")
    assert truncated is False
    assert repaired is None


@pytest.mark.parametrize("mode", ["RGB", "RGBA"])
@pytest.mark.parametrize("missing_iend", [False, True])
def test_complete_chunks_with_half_scanlines_are_rejected(mode, missing_iend):
    """合法块与完整 zlib 仍可能只有半张图：不得让 Pillow 为缺失扫描行填零。"""
    buffer = io.BytesIO()
    Image.new(mode, (64, 64), (173,) * len(mode)).save(buffer, format="PNG")
    png = _replace_idat(
        buffer.getvalue(),
        lambda compressed: zlib.compress(zlib.decompress(compressed)[:32 * (1 + 64 * len(mode))]),
    )
    if missing_iend:
        png = png[:-len(IEND_CHUNK)]
    with pytest.raises(ValueError, match="不完整.*重新上传"):
        restore_geotiff(png, _metadata())


def test_missing_zlib_checksum_is_rejected_even_with_complete_pixels():
    """Pillow 可接受丢失 Adler32 尾部的流，回注必须要求流完整结束。"""
    png = _replace_idat(_rgb_png(), lambda compressed: compressed[:-4])
    assert _inspect_png_truncation(png)[:2] == (False, None)
    with pytest.raises(ValueError, match="不完整.*重新上传"):
        restore_geotiff(png, _metadata())


def test_extra_scanline_data_is_rejected():
    """解压长度超过 IHDR 声明也属于损坏，不能只验证有足够像素。"""
    png = _replace_idat(_rgb_png(), lambda compressed: zlib.compress(zlib.decompress(compressed) + b"\x00"))
    with pytest.raises(ValueError, match="不完整.*重新上传"):
        restore_geotiff(png, _metadata())


def test_highly_compressed_png_uses_bounded_output_blocks(monkeypatch):
    """高压缩率图也分批验证，不能为了完整性检查额外保留整张原始像素缓冲。"""
    buffer = io.BytesIO()
    Image.new("RGBA", (512, 512), (173, 34, 56, 123)).save(buffer, format="PNG")
    original_factory = zlib.decompressobj
    lengths = []

    class BoundedDecoder:
        """委托真实 zlib，同时断言校验器每次明确设置输出上限。"""

        def __init__(self):
            self.inner = original_factory()

        def __getattr__(self, name):
            return getattr(self.inner, name)

        def decompress(self, data, max_length):
            assert 0 < max_length <= 65536
            block = self.inner.decompress(data, max_length)
            lengths.append(len(block))
            return block

    monkeypatch.setattr("domains.tiles.georef.georef_engine.zlib.decompressobj", BoundedDecoder)
    result = restore_geotiff(buffer.getvalue(), _metadata(512, 512))
    assert len(lengths) > 1
    assert max(lengths) <= 65536
    with MemoryFile(result["tif_bytes"]) as mem, mem.open() as dataset:
        assert np.array_equal(dataset.read()[:, -1, -1], [173, 34, 56, 123])


@pytest.mark.parametrize("mode", ["1", "L", "LA", "P", "RGB", "RGBA", "I;16"])
def test_complete_png_color_modes_still_restore(mode):
    """完整灰度/透明灰度/索引/16 位/彩色输入通过新校验，保持既有像素转换语义。"""
    image = Image.new(mode, (9, 7), 1)
    if mode == "P":
        image.putpalette([value for i in range(256) for value in (i, i, i)])
        image.info["transparency"] = 0
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    png = buffer.getvalue()
    result = restore_geotiff(png, _metadata(9, 7))
    with MemoryFile(result["tif_bytes"]) as mem, mem.open() as dataset:
        with Image.open(io.BytesIO(png)) as original:
            expected = original.convert("RGBA" if dataset.count == 4 else "RGB")
            assert np.array_equal(dataset.read(), np.moveaxis(np.asarray(expected), -1, 0))


@pytest.mark.parametrize("color_type,channels,depth", [
    (0, 1, 1), (0, 1, 2), (0, 1, 4), (0, 1, 8), (0, 1, 16),
    (2, 3, 8), (2, 3, 16), (3, 1, 1), (3, 1, 2), (3, 1, 4), (3, 1, 8),
    (4, 2, 8), (4, 2, 16), (6, 4, 8), (6, 4, 16),
])
@pytest.mark.parametrize("width,height,pass_sizes", [
    (1, 1, [(1, 1)]),
    (8, 8, [(1, 1), (1, 1), (2, 1), (2, 2), (4, 2), (4, 4), (8, 4)]),
    (9, 7, [(2, 1), (1, 1), (3, 1), (2, 2), (5, 2), (4, 4), (9, 3)]),
])
def test_adam7_png_modes_and_empty_passes_restore(color_type, channels, depth, width, height, pass_sizes):
    """独立构造合法 Adam7 固定色图片，覆盖七轮行填充、子字节与空轮。"""
    header = struct.pack(">IIBBBBB", width, height, depth, color_type, 0, 0, 1)
    # 样本统一为零（包括透明像素），位深不足 8 的每轮末字节也按 PNG 规则补零。
    raw = b"".join(
        (b"\x00" + bytes((pass_width * channels * depth + 7) // 8)) * pass_height
        for pass_width, pass_height in pass_sizes
    )
    png = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header)
    if color_type == 3:
        png += _chunk(b"PLTE", b"\x25\x50\x75") + _chunk(b"tRNS", b"\x00")
    compressed = zlib.compress(raw)
    # 跨 IDAT 边界的解压状态必须连续，不能按块独立验证。
    midpoint = len(compressed) // 2
    png += _chunk(b"IDAT", compressed[:midpoint]) + _chunk(b"IDAT", compressed[midpoint:]) + IEND_CHUNK
    result = restore_geotiff(png, _metadata(width, height))
    with MemoryFile(result["tif_bytes"]) as mem, mem.open() as dataset:
        assert (dataset.width, dataset.height) == (width, height)
        with Image.open(io.BytesIO(png)) as original:
            expected = original.convert("RGBA" if dataset.count == 4 else "RGB")
            assert np.array_equal(dataset.read(), np.moveaxis(np.asarray(expected), -1, 0))


def test_png_stream_is_checked_only_after_image_size_limit(monkeypatch):
    """超限头部必须在解压前拒绝，不能为检查完整性先展开恶意大图。"""
    png = _rgb_png(64, 64)
    # 用合法 CRC 的超限 IHDR 替换原头；保留小 IDAT，避免测试自身构造大图。
    oversized = _chunk(b"IHDR", struct.pack(">IIBBBBB", 8193, 64, 8, 2, 0, 0, 0))
    png = png[:8] + oversized + png[33:]

    def reject_early_decode():
        raise AssertionError("尺寸检查前不应解压像素")

    monkeypatch.setattr("domains.tiles.georef.georef_engine.zlib.decompressobj", reject_early_decode)
    with pytest.raises(ValueError, match="超过 8192px"):
        restore_geotiff(png, _metadata())
