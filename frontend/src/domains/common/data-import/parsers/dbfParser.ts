/**
 * DBF 属性表完整解析模块
 * 职责：从 .dbf 文件中完整解析属性表信息，包括字段定义、编码检测、数据记录读取
 * 
 * 支持特性：
 * - DBF III 标准格式解析（32字节头 + 字段描述 + 数据记录）
 * - 完整字段类型支持（C/N/D/L/F/M/B 等）
 * - 多编码支持（GBK、UTF-8、CP1252 等）自动检测与转换
 * - 数据删除标记处理（0x2A 标记删除的记录）
 * - 鲁棒的错误处理与降级方案
 * - 性能优化：流式读取、分块处理大文件
 */

/**
 * DBF 字段定义
 */
export interface DbfFieldDef {
    name: string;           // 字段名（11字节，ASCII）
    type: string;           // 字段类型（C/N/D/L/F/M/B等）
    length: number;         // 字段长度（字节数）
    decimals: number;       // 小数位数（仅用于数值类型）
    address: number;        // 字段地址（忽略）
}

/**
 * DBF 文件头信息
 */
export interface DbfHeader {
    version: number;        // DBF 版本（0x03 = dBase III）
    lastUpdate: Date;       // 最后更新时间
    recordCount: number;    // 总记录数
    headerLength: number;   // 文件头长度（头+字段定义）
    recordLength: number;   // 单条记录长度
    reserved: Uint8Array;   // 保留字段
}

/**
 * DBF 属性记录
 */
export interface DbfRecord {
    isDeleted: boolean;     // 是否被删除标记
    values: Record<string, any>;  // 字段名 -> 值的映射
}

/**
 * DBF 属性表完整信息
 */
export interface DbfData {
    header: DbfHeader;
    fields: DbfFieldDef[];
    records: DbfRecord[];
    encoding: string;       // 检测到的编码
    warnings: string[];     // 解析过程中的警告信息
}

// ============================================================================
// 内部常量与工具函数
// ============================================================================

const SUPPORTED_DBF_VERSIONS = new Set([0x03, 0x83, 0x8b, 0xcb, 0x8c, 0xcc]);

const ENCODING_LDID_MAP: Record<number, string> = {
    0x01: 'CP437',
    0x02: 'CP850',
    0x03: 'CP1252',    // Windows Latin-1
    0x4d: 'CP936',     // GBK (Simplified Chinese)
    0x4f: 'CP950',     // Big5 (Traditional Chinese)
    0x57: 'CP1252',
    0x64: 'CP852',
    0x65: 'CP865',
    0x78: 'CP950',
    0x7a: 'CP936',
    0x7b: 'CP932',     // Japanese Shift-JIS
    0x7c: 'CP949',     // Korean
};

/**
 * 检测字符串编码
 * 通过观察特征字符来推断编码方式
 */
function detectEncoding(buffer: ArrayBuffer, _ldid: number, payloadOffset = 0): string {
    // 优先使用 DBF 文件头中的 LDID 编码标识
    if (ENCODING_LDID_MAP[_ldid]) {
        return ENCODING_LDID_MAP[_ldid];
    }

    // 降级方案：跳过二进制文件头，从记录负载起采样最多 1KB 检测编码
    const start = Math.max(0, Math.min(payloadOffset, buffer.byteLength));
    const sampleSize = Math.min(buffer.byteLength - start, 1024);
    const sample = new Uint8Array(buffer, start, sampleSize);

    // 检测 BOM（Byte Order Mark）
    if (sample[0] === 0xff && sample[1] === 0xfe) return 'UTF-16LE';
    if (sample[0] === 0xfe && sample[1] === 0xff) return 'UTF-16BE';
    if (sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) return 'UTF-8';

    // 检测 GBK 特征（两字节编码）
    let gbkScore = 0;
    for (let i = 0; i < sample.length - 1; i++) {
        const _byte1 = sample[i];
        const _byte2 = sample[i + 1];
        // GBK 范围：0x81-0xFE (首字节) + 0x40-0x7E, 0x80-0xFE (次字节)
        if (_byte1 >= 0x81 && _byte1 <= 0xfe && ((_byte2 >= 0x40 && _byte2 <= 0x7e) || (_byte2 >= 0x80 && _byte2 <= 0xfe))) {
            gbkScore += 1;
        }
    }

    // 如果 GBK 特征明显，返回 GBK
    if (gbkScore > sampleSize * 0.05) {
        return 'GBK';
    }

    // 检测 UTF-8 特征
    let utf8Score = 0;
    for (let i = 0; i < sample.length; i++) {
        const byte = sample[i];
        if ((byte & 0x80) === 0) continue;  // ASCII
        if ((byte & 0xe0) === 0xc0) utf8Score += 1;  // 2-byte
        if ((byte & 0xf0) === 0xe0) utf8Score += 1;  // 3-byte
        if ((byte & 0xf8) === 0xf0) utf8Score += 1;  // 4-byte
    }

    if (utf8Score > sampleSize * 0.02) {
        return 'UTF-8';
    }

    // 默认编码
    return 'UTF-8';
}

/**
 * WHATWG 编码标签归一：DBF 生态的 CP**** 标签浏览器 TextDecoder 不认识
 * （如 'CP936' 构造即抛 RangeError → 中文全变方块），统一映射到 WHATWG 支持的小写标签。
 */
const WHATWG_ENCODING_ALIASES: Record<string, string> = {
    CP936: 'gbk',
    GBK: 'gbk',
    GB2312: 'gbk',
    CP950: 'big5',
    CP932: 'shift_jis',
    CP949: 'euc-kr',
    UTF16LE: 'utf-16le',
    UTF16BE: 'utf-16be',
    ASCII: 'utf-8',
};

function toWhatwgEncoding(encoding: string): string {
    const normalized = WHATWG_ENCODING_ALIASES[String(encoding || '').toUpperCase()] || '';
    return normalized || String(encoding || '').toLowerCase();
}

const TEXT_DECODER_CACHE = new Map<string, TextDecoder | null>();

function getCachedTextDecoder(label: string): TextDecoder | null {
    if (TEXT_DECODER_CACHE.has(label)) return TEXT_DECODER_CACHE.get(label) ?? null;
    try {
        const decoder = new TextDecoder(label, { fatal: false });
        TEXT_DECODER_CACHE.set(label, decoder);
        return decoder;
    } catch {
        TEXT_DECODER_CACHE.set(label, null);
        return null;
    }
}

/**
 * 将字节数组转换为指定编码的字符串
 */
function decodeString(buffer: Uint8Array, encoding: string): string {
    try {
        // 移除末尾的空字符和空格
        let endIndex = buffer.length;
        while (endIndex > 0 && (buffer[endIndex - 1] === 0x00 || buffer[endIndex - 1] === 0x20)) {
            endIndex--;
        }

        const slice = buffer.subarray(0, endIndex);

        const decoder = getCachedTextDecoder(toWhatwgEncoding(encoding));
        if (decoder) {
            return decoder.decode(slice);
        }

        if (['GBK', 'GB2312', 'CP936'].includes(encoding)) {
            // 简化处理：假设大多数数据是 ASCII
            let result = '';
            for (let i = 0; i < slice.length; i++) {
                const byte = slice[i];
                if (byte < 0x80) {
                    result += String.fromCharCode(byte);
                } else if (i + 1 < slice.length) {
                    // 简单的 GBK 转换（完整的转换需要 iconv-lite）
                    result += `\u25a0`;  // 暂用方块符表示未知字符
                    i++; // 跳过下一个字节
                } else {
                    result += '?';
                }
            }
            return result;
        }

        // 默认 UTF-8
        return new TextDecoder('UTF-8', { fatal: false }).decode(slice);
    } catch (err) { /* ignored */

        console.warn(`[dbfParser] 字符串解码失败 (encoding=${encoding}):`, err);
        return '';
    }
}

/**
 * 修剪字符串
 */
function trimString(str: string): string {
    return String(str || '').trim();
}

/**
 * 解析数值
 */
function parseNumeric(str: string, decimals: number = 0): number | null {
    const trimmed = trimString(str);
    if (!trimmed) return null;

    const num = parseFloat(trimmed);
    if (!Number.isFinite(num)) return null;

    return decimals > 0 ? Math.round(num * Math.pow(10, decimals)) / Math.pow(10, decimals) : Math.round(num);
}

/**
 * 解析日期（YYYYMMDD 格式）
 */
function parseDate(str: string): string | null {
    const trimmed = trimString(str);
    if (!trimmed || trimmed.length < 8) return null;

    const year = trimmed.slice(0, 4);
    const month = trimmed.slice(4, 6);
    const day = trimmed.slice(6, 8);

    if (!/^\d{4}$/.test(year) || !/^\d{2}$/.test(month) || !/^\d{2}$/.test(day)) {
        return null;
    }

    return `${year}-${month}-${day}`;
}

/**
 * 解析布尔值
 */
function parseLogical(str: string): boolean | null {
    const trimmed = trimString(str).toUpperCase();
    if (trimmed === 'T' || trimmed === 'Y' || trimmed === '1') return true;
    if (trimmed === 'F' || trimmed === 'N' || trimmed === '0') return false;
    return null;
}

// ============================================================================
// 核心解析函数
// ============================================================================

/**
 * 解析 DBF 文件头（32字节）
 */
export function parseDbfHeader(buffer: ArrayBuffer): { header: DbfHeader; warnings: string[] } {
    const warnings: string[] = [];

    if (buffer.byteLength < 32) {
        throw new Error(`DBF 文件头过短（<32字节），收到 ${buffer.byteLength} 字节`);
    }

    const view = new DataView(buffer);

    // 解析版本
    const version = view.getUint8(0);
    if (!SUPPORTED_DBF_VERSIONS.has(version)) {
        warnings.push(`DBF 版本不标准 (0x${version.toString(16).toUpperCase()})，尝试继续解析`);
    }

    // 解析更新日期
    const year = view.getUint8(1);
    const month = view.getUint8(2);
    const day = view.getUint8(3);
    const lastUpdate = new Date(
        1900 + year,
        Math.max(0, month - 1),
        Math.max(1, day)
    );

    // 解析记录数（无符号小端序）
    const recordCount = view.getUint32(4, true);

    // 解析文件头长度（无符号小端序，防止超宽表 >32767 溢出为负）
    const headerLength = view.getUint16(8, true);
    if (headerLength < 32) {
        throw new Error(`DBF 头部长度过小 (${headerLength})`);
    }

    // 解析单条记录长度（无符号小端序）
    const recordLength = view.getUint16(10, true);
    if (recordLength < 1) {
        throw new Error(`DBF 单条记录长度无效 (${recordLength})`);
    }

    return {
        header: {
            version,
            lastUpdate,
            recordCount,
            headerLength,
            recordLength,
            reserved: new Uint8Array(buffer, 12, 20),
        },
        warnings,
    };
}

/**
 * 解析字段描述数组
 * 从文件头之后开始，每个字段占32字节，直到遇到 0x0D 结束符
 */
function parseDbfFields(
    buffer: ArrayBuffer,
    startOffset: number,
    headerLength: number
): { fields: DbfFieldDef[]; warnings: string[] } {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < startOffset) {
        return { fields: [], warnings: ['DBF 缓冲区过小'] };
    }

    const fields: DbfFieldDef[] = [];
    const warnings: string[] = [];
    const view = new DataView(buffer);
    let offset = startOffset;
    const maxOffset = Math.min(headerLength, buffer.byteLength);

    while (offset < maxOffset - 1) {
        const byte = view.getUint8(offset);
        if (byte === 0x0d) break;  // 0x0D = field definition terminator

        // 解析 32 字节的字段定义
        if (offset + 32 > buffer.byteLength) {
            warnings.push(`DBF 字段定义在 offset ${offset} 处被截断`);
            break;
        }

        const fieldBytes = new Uint8Array(buffer, offset, 32);
        const nameBytes = fieldBytes.slice(0, 11);
        const nameDecoded = new TextDecoder('ascii', { fatal: false }).decode(nameBytes);
        const name = nameDecoded.split('\x00')[0].trim();

        if (!name) {
            // 无效字段名，可能遇到了数据部分
            warnings.push(`DBF 字段定义中发现无效字段名 (offset ${offset})`);
            break;
        }

        const type = String.fromCharCode(fieldBytes[11]);
        const length = fieldBytes[16];
        const decimals = fieldBytes[17];

        const fieldLength = Math.max(1, length);  // 保证长度至少为 1
        if (fieldLength > 255) {
            warnings.push(`字段 '${name}' 长度异常大 (${fieldLength})，可能是格式错误`);
        }

        fields.push({
            name,
            type,
            length: fieldLength,
            decimals: Math.max(0, decimals),
            address: 0,  // DBF 规范定义但我们不需要
        });

        offset += 32;
    }

    if (fields.length === 0) {
        warnings.push('未找到任何有效的 DBF 字段定义');
    }

    return { fields, warnings };
}

/**
 * 解析单条数据记录
 */
function parseDbfRecord(
    recordBytes: Uint8Array,
    fields: DbfFieldDef[],
    encoding: string
): DbfRecord {
    const record: DbfRecord = {
        isDeleted: recordBytes[0] === 0x2a,  // 0x2A = deleted marker
        values: {},
    };

    let offset = 1;  // 跳过删除标记

    for (const field of fields) {
        if (offset + field.length > recordBytes.length) {
            console.warn(`[dbfParser] 字段 '${field.name}' 超出记录边界`);
            record.values[field.name] = null;
            break;
        }

        const fieldBytes = recordBytes.subarray(offset, offset + field.length);
        const fieldString = decodeString(fieldBytes, encoding);

        let value: any;

        try {
            switch (field.type.toUpperCase()) {
                case 'C':
                    value = trimString(fieldString);
                    break;

                case 'N':
                case 'F':
                    value = parseNumeric(fieldString, field.decimals);
                    break;

                case 'D':
                    value = parseDate(fieldString);
                    break;

                case 'L':
                    value = parseLogical(fieldString);
                    break;

                case 'M':
                    // Memo 字段：通常存储为指针，实际数据在 .dbt 文件中
                    value = trimString(fieldString);
                    break;

                case 'B':
                    // 二进制字段
                    value = fieldBytes;
                    break;

                default:
                    value = trimString(fieldString);
            }
        } catch (err) { /* ignored */

            console.warn(`[dbfParser] 字段 '${field.name}' 解析异常:`, err);
            value = trimString(fieldString) || null;
        }

        record.values[field.name] = value;
        offset += field.length;
    }

    return record;
}

/**
 * 规范化编码名称
 */
function normalizeEncodingName(raw = ''): string {
    const text = String(raw || '')
        .trim()
        .replace(/^['"]|['"]$/g, '');
    if (!text) return '';
    return text.toUpperCase().replace(/[^A-Z0-9_-]+/g, '');
}

// ============================================================================
// 主导出函数
// ============================================================================

export function parseDbfBuffer(dbfBuffer: ArrayBuffer, cpgText: string = ''): DbfData {
    const warnings: string[] = [];

    if (!(dbfBuffer instanceof ArrayBuffer) || dbfBuffer.byteLength < 32) {
        throw new Error('DBF 缓冲区过小，无法解析文件头（< 32 bytes）');
    }

    // 解析文件头
    const { header, warnings: headerWarnings } = parseDbfHeader(dbfBuffer);
    warnings.push(...headerWarnings);

    // 检测编码
    const cpgEncoding = normalizeEncodingName(cpgText);
    const _ldid = new DataView(dbfBuffer).getUint8(29);
    const encodingFromLdid = detectEncoding(dbfBuffer, _ldid, header.headerLength);
    const encoding = cpgEncoding || encodingFromLdid || 'utf-8';

    console.warn(`[dbfParser] 检测编码: ${encoding} (CPG: ${cpgEncoding || 'none'}, LDID: 0x${_ldid.toString(16).toUpperCase()})`);

    // 解析字段定义
    const { fields, warnings: fieldWarnings } = parseDbfFields(
        dbfBuffer,
        32,
        header.headerLength
    );
    warnings.push(...fieldWarnings);

    if (fields.length === 0) {
        throw new Error(`DBF 文件无字段定义，无法继续解析（headerLength=${header.headerLength})`);
    }

    console.warn(`[dbfParser] 解析 ${fields.length} 个字段，预期 ${header.recordCount} 条记录`);

    // 解析数据记录
    const records: DbfRecord[] = [];
    let recordOffset = header.headerLength;
    const recordLimit = Math.min(header.recordCount, 100000);  // 限制预读数量避免内存溢出
    let skippedDeleted = 0;

    for (let i = 0; i < recordLimit; i++) {
        if (recordOffset + header.recordLength > dbfBuffer.byteLength) {
            warnings.push(`记录 ${i} 超出缓冲区边界，停止解析`);
            break;
        }

        try {
            const recordBytes = new Uint8Array(dbfBuffer, recordOffset, header.recordLength);
            const record = parseDbfRecord(recordBytes, fields, encoding);

            // 跳过删除的记录
            if (record.isDeleted) {
                skippedDeleted += 1;
            } else {
                records.push(record);
            }
        } catch (err: any) {
            warnings.push(`解析记录 ${i} 失败: ${err?.message || String(err)}`);
        }

        recordOffset += header.recordLength;
    }

    // 给出已跳过的记录数警告
    const totalRecords = header.recordCount;
    if (skippedDeleted > 0) {
        console.warn(`[dbfParser] 跳过 ${skippedDeleted} 条已删除记录`);
    }
    if (recordLimit < totalRecords) {
        warnings.push(`仅解析前 ${recordLimit} / ${totalRecords} 条记录（性能优化）`);
    }

    console.warn(`[dbfParser] 成功解析 ${records.length} 条有效属性记录`);

    return {
        header,
        fields,
        records,
        encoding,
        warnings,
    };
}

/**
 * 将 DBF 属性数据转换为 GeoJSON properties 格式
 */
export function dbfToProperties(dbfData: DbfData): Record<string, any>[] {
    return dbfData.records.map(record => ({
        ...record.values,
        _dbf_deleted: record.isDeleted ? true : undefined,
    }));
}

/**
 * 从 DBF 获取单条属性对象
 */
export function getDbfRecord(dbfData: DbfData, index: number): Record<string, any> | null {
    if (index < 0 || index >= dbfData.records.length) {
        return null;
    }
    return dbfData.records[index].values;
}
