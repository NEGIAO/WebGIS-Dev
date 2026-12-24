/**
 * Shared guard for checking whether a Cesium Viewer instance is still alive.
 * Uses `typeof viewer.isDestroyed === 'function'` so lightweight test mocks
 * without `isDestroyed` continue to be treated as alive.
 */
export function isViewerAlive(viewer: unknown): boolean {
  if (!viewer || typeof viewer !== 'object') return false;
  const candidate = viewer as { isDestroyed?: () => boolean };
  return typeof candidate.isDestroyed === 'function' ? !candidate.isDestroyed() : true;
}
