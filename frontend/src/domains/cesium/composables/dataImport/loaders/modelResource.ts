import { fetchImportArrayBuffer, type ImportContext } from '@common/data-import/pipeline';

/**
 * Keep the original glTF URL for relative buffers/textures while streaming the root through the task.
 * Cesium clones Resource instances during fromGltfAsync, so decorate each clone locally.
 * Native derived resources retain their fetch implementation; no global SDK state or buffer cache is changed.
 */
export function createModelImportResource(Cesium: any, url: string, context: ImportContext): any {
    const rootUrl = new Cesium.Resource({ url }).url;
    function decorate(resource: any): any {
        const clone = resource.clone;
        const fetchArrayBuffer = resource.fetchArrayBuffer;
        resource.clone = function (result?: any) { return decorate(clone.call(this, result)); };
        resource.fetchArrayBuffer = function (...args: any[]) {
            if (this.url !== rootUrl) return fetchArrayBuffer.apply(this, args);
            context.reportProgress({ stage: 'fetching', message: '正在下载模型…' });
            return fetchImportArrayBuffer(this.url, context, { headers: this.headers }).then(async (buffer) => {
                context.reportProgress({ stage: 'preparing', message: '正在解析模型并准备渲染资源…' });
                await context.yieldToMain();
                return buffer;
            });
        };
        return resource;
    }
    return decorate(new Cesium.Resource({ url }));
}
