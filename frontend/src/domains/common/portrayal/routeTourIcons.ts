/**
 * 路线逐步演示交通工具图标注册表（纯数据与 URL 映射，不依赖 OL / Cesium）。
 *
 * 矢量 SVG 文件存放在 `frontend/src/assets/icons/` 下，通过 Vite 静态 ES 导入，
 * 避免在 `.ts` / `.vue` 中内联 `<svg>` 或 `#hex` 颜色；所有有向图标均朝正北（0°），
 * 与顺时针自北向航向角 `atan2(dx, dy)` 对齐。
 */

import driveTourIconUrl from '@/assets/icons/route-tour-drive.svg';
import busTourIconUrl from '@/assets/icons/route-tour-bus.svg';
import rideTourIconUrl from '@/assets/icons/route-tour-ride.svg';
import walkTourIconUrl from '@/assets/icons/route-tour-walk.svg';

export interface RouteTourIconSpec {
    iconUrl: string;
    iconSize: number;
    rotateWithHeading: boolean;
}

/**
 * 按行程/步骤类型解析逐步演示图标规格。
 * 步行徽章保持正向不旋转，以免向南行进时人物倒置。
 */
export function getRouteTourIcon(kind: string | null | undefined): RouteTourIconSpec {
    switch (String(kind || '').trim().toLowerCase()) {
        case 'walk':
            return { iconUrl: walkTourIconUrl, iconSize: 30, rotateWithHeading: false };
        case 'ride':
            return { iconUrl: rideTourIconUrl, iconSize: 34, rotateWithHeading: true };
        case 'bus':
        case 'subway':
        case 'railway':
        case 'transit':
            return { iconUrl: busTourIconUrl, iconSize: 36, rotateWithHeading: true };
        case 'drive':
        default:
            return { iconUrl: driveTourIconUrl, iconSize: 36, rotateWithHeading: true };
    }
}
