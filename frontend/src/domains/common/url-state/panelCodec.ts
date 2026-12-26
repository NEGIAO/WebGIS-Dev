/**
 * UI 面板树状 ID 位图压缩编解码器（前缀 `1.` + 低位 4-bit XOR 校验 + 自定义 Base62）。
 *
 * 复用 ./codec/positions 的 encodeBase62 / decodeBase62，确保字符表单一来源。
 */

import { decodeBase62, encodeBase62 } from './codec/positions';
import { getConflictIds, getPanelNode, getPanelNodeByBit, isLeafPanelId } from './panelRegistry';

export const PANEL_URL_VERSION_PREFIX = '1.';
const CHECKSUM_BITS = 4n;
const CHECKSUM_MASK = (1n << CHECKSUM_BITS) - 1n;

export function computePanelChecksum4(mask: bigint): bigint {
    let remaining = mask < 0n ? 0n : mask;
    let checksum = 0n;
    while (remaining > 0n) {
        checksum ^= remaining & CHECKSUM_MASK;
        remaining >>= CHECKSUM_BITS;
    }
    return checksum & CHECKSUM_MASK;
}

/**
 * 将已激活的叶节点 ID 集合压缩为 `1.<base62>`；空态返回空串。
 */
export function encodePanelState(ids: Iterable<string>): string {
    let mask = 0n;
    for (const id of ids) {
        const node = getPanelNode(id);
        if (!node || node.deprecated || !isLeafPanelId(id)) continue;
        mask |= 1n << BigInt(node.bit);
    }
    if (mask === 0n) return '';
    const packed = (mask << CHECKSUM_BITS) | computePanelChecksum4(mask);
    const encoded = encodeBase62(packed);
    return encoded ? `${PANEL_URL_VERSION_PREFIX}${encoded}` : '';
}

/**
 * 解码 `ui` URL 参数为叶节点 ID 列表；遇未知前缀、校验失败、畸形 Base62 均安全返回 []。
 * 废弃节点仍可解码（历史分享链接还原），但不会被重新编码；未知位静默忽略；
 * 同互斥组若被手工同时置位，按 bit 从小到大仅保留首个节点。
 */
export function decodePanelState(raw: string | null | undefined): string[] {
    const text = String(raw || '').trim();
    if (!text || text === '0') return [];
    if (!text.startsWith(PANEL_URL_VERSION_PREFIX)) return [];
    const body = text.slice(PANEL_URL_VERSION_PREFIX.length);
    if (!body) return [];

    const packed = decodeBase62(body);
    if (packed === null || packed < (1n << CHECKSUM_BITS)) return [];

    const checksum = packed & CHECKSUM_MASK;
    const mask = packed >> CHECKSUM_BITS;
    if (mask <= 0n || computePanelChecksum4(mask) !== checksum) return [];

    const accepted: string[] = [];
    const blocked = new Set<string>();
    let bit = 0;
    let remaining = mask;
    while (remaining > 0n) {
        if ((remaining & 1n) === 1n) {
            const node = getPanelNodeByBit(bit);
            if (node && isLeafPanelId(node.id) && !blocked.has(node.id)) {
                accepted.push(node.id);
                for (const conflictId of getConflictIds(node.id)) {
                    blocked.add(conflictId);
                }
            }
        }
        remaining >>= 1n;
        bit += 1;
    }
    return accepted;
}
