import {
    dist3,
    expandBBox,
    invert,
    lerp4,
    lookAt,
    mulMat4Vec4,
    multiply,
    ortho,
} from "./shadowMath";
import { getCesium } from "./getCesium";

const Cesium = getCesium();

export const SHADOW_MAP_SIZE = 1024;
export const SHADOW_RAY_FAR = 500000.0;
export const SHADOW_CASCADE_COUNT = 4;

export interface ShadowCascadeScratch {
    sunFallback: any;
    toSun: any;
    invLightOri: Float32Array | null;
    camInvView: any;
    camWorld: Float32Array | null;
}

export interface ShadowCascadeInput {
    viewer: any;
    params: any;
    tileSize: number;
    force: boolean;
    updateInterval: number;
    framesSinceRender: number;
    renderedSunDirection: [number, number, number] | null;
    scratch: ShadowCascadeScratch;
    getAltitudeCorrectionOffset: (bottomRadius: number) => [number, number, number];
    shadowIntervals: Float32Array[];
    shadowMatrices: Float32Array[];
    inverseShadowMatrices: Float32Array[];
    jitterOffsets: Float32Array[];
}

export interface ShadowCascadeResult {
    sunDirection: [number, number, number];
    shadowNear: number;
    shadowFar: number;
    altitudeCorrection: [number, number, number];
    cascadeSignature: string;
}

export function computeShadowCascades(input: ShadowCascadeInput): ShadowCascadeResult {
    const {
        viewer,
        params,
        tileSize,
        force,
        updateInterval,
        framesSinceRender,
        renderedSunDirection,
        scratch,
        getAltitudeCorrectionOffset,
        shadowIntervals,
        shadowMatrices,
        inverseShadowMatrices,
        jitterOffsets,
    } = input;

    const scene = viewer.scene;
    const cam = scene.camera;
    const us = scene.context && scene.context.uniformState;
    const sunDirWC = (us && (us.sunDirectionWC || us._sunDirectionWC)) || null;

    const isValidDir = (v: any) =>
        !!v &&
        Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) &&
        (v.x * v.x + v.y * v.y + v.z * v.z) > 1e-12;

    const scratchSunFallback = scratch.sunFallback || (scratch.sunFallback = new Cesium.Cartesian3(1.0, 0.0, 0.0));
    let toSunSource;
    if (isValidDir(sunDirWC)) toSunSource = sunDirWC;
    else if (isValidDir(cam.positionWC)) toSunSource = cam.positionWC;
    else if (isValidDir(cam.directionWC)) toSunSource = cam.directionWC;
    else toSunSource = scratchSunFallback;

    const toSun = Cesium.Cartesian3.normalize(
        toSunSource,
        scratch.toSun || (scratch.toSun = new Cesium.Cartesian3()),
    );

    const interval = Math.max(1, Number(updateInterval || params.bsmUpdateInterval) || 1);
    if (!force && renderedSunDirection && framesSinceRender + 1 < interval) {
        const [x, y, z] = renderedSunDirection;
        const angularDelta = Math.hypot(toSun.x - x, toSun.y - y, toSun.z - z);
        if (angularDelta < 1e-4) {
            toSun.x = x; toSun.y = y; toSun.z = z;
        }
    }
    const sunDirection: [number, number, number] = [toSun.x, toSun.y, toSun.z];

    const frustum = cam.frustum;
    const near = Number(frustum?.near) || 0.1;
    const farCandidate =
        Number(frustum?.far) ||
        (Number(params.maxShadowLengthRayDistance) || SHADOW_RAY_FAR);
    const farMax = Number(params.shadowFar) || Number(params.maxShadowLengthRayDistance) || farCandidate;
    let far = Math.min(farCandidate, farMax);
    if (!Number.isFinite(far) || far <= near + 1e-3) {
        far = near + 1.0;
    }

    const lambdaRaw = Number(params.shadowSplitLambda);
    const lambda = Number.isFinite(lambdaRaw) ? lambdaRaw : 0.5;
    const splits = new Array(SHADOW_CASCADE_COUNT);
    const denom = Math.max(far - near, 1e-6);
    for (let i = 0; i < SHADOW_CASCADE_COUNT; i++) {
        const si = (i + 1) / SHADOW_CASCADE_COUNT;
        const uniformDist = near + (far - near) * si;
        const logarithmicDist = near * Math.pow(far / near, si);
        const splitDist = uniformDist + (logarithmicDist - uniformDist) * lambda;
        splits[i] = (splitDist - near) / denom;
    }

    let valid = true;
    let prev = 0;
    for (let i = 0; i < SHADOW_CASCADE_COUNT; i++) {
        const s = splits[i];
        if (!Number.isFinite(s) || s <= prev || s <= 0 || s > 1.0) {
            valid = false;
            break;
        }
        prev = s;
    }
    if (!valid) {
        splits[0] = 0.25;
        splits[1] = 0.5;
        splits[2] = 0.75;
        splits[3] = 1.0;
    }
    for (let i = 0; i < SHADOW_CASCADE_COUNT; i++) {
        const a = splits[i - 1] ?? 0;
        const b = splits[i] ?? 0;
        shadowIntervals[i][0] = a;
        shadowIntervals[i][1] = b;
    }

    if (import.meta.env.DEV) {
        try {
            (window as any).__bsmShadowIntervals = shadowIntervals.map((v: any) => [v[0], v[1]]);
            (window as any).__bsmShadowFar = far;
        } catch {
            // ignore
        }
    }

    const upAxis = Math.abs(toSun.z) > 0.99 ? [0, 1, 0] : [0, 0, 1];
    const lightOrientation = lookAt([0, 0, 0], [-toSun.x, -toSun.y, -toSun.z], upAxis);
    const invLightOrientation = scratch.invLightOri || (scratch.invLightOri = new Float32Array(16));
    invert(invLightOrientation, lightOrientation);

    const camInvView = Cesium.Matrix4.clone(
        cam.inverseViewMatrix,
        scratch.camInvView || (scratch.camInvView = new Cesium.Matrix4()),
    );
    const camWorld = scratch.camWorld || (scratch.camWorld = new Float32Array(16));
    Cesium.Matrix4.toArray(camInvView, camWorld);

    const cameraToLight = new Float32Array(16);
    multiply(cameraToLight, lightOrientation, camWorld);

    const fov = Number(frustum?.fovy) || (Math.PI / 3);
    const aspect = Number(frustum?.aspectRatio) || (scene.canvas.clientWidth / Math.max(1, scene.canvas.clientHeight));
    const tan = Math.tan(fov * 0.5);
    const nearH = tan * near;
    const nearW = nearH * aspect;
    const farH = tan * far;
    const farW = farH * aspect;

    const nearCorners = [
        [nearW, nearH, -near, 1],
        [nearW, -nearH, -near, 1],
        [-nearW, -nearH, -near, 1],
        [-nearW, nearH, -near, 1],
    ];
    const farCorners = [
        [farW, farH, -far, 1],
        [farW, -farH, -far, 1],
        [-farW, -farH, -far, 1],
        [-farW, farH, -far, 1],
    ];

    const margin = Number(params.shadowCascadeMargin) || 0.0;
    const R = Number(params.bottomRadius) || 6371000;
    const cloudTopR = R + (Number(params.cloudBottomHeight) || 3000) + (Number(params.cloudTopHeight) || 1500);
    const distance = cloudTopR * 3.0;
    const altitudeCorrection = getAltitudeCorrectionOffset(R);
    const sigParts = [
        Math.round(toSun.x * 1e6), Math.round(toSun.y * 1e6), Math.round(toSun.z * 1e6),
        ...altitudeCorrection.map((value) => Math.round(value * 4)),
        near, far, lambda, R,
    ];

    for (let ci = 0; ci < SHADOW_CASCADE_COUNT; ci++) {
        const tNear = (splits[ci - 1] ?? 0);
        const tFar = splits[ci];

        const sliceNear = (ci === 0) ? nearCorners : nearCorners.map((_p, i) => lerp4(nearCorners[i], farCorners[i], tNear));
        const sliceFar = (ci === SHADOW_CASCADE_COUNT - 1) ? farCorners : nearCorners.map((_p, i) => lerp4(nearCorners[i], farCorners[i], tFar));

        const diag1 = dist3(sliceFar[0], sliceFar[2]);
        const diag2 = dist3(sliceFar[0], sliceNear[2]);
        let diagonalLength = Math.max(diag1, diag2);
        const fadeScaleRaw = Number(params.shadowFadeScale);
        const fadeScale = Number.isFinite(fadeScaleRaw) ? fadeScaleRaw : 1.0;
        const sliceFarZ = Math.abs(sliceFar[0][2]);
        const distNorm = (far - near) > 1e-6 ? sliceFarZ / (far - near) : 0;
        diagonalLength += fadeScale * 0.25 * distNorm * distNorm * (far - near);
        const radius = 0.5 * diagonalLength;

        const left = -radius, right = radius, top = radius, bottom = -radius;
        const proj = ortho(left, right, bottom, top, -margin, radius * 2 + margin);

        const bbox = { min: [1e30, 1e30, 1e30], max: [-1e30, -1e30, -1e30] };
        for (let j = 0; j < 4; j++) {
            expandBBox(bbox, mulMat4Vec4(cameraToLight, sliceNear[j]));
            expandBBox(bbox, mulMat4Vec4(cameraToLight, sliceFar[j]));
        }
        const centerLS = [
            (bbox.min[0] + bbox.max[0]) * 0.5,
            (bbox.min[1] + bbox.max[1]) * 0.5,
            bbox.max[2] + margin,
            1.0,
        ];

        const texelW = (right - left) / tileSize;
        const texelH = (top - bottom) / tileSize;
        const snapX = Math.round(centerLS[0] / texelW);
        const snapY = Math.round(centerLS[1] / texelH);
        centerLS[0] = snapX * texelW;
        centerLS[1] = snapY * texelH;
        jitterOffsets[ci][0] = ((snapX % 256) + 256) % 256;
        jitterOffsets[ci][1] = ((snapY % 256) + 256) % 256;
        sigParts.push(snapX, snapY, radius);

        const centerWS4 = mulMat4Vec4(invLightOrientation, centerLS);
        const centerWS = [centerWS4[0], centerWS4[1], centerWS4[2]];
        const positionWS = [
            centerWS[0] + toSun.x * distance,
            centerWS[1] + toSun.y * distance,
            centerWS[2] + toSun.z * distance,
        ];
        const view = lookAt(positionWS, centerWS, upAxis);

        multiply(shadowMatrices[ci], proj, view);
        invert(inverseShadowMatrices[ci], shadowMatrices[ci]);
    }

    return {
        sunDirection,
        shadowNear: near,
        shadowFar: far,
        altitudeCorrection,
        cascadeSignature: sigParts.join(","),
    };
}
