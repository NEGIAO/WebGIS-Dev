import { effectScope, nextTick, reactive } from 'vue';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (key: string) => key }),
}));

import { Instance as SharedResourceTreeItemInstance } from '../../src/domains/common/layer-tree/components/SharedResourceTreeItem';
import type { SharedResourceTreeNode } from '../../src/domains/common/data-import/useSharedResourceLoader';

function makeFolderNode(id: string, name: string, children: SharedResourceTreeNode[] = []): SharedResourceTreeNode {
    return {
        id,
        name,
        path: name,
        type: 'folder',
        fileCount: children.length,
        children,
    };
}

function makeFileNode(id: string, name: string, ext = 'tif'): SharedResourceTreeNode {
    return {
        id,
        name,
        path: name,
        type: 'file',
        resource: { name, path: name, type: ext },
    };
}

describe('SharedResourceTreeItem', () => {
    it('initializes folder nodes as collapsed by default', () => {
        const scope = effectScope();
        try {
            const props = reactive({
                node: makeFolderNode('folder:河南大学金明校区', '河南大学金明校区', [
                    makeFileNode('file:a.kmz', 'a.kmz', 'kmz'),
                ]),
                level: 0,
            });
            const instance = scope.run(() => new SharedResourceTreeItemInstance(props, vi.fn()))!;

            expect(instance.isFolder.value).toBe(true);
            expect(instance.expanded.value).toBe(false);
        } finally {
            scope.stop();
        }
    });

    it('toggles folder expansion and keeps nested child folders collapsed on mount', () => {
        const scope = effectScope();
        try {
            const childFolder = makeFolderNode('folder:parent/sub', 'sub', [
                makeFileNode('file:parent/sub/demo.kml', 'demo.kml', 'kml'),
            ]);
            const parentFolder = makeFolderNode('folder:parent', 'parent', [childFolder]);
            const parentProps = reactive({ node: parentFolder, level: 0 });
            const childProps = reactive({ node: childFolder, level: 1 });

            const parentInstance = scope.run(() => new SharedResourceTreeItemInstance(parentProps, vi.fn()))!;
            expect(parentInstance.expanded.value).toBe(false);

            parentInstance.toggleFolder();
            expect(parentInstance.expanded.value).toBe(true);

            const childInstance = scope.run(() => new SharedResourceTreeItemInstance(childProps, vi.fn()))!;
            expect(childInstance.isFolder.value).toBe(true);
            expect(childInstance.expanded.value).toBe(false);

            parentInstance.toggleFolder();
            expect(parentInstance.expanded.value).toBe(false);
        } finally {
            scope.stop();
        }
    });

    it('resets expansion when switching to a different folder id or a file node', async () => {
        const scope = effectScope();
        try {
            const props = reactive<{ node: SharedResourceTreeNode; level: number }>({
                node: makeFolderNode('folder:A', 'A'),
                level: 0,
            });
            const instance = scope.run(() => new SharedResourceTreeItemInstance(props, vi.fn()))!;

            instance.toggleFolder();
            expect(instance.expanded.value).toBe(true);

            props.node = makeFolderNode('folder:B', 'B');
            await nextTick();
            expect(instance.expanded.value).toBe(false);

            instance.toggleFolder();
            expect(instance.expanded.value).toBe(true);

            props.node = makeFileNode('file:B/x.kml', 'x.kml', 'kml');
            await nextTick();
            expect(instance.isFolder.value).toBe(false);
            expect(instance.expanded.value).toBe(false);
        } finally {
            scope.stop();
        }
    });

    it('preserves expansion when the same folder id is refreshed with a new object reference', async () => {
        const scope = effectScope();
        try {
            const props = reactive({
                node: makeFolderNode('folder:河南大学金明校区', '河南大学金明校区', [
                    makeFileNode('file:1.kmz', '1.kmz', 'kmz'),
                ]),
                level: 0,
            });
            const instance = scope.run(() => new SharedResourceTreeItemInstance(props, vi.fn()))!;

            instance.toggleFolder();
            expect(instance.expanded.value).toBe(true);

            props.node = makeFolderNode('folder:河南大学金明校区', '河南大学金明校区', [
                makeFileNode('file:1.kmz', '1.kmz', 'kmz'),
                makeFileNode('file:2.kmz', '2.kmz', 'kmz'),
            ]);
            await nextTick();
            expect(instance.expanded.value).toBe(true);
        } finally {
            scope.stop();
        }
    });
});
