/** Prevent new UI entry points from bypassing the shared import lifecycle. Engine drivers stay independent. */
export const importPipelineEntryRule = {
    meta: {
        type: 'problem', schema: [],
        messages: { bypass: '外部数据导入必须经过 importIntoActiveScene / 公共 pipeline；SDK loader 和数据源写入属于引擎实现。' },
    },
    create(context: { report: (issue: { node: any; messageId: string }) => void }) {
        /** Recover a dotted member path without interpreting computed application expressions. */
        function path(node: any): string {
            if (node?.type === 'Identifier') return node.name;
            if (node?.type === 'MemberExpression') return `${path(node.object)}.${node.computed ? node.property.value : node.property.name}`;
            if (node?.type === 'ChainExpression') return path(node.expression);
            return '';
        }
        return {
            ImportDeclaration(node: any) {
                if (/(?:dataImport\/loaders|data-import\/(?:vector|raster))\//.test(String(node.source.value)))
                    context.report({ node, messageId: 'bypass' });
            },
            CallExpression(node: any) {
                const member = path(node.callee);
                if (/(?:^|\.)(?:Cesium3DTileset\.(?:fromUrl|fromIonAssetId)|Model\.fromGltfAsync|I3SDataProvider\.fromUrl)$/.test(member))
                    context.report({ node, messageId: 'bypass' });
                if (/(?:^|\.)loadedDataSources\.value\.(?:push|splice|unshift|pop|shift|sort|reverse)$/.test(member))
                    context.report({ node, messageId: 'bypass' });
            },
            ImportExpression(node: any) {
                if (/(?:dataImport\/loaders|data-import\/(?:vector|raster))\//.test(String(node.source.value || '')))
                    context.report({ node, messageId: 'bypass' });
            },
            AssignmentExpression(node: any) {
                if (/(?:^|\.)loadedDataSources\.value(?:\.|$)/.test(path(node.left))) context.report({ node, messageId: 'bypass' });
            },
        };
    },
};
