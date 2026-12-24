import {
    Cartesian3,
    Matrix3,
    Matrix4,
    Model,
    Transforms,
    Math as CMath,
} from "cesium";
import type { Viewer } from "cesium";
import type { LocalFrame } from "./frame";
import { getGltfBboxSize } from "./gltfGeometry";
import type { PlayerModelOptions } from "../types";
import { fetchBlobUrlWithProgress, throwIfAborted } from "../../../utils/moduleResourceLoader";
import { isViewerAlive } from "../../../utils/viewerGuard";

const _headUp = new Cartesian3();
const _headLift = new Cartesian3();
const _headBase = new Cartesian3();
const _headEnu = new Matrix4();
const _headRotZ = new Matrix3();
const _headHeading = new Matrix4();
const _headOffset = new Cartesian3();

export function isMobileDevice(): boolean {
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export function slerpAngle(from: number, to: number, t: number): number {
    const d = CMath.negativePiToPi(to - from);
    return from + d * t;
}

export function computeHeadWorldPosition(
    posEcef: Cartesian3,
    capsuleHeight: number,
    scale: number,
    yaw: number,
    offset?: [number, number, number],
    out = new Cartesian3(),
): Cartesian3 {
    Cartesian3.normalize(posEcef, _headUp);
    Cartesian3.multiplyByScalar(_headUp, capsuleHeight * 0.5, _headLift);
    Cartesian3.add(posEcef, _headLift, _headBase);
    const [x, y, z] = offset ?? [0, 0, 0];
    Transforms.eastNorthUpToFixedFrame(_headBase, undefined, _headEnu);
    Matrix3.fromRotationZ(-yaw, _headRotZ);
    Matrix4.multiplyByMatrix3(_headEnu, _headRotZ, _headHeading);
    _headOffset.x = x * scale;
    _headOffset.y = y * scale;
    _headOffset.z = z * scale;
    return Matrix4.multiplyByPoint(_headHeading, _headOffset, out);
}

function waitForModelReady(model: Model, url: string, signal?: AbortSignal, viewer?: Viewer): Promise<void> {
    if (model.ready) return Promise.resolve();
    if (signal?.aborted) {
        return Promise.reject(new DOMException("Aborted", "AbortError"));
    }
    if (viewer && !isViewerAlive(viewer)) {
        return Promise.reject(new Error("Viewer destroyed during player model ready"));
    }
    return new Promise<void>((resolve, reject) => {
        let settled = false;
        let destroyTimer: ReturnType<typeof setInterval> | null = null;
        const cleanup = () => {
            offReady();
            offErr();
            signal?.removeEventListener("abort", onAbort);
            if (destroyTimer) {
                clearInterval(destroyTimer);
                destroyTimer = null;
            }
        };
        const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new DOMException("Aborted", "AbortError"));
        };
        const offReady = model.readyEvent.addEventListener(() => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
        });
        const offErr = model.errorEvent.addEventListener(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(`玩家模型加载失败: ${url}`));
        });
        if (signal) {
            signal.addEventListener("abort", onAbort, { once: true });
        }
        if (viewer) {
            destroyTimer = setInterval(() => {
                if (!isViewerAlive(viewer) && !settled) {
                    settled = true;
                    cleanup();
                    reject(new Error("Viewer destroyed during player model ready"));
                }
            }, 250);
        }
    });
}

export async function loadAndConfigurePlayerModel({
    viewer,
    frame,
    posEcef,
    yaw,
    playerModelConfig,
    playerCapsuleHeight,
    capsuleHeight,
    signal,
    onFileProgress,
}: {
    viewer: Viewer;
    frame: LocalFrame;
    posEcef: Cartesian3;
    yaw: number;
    playerModelConfig: PlayerModelOptions;
    playerCapsuleHeight: number;
    capsuleHeight: number;
    signal?: AbortSignal;
    onFileProgress?: (file: string, loaded: number, total: number) => void;
}): Promise<{ model: Model; modelScale: number; revokeBlobUrl: () => void }> {
    throwIfAborted(signal);
    const modelMatrix = frame.composeModelMatrix(posEcef, yaw);
    const url = playerModelConfig.url;
    const downloaded = await fetchBlobUrlWithProgress(url, { signal, onFileProgress });
    let model: Model;
    let addedToScene = false;
    try {
        throwIfAborted(signal);
        model = await Model.fromGltfAsync({
            url: downloaded.blobUrl,
            basePath: downloaded.basePath,
            modelMatrix,
            scene: viewer.scene,
        });
        if (signal?.aborted || viewer.isDestroyed()) {
            throwIfAborted(signal);
            throw new Error("Viewer destroyed during player model load");
        }
        viewer.scene.primitives.add(model);
        addedToScene = true;
        await waitForModelReady(model, url, signal, viewer);
        if (signal?.aborted || !isViewerAlive(viewer)) {
            if (isViewerAlive(viewer)) {
                try { viewer.scene.primitives.remove(model); } catch { /* ignore */ }
            }
            addedToScene = false;
            throwIfAborted(signal);
            throw new Error("Viewer destroyed during player model ready");
        }
    } catch (err) {
        // ready 失败 / 取消时已挂入场景的模型必须一并移除，否则调用方永远拿不到引用
        if (addedToScene && model! && isViewerAlive(viewer)) {
            try { viewer.scene.primitives.remove(model); } catch { /* ignore */ }
        }
        downloaded.revoke();
        throw err;
    }

    let modelScale = 1;
    const bs = model.boundingSphere;
    if (bs && bs.radius > 0) {
        const modelHeight = bs.radius * 2;
        modelScale = playerCapsuleHeight / modelHeight;
    } else {
        const glbBytes = downloaded.blob
            ? await downloaded.blob.arrayBuffer()
            : await (async () => {
                const res = await fetch(url, signal ? { signal } : undefined);
                if (!res.ok) throw new Error(`fetch 模型失败: ${url} HTTP ${res.status}`);
                return res.arrayBuffer();
            })();
        const size = await getGltfBboxSize(glbBytes, url);
        if (size.y > 0) modelScale = playerCapsuleHeight / size.y;
    }

    const s = playerModelConfig.scale;
    const fwdEN = { e: Math.sin(yaw), n: Math.cos(yaw) };
    frame.composeModelMatrixLookAt(
        posEcef,
        fwdEN,
        modelScale * s,
        model.modelMatrix,
        -capsuleHeight / 2,
        playerModelConfig.facingOffset ?? 0,
    );

    return { model, modelScale, revokeBlobUrl: downloaded.revoke };
}
