const BEIJING_TIME_ZONE = 'Asia/Shanghai';
const BEIJING_TIME_ZONE_LABEL = 'UTC+8';
const BEIJING_UTC_OFFSET_MS = 8 * 3600 * 1000;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 86400 * 1000;

const BEIJING_TIME_PARTS_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
    timeZone: BEIJING_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
});

interface BeijingTimeParts {
    year: string;
    month: string;
    day: string;
    hour: string;
    minute: string;
    second: string;
}

const EMPTY_PARTS: BeijingTimeParts = {
    year: '0000',
    month: '01',
    day: '01',
    hour: '00',
    minute: '00',
    second: '00',
};

let lastPartsSecond = Number.NaN;
let lastParts: BeijingTimeParts = EMPTY_PARTS;
let lastDateDay = Number.NaN;
let lastDateText = '0000-01-01';
let lastTimeSecond = Number.NaN;
let lastTimeText = `00:00:00 ${BEIJING_TIME_ZONE_LABEL}`;
let lastTimelineMinute = Number.NaN;
let lastTimelineText = '01-01 00:00';

/** 仅供测试重置缓存，避免用例间互相污染 */
export function resetBeijingTimeFormatCache() {
    lastPartsSecond = Number.NaN;
    lastParts = EMPTY_PARTS;
    lastDateDay = Number.NaN;
    lastDateText = '0000-01-01';
    lastTimeSecond = Number.NaN;
    lastTimeText = `00:00:00 ${BEIJING_TIME_ZONE_LABEL}`;
    lastTimelineMinute = Number.NaN;
    lastTimelineText = '01-01 00:00';
}

export function configureBeijingTimeSystem(viewer: any, Cesium: any) {
    if (!viewer || !Cesium?.JulianDate) return;

    if (viewer.animation?.viewModel) {
        viewer.animation.viewModel.dateFormatter = (...args: any[]) => formatBeijingDate(viewer, Cesium, ...args);
        viewer.animation.viewModel.timeFormatter = (...args: any[]) => formatBeijingTime(viewer, Cesium, ...args);
    }

    if (viewer.timeline) {
        const timelineFormatter = (...args: any[]) => formatBeijingTimelineLabel(viewer, Cesium, ...args);
        viewer.timeline.makeLabel = timelineFormatter;
        if ('_makeLabel' in viewer.timeline) {
            viewer.timeline._makeLabel = timelineFormatter;
        }
        viewer.timeline.updateFromClock?.();
        viewer.timeline.zoomTo?.(viewer.clock.startTime, viewer.clock.stopTime);
    }

    viewer.scene.requestRender?.();
}

function resolveEpochMs(viewer: any, Cesium: any, ...args: any[]): number | null {
    const julianDate = args.find(isJulianDateLike) || viewer?.clock?.currentTime;
    if (!julianDate) return null;
    const date = Cesium.JulianDate.toDate(julianDate);
    const ms = date?.getTime?.();
    return Number.isFinite(ms) ? ms : null;
}

function getBeijingTimePartsByMs(epochMs: number): BeijingTimeParts {
    const secKey = Math.floor(epochMs / MS_PER_SECOND);
    if (secKey === lastPartsSecond) return lastParts;

    const parts = BEIJING_TIME_PARTS_FORMATTER.formatToParts(new Date(secKey * MS_PER_SECOND));
    const partMap: Record<string, string> = {};
    for (let i = 0; i < parts.length; i += 1) {
        const { type, value } = parts[i];
        if (type !== 'literal') partMap[type] = value;
    }

    lastPartsSecond = secKey;
    lastParts = {
        year: partMap.year || '0000',
        month: partMap.month || '01',
        day: partMap.day || '01',
        hour: partMap.hour || '00',
        minute: partMap.minute || '00',
        second: partMap.second || '00',
    };
    return lastParts;
}

function isJulianDateLike(value: any) {
    return (
        value
        && typeof value.dayNumber === 'number'
        && typeof value.secondsOfDay === 'number'
    );
}

function formatBeijingDate(viewer: any, Cesium: any, ...args: any[]) {
    const epochMs = resolveEpochMs(viewer, Cesium, ...args);
    if (epochMs === null) return '0000-01-01';
    // 1986–1991 中国夏令时期间（UTC+9）偏移不固定，绕过固定 UTC+8 快路径直走 Intl 时区换算
    if (epochMs < Date.UTC(1992, 0, 1)) {
        const { year, month, day } = getBeijingTimePartsByMs(epochMs);
        return `${year}-${month}-${day}`;
    }
    const dayKey = Math.floor((epochMs + BEIJING_UTC_OFFSET_MS) / MS_PER_DAY);
    if (dayKey === lastDateDay) return lastDateText;
    const { year, month, day } = getBeijingTimePartsByMs(epochMs);
    lastDateDay = dayKey;
    lastDateText = `${year}-${month}-${day}`;
    return lastDateText;
}

function formatBeijingTime(viewer: any, Cesium: any, ...args: any[]) {
    const epochMs = resolveEpochMs(viewer, Cesium, ...args);
    if (epochMs === null) return `00:00:00 ${BEIJING_TIME_ZONE_LABEL}`;
    const secKey = Math.floor(epochMs / MS_PER_SECOND);
    if (secKey === lastTimeSecond) return lastTimeText;
    const { hour, minute, second } = getBeijingTimePartsByMs(epochMs);
    lastTimeSecond = secKey;
    lastTimeText = `${hour}:${minute}:${second} ${BEIJING_TIME_ZONE_LABEL}`;
    return lastTimeText;
}

function formatBeijingTimelineLabel(viewer: any, Cesium: any, ...args: any[]) {
    const epochMs = resolveEpochMs(viewer, Cesium, ...args);
    if (epochMs === null) return '01-01 00:00';
    const minKey = Math.floor(epochMs / MS_PER_MINUTE);
    if (minKey === lastTimelineMinute) return lastTimelineText;
    const { month, day, hour, minute } = getBeijingTimePartsByMs(epochMs);
    lastTimelineMinute = minKey;
    lastTimelineText = `${month}-${day} ${hour}:${minute}`;
    return lastTimelineText;
}
