export type KmlParsed = {
    kind: 'kml';
    content: string;
};

/** KML 标记字符：候选文本中保留这些 ASCII 结构标记说明编码选择正确 */
const KML_MARKERS = ['<?xml', '<kml', '<Placemark', '<coordinates', '<Document'];

/**
 * 解析 KML Buffer，支持多种编码
 * 优先级：UTF-8 > UTF-16LE > UTF-16BE > GBK
 */
export function parseKmlBuffer(buffer: ArrayBuffer): KmlParsed {
    if (!(buffer instanceof ArrayBuffer)) {
        return { kind: 'kml', content: '' };
    }

    // 尝试多种编码，按「替换字符最少 → KML 标记最完整」打分挑选。
    // 此前只按 U+FFFD 数量稳定排序：短 GBK 文档按 utf-16le 解码可能 0 替换字符，
    // 稳定排序让 utf-16le 恒排在前 → 中文全部乱码、要素丢失。
    const candidates: Array<{ encoding: string; text: string; invalidCount: number; score: number }> = [];
    const encodings = ['utf-8', 'utf-16le', 'utf-16be', 'gbk'];
    const bytes = new Uint8Array(buffer);
    let nulBytes = 0;
    for (let i = 0; i < bytes.length; i += 1) {
        if (bytes[i] === 0x00) nulBytes += 1;
    }
    const byteNullRatio = bytes.length ? nulBytes / bytes.length : 0;

    for (const encoding of encodings) {
        try {
            const text = new TextDecoder(encoding, { fatal: false }).decode(buffer);
            const invalidCount = (text.match(/\uFFFD/g) || []).length;
            const markerCount = KML_MARKERS.filter((marker) => text.includes(marker)).length;
            // 打分口径与 data-import/textDecoder 同源：替换字符重罚 + KML 标记奖励 +
            // 无字节级 0x00 支撑的 UTF-16 候选（单字节编码误读）重罚排除。
            let score = invalidCount * 10000 - markerCount * 500;
            const isUtf16 = encoding === 'utf-16le' || encoding === 'utf-16be';
            if (isUtf16 && byteNullRatio < 0.01) score += 10000;
            candidates.push({ encoding, text, invalidCount, score });
        } catch { /* ignored */

            continue;
        }
    }

    if (!candidates.length) {
        console.warn('[kmlParser] 所有编码尝试均失败，返回空内容');
        return { kind: 'kml', content: '' };
    }

    // 按得分升序，选择最合理的解码结果
    candidates.sort((a, b) => a.score - b.score);
    const best = candidates[0];

    if (best.invalidCount > 0) {
        console.warn(
            `[kmlParser] 使用编码 ${best.encoding}，包含 ${best.invalidCount} 个替代字符`
        );
    }

    return {
        kind: 'kml',
        content: best.text,
    };
}
