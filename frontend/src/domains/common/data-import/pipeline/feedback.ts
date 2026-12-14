import type { ImportFeedbackPublisher, ImportRequest, ImportResult } from './types';
import { redactImportResource } from './errors';

/** Default UI sink. The service emits one terminal result, independently of loader message collection. */
export const publishImportFeedback: ImportFeedbackPublisher = async (request: ImportRequest, result: ImportResult) => {
    const target = request.feedback;
    if (target && typeof target === 'object' && typeof target.consume === 'function') {
        try { if (await target.consume(result) !== false) return; } catch { /* A failed consumer must retain the visible fallback. */ }
    }
    if (result.status === 'cancelled') return;
    const { useMessage } = await import('@common/shell/useMessage');
    const message = useMessage();
    const label = redactImportResource(request.displayName || request.source.name || '数据导入');
    if (result.status === 'failed') {
        const errors = result.diagnostics.filter((entry) => entry.severity === 'error');
        const detail = (errors.find((entry) => entry.httpStatus) ?? errors.find((entry) => entry.code !== 'UNKNOWN' && entry.code !== 'REGISTER_FAILED') ?? errors[0])?.message || '请检查数据后重试';
        message.error(`${label}导入失败：${redactImportResource(detail)}`, { duration: 6000 }); return;
    }
    if (result.items.length > 1 || target === 'batch' || (typeof target === 'object' && target.kind === 'batch')) {
        const summary = `${label}：成功 ${result.counts.committed}，失败 ${result.counts.failed}${result.counts.cancelled ? `，取消 ${result.counts.cancelled}` : ''}`;
        if (result.status === 'partial') message.warning(summary, { duration: 6000 });
        else message.success(summary);
        return;
    }
    const warning = result.diagnostics.find((entry) => entry.severity === 'warning');
    if (warning) message.warning(`${label}已导入：${redactImportResource(warning.message)}`, { duration: 6000 });
    else message.success(`${label}导入完成`);
};
