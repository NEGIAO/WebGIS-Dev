/** 独立地图注记以真实空间锚点注册为业务数据，复用项目codec与owner生命周期。 */
import { mergePresentation } from './documents';
import { createRandomTemplatePresentation } from './importDefaults';
import { importPresentationProject } from './project';
import type { ApplyResult, StyleDocument, TargetRef } from './types';

export interface AnnotationRequest {
    engine: TargetRef['engine'];
    position: [number, number, number?];
    text: string;
    document?: StyleDocument;
}

/** 创建可单独管理的WGS84注记；几何创建交给引擎codec，不从common调用SDK。 */
export async function createPresentationAnnotation(request: AnnotationRequest): Promise<{ target: TargetRef; result: ApplyResult }> {
    const [lon, lat, height = 0] = request.position;
    if (![lon, lat, height].every(Number.isFinite) || lon < -180 || lon > 180 || lat < -90 || lat > 90) throw new Error('ANNOTATION_COORDINATE_INVALID');
    if (!request.text.trim() || request.text.length > 4096) throw new Error('ANNOTATION_TEXT_INVALID');
    const target: TargetRef = { engine: request.engine, sceneId: `${request.engine}:annotation`, layerId: `annotation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
    const baseDoc = request.document || createRandomTemplatePresentation({
        sourcePolicy: 'replace',
        labelEnabled: true,
        labelText: request.text,
    });
    const document = mergePresentation(baseDoc, {
        sourcePolicy: 'replace', pointRadius: 0, strokeWidth: 0,
        // 注记文字由本次请求决定；清除继承的表达式，避免其优先于固定文字求值。
        label: { enabled: true, text: request.text, expression: null, offsetY: 0 },
    });
    const [outcome] = await importPresentationProject({ schemaVersion: 1, type: 'webgis-presentation-project', createdAt: new Date().toISOString(), layers: [{
        target, document, data: { kind: 'webgis-annotation', position: [lon, lat, height], name: request.text.slice(0, 64), text: request.text },
    }] });
    return outcome;
}
