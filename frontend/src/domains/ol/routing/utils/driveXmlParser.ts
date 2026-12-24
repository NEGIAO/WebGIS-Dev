 

export interface DriveSegment {
    index: number;
    guide: string;
    streetDistanceMeter: number;
    streetDistanceText: string;
    streetLatLon: string;
}

export interface DriveResult {
    origText: string;
    destText: string;
    distanceKm: number;
    durationSec: number;
    durationText: string;
    routeLatLon: string;
    segments: DriveSegment[];
}

function textFromTag(parent: Element | null | undefined, tagName: string): string {
    if (!parent) return '';
    return parent.getElementsByTagName(tagName)?.[0]?.textContent?.trim() || '';
}

function toMinuteText(durationSec: number): string {
    if (!Number.isFinite(durationSec) || durationSec <= 0) return '0分钟';
    return `${Math.max(1, Math.round(durationSec / 60))}分钟`;
}

/**
 * 解析天地图驾车 XML，提取起终点、总览信息、分段详情与整线坐标串。
 */
export function parseDriveRouteXml(xmlString: string): DriveResult {
    const xmlStr = String(xmlString || '').trim();
    if (!xmlStr) {
        throw new Error('XML 字符串为空');
    }

    const xmlDoc = new DOMParser().parseFromString(xmlStr, 'text/xml');
    const parserError = xmlDoc.getElementsByTagName('parsererror')?.[0];
    if (parserError) {
        throw new Error('XML 解析失败');
    }

    const root = xmlDoc.documentElement;
    const parametersNode = root.getElementsByTagName('parameters')?.[0] || null;

    const origText = textFromTag(parametersNode, 'orig') || root.getAttribute('orig') || '';
    const destText = textFromTag(parametersNode, 'dest') || root.getAttribute('dest') || '';

    const distanceKm = Number(textFromTag(root, 'distance')) || 0;
    const durationSec = Number(textFromTag(root, 'duration')) || 0;
    const routeLatLon = textFromTag(root, 'routelatlon');

    const simpleNode = root.getElementsByTagName('simple')?.[0] || null;
    const items = simpleNode ? Array.from(simpleNode.getElementsByTagName('item')) : [];

    const segments: DriveSegment[] = items.map((item, index) => {
        const guide = textFromTag(item, 'strguide');
        const streetDistanceText = textFromTag(item, 'streetDistance');
        const streetLatLon = textFromTag(item, 'streetLatLon');
        const streetDistanceMeter = Number(streetDistanceText) || 0;

        return {
            index,
            guide,
            streetDistanceMeter,
            streetDistanceText,
            streetLatLon,
        };
    });

    return {
        origText,
        destText,
        distanceKm,
        durationSec,
        durationText: toMinuteText(durationSec),
        routeLatLon,
        segments,
    };
}
