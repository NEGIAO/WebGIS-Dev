/**
 * 底图预设目录（纯数据，零 OL/Cesium 依赖）
 *
 * 控制不同底图在地图上的显示优先顺序（stack 数组决定叠加层次）。
 * 从 basemapConfig.ts 抽离（V3.4.54 加载性能优化）：预设 id/label/stack 与
 * URL 图层索引映射是纯常量，供 useUrlParamStore 等入口链路消费；
 * 抽离后登录页入口不再连带打包 OpenLayers（原链：useUrlParamStore →
 * basemapResolver → basemapConfig → ol/source/*）。
 *
 * 本文件禁止 import 任何 ol / cesium / 工厂模块。
 */

export type BasemapPresetDefinition = {
    id: string;
    label: string;
    stack: string[];
    /**
     * URL 编号兼容占位：已停用/移除的预设必须保留在数组原位置，
     * 否则后续条目的 `l=` 1-based 编号整体漂移，历史分享链接会指向错误底图。
     * 占位项不进入目录树/搜索，但仍占用 URL 编号。
     */
    hidden?: boolean;
};

/** 默认底图预设 ID */
export const DEFAULT_BASEMAP_PRESET_ID = 'custom_China_Blender_preset_2';

// ========== 配置2：底图预设 ==========
export const BASEMAP_PRESETS: BasemapPresetDefinition[] = [
    { id: 'local_tiles_preset', label: '自定义瓦片', stack: ['imagery_tianditu', 'local_tiles'] },
    { id: 'custom', label: 'WMS/WMTS/MVT/XYZ', stack: ['custom'] },

    // 天地图系列
    {
        id: 'imagery_tianditu_preset',
        label: '天地图影像',
        stack: ['imagery_tianditu', 'label_tianditu'],
    },
    {
        id: 'vector_tianditu_preset',
        label: '天地图矢量',
        stack: ['vector_tianditu', 'label_tianditu'],
    },
    {
        id: 'vector_tianditu_mvt_preset',
        label: '天地图MVT(科技深蓝)',
        stack: ['vector_tianditu_mvt'],
    },

    // 星图系列
    { id: 'imagery_tuxin_preset', label: '星图影像', stack: ['imagery_tuxin', 'label_tuxin'] },
    { id: 'vector_tuxin_preset', label: '星图矢量', stack: ['vector_tuxin', 'label_tuxin'] },

    // 互联网商业地图
    { id: 'imagery_gac_preset', label: '谷歌影像(gac)', stack: ['imagery_gac', 'label_tianditu'] },
    {
        id: 'imagery_google_preset',
        label: '谷歌影像原版',
        stack: ['imagery_google', 'label_tianditu'],
    },
    { id: 'imagery_amap_preset', label: '高德影像', stack: ['imagery_amap'] },
    {
        id: 'imagery_tianditu_omap_contour_preset',
        label: '奥维等高线',
        stack: ['imagery_tianditu', 'terrain_omap_contour', 'Omap_label'],
    },
    {
        id: 'google_Backend_Proxy_preset',
        label: '谷歌卫星代理',
        stack: ['google_Backend_Proxy', 'label_tianditu'],
    },
    // OSM 代理：矢量底图自带注记，不叠注记层（与 vector_osm_preset 同构）
    {
        id: 'osm_Backend_Proxy_preset',
        label: 'OSM代理',
        stack: ['osm_Backend_Proxy'],
    },
    { id: 'imagery_amap_wgs_preset', label: '高德影像(WGS)', stack: ['imagery_amap_wgs'] },
    { id: 'vector_amap_wgs_preset', label: '高德地貌+建筑(WGS)', stack: ['vector_amap_wgs'] },
    { id: 'vector_baidu_wgs_preset', label: '百度地图(WGS)', stack: ['vector_baidu_wgs'] },
    { id: 'imagery_mapbox_preset', label: 'Mapbox影像', stack: ['imagery_mapbox', 'label_tuxin'] },
    {
        id: 'arcgis_imagery_preset',
        label: 'ESRI影像',
        stack: ['theme_arcgis_imagery_root', 'label_tianditu'],
    },
    {
        id: 'imagery_google_standard_preset',
        label: '谷歌电子地图',
        stack: ['imagery_google_standard'],
    },
    { id: 'vector_Google_clean_preset', label: '简洁地形', stack: ['vector_google_combo_clean_terrain_no_road_wgs'] },
    { id: 'vector_amap_preset', label: '地貌+建筑', stack: ['vector_amap'] },
    { id: 'vector_tengxun_preset', label: '标准地图', stack: ['vector_tengxun'] },
    { id: 'vector_tengxun_wgs_preset', label: '标准地图', stack: ['vector_tengxun_wgs'] },
    { id: 'vector_osm_preset', label: '标准', stack: ['vector_osm'] },
    { id: 'vector_cyclosm_preset', label: '骑行', stack: ['vector_cyclosm'] },
    {
        id: 'custom_mapbox_labeled_preset',
        label: '自定义(含标注)',
        stack: ['custom_mapbox_labeled'],
    },
    {
        id: 'custom_mapbox_unlabeled_preset',
        label: '自定义(无标注)',
        stack: ['custom_mapbox_unlabeled', 'label_tuxin'],
    },
    {
        id: 'custom_China_Blender_preset',
        label: 'China Blender1',
        stack: ['custom_China_Blender', 'vector_google_combo_pb_hillshade_wgs'],
    },
    {
        id: 'custom_China_Blender_preset_2',
        label: 'China Blender2',
        stack: ['custom_China_Blender', 'label_tianditu'],
    },
    { id: 'vector_carton_light_preset', label: '浅色', stack: ['vector_carton_light'] },
    { id: 'vector_carton_dark_preset', label: '深色', stack: ['vector_carton_dark'] },
    { id: 'vector_toner_preset', label: '黑白版画', stack: ['vector_toner'] },
    { id: 'vector_alidade_preset', label: '清爽风格', stack: ['vector_alidade'] },
    {
        id: 'vector_stamen_toner_background_preset',
        label: 'Toner背景',
        stack: ['vector_stamen_toner_background'],
    },
    {
        id: 'vector_stamen_toner_lite_preset',
        label: 'Toner浅色',
        stack: ['vector_stamen_toner_lite'],
    },
    {
        id: 'vector_alidade_smooth_dark_preset',
        label: 'Alidade暗色',
        stack: ['vector_alidade_smooth_dark'],
    },
    { id: 'vector_osm_bright_preset', label: 'Bright', stack: ['vector_osm_bright'] },
    { id: 'terrain_stamen_preset', label: '地形', stack: ['terrain_stamen'] },
    { id: 'terrain_outdoors_preset', label: '户外', stack: ['terrain_outdoors'] },
    {
        id: 'theme_stamen_watercolor_preset',
        label: '水彩',
        stack: ['theme_stamen_watercolor'],
    },
    {
        id: 'imagery_alidade_satellite_preset',
        label: '卫星',
        stack: ['imagery_alidade_satellite'],
    },
    {
        id: 'label_stamen_toner_lines_preset',
        label: '线划',
        stack: ['label_stamen_toner_lines'],
    },
    {
        id: 'label_stamen_toner_labels_preset',
        label: '注记',
        stack: ['label_stamen_toner_labels'],
    },

    // MapTiler 系列
    {
        id: 'imagery_maptiler_satellite_preset',
        label: '影像',
        stack: ['imagery_maptiler_satellite', 'label_tianditu'],
    },
    {
        id: 'imagery_maptiler_satellite_hd_preset',
        label: '影像HD',
        stack: ['imagery_maptiler_satellite_hd', 'label_tianditu'],
    },
    {
        id: 'vector_maptiler_streets_preset',
        label: '街道',
        stack: ['vector_maptiler_streets'],
    },
    {
        id: 'terrain_maptiler_landscape_preset',
        label: '地貌',
        stack: ['terrain_maptiler_landscape'],
    },
    {
        id: 'terrain_maptiler_topo_preset',
        label: '地形图',
        stack: ['terrain_maptiler_topo'],
    },
    {
        id: 'theme_maptiler_winter_preset',
        label: '冬季',
        stack: ['terrain_maptiler_topo', 'theme_maptiler_winter'],
    },
    { id: 'theme_maptiler_ocean_preset', label: '海洋', stack: ['theme_maptiler_ocean'] },

    // ArcGIS (ESRI) 系列
    { id: 'imagery_yandex_preset', label: 'Yandex卫星', stack: ['imagery_yandex'] },
    {
        id: 'arcgis_canvas_dark_preset',
        label: '深灰',
        stack: ['theme_arcgis_canvas_dark_base', 'theme_arcgis_canvas_dark_ref'],
    },
    {
        id: 'arcgis_canvas_light_preset',
        label: '浅灰',
        stack: ['theme_arcgis_canvas_light_base', 'theme_arcgis_canvas_light_ref'],
    },
    { id: 'arcgis_street_preset', label: '街道', stack: ['theme_arcgis_street_root'] },
    { id: 'arcgis_topo_preset', label: '世界地形', stack: ['theme_arcgis_topo_root'] },
    { id: 'arcgis_natgeo_preset', label: '国家地理', stack: ['theme_arcgis_natgeo_world'] },
    { id: 'arcgis_physical_preset', label: '自然地理', stack: ['theme_arcgis_physical_root'] },

    // 地形与专题系列
    {
        id: 'arcgis_elev_hillshade_preset',
        label: '山体阴影',
        stack: ['terrain_arcgis_elev_hillshade', 'label_tianditu'],
    },
    {
        id: 'arcgis_elev_hillshade_dark_preset',
        label: '深色阴影',
        stack: ['terrain_arcgis_elev_hillshade_dark', 'label_tianditu'],
    },
    // URL 编号占位：原「山体」预设已移除，保留槽位避免后续 l 编号漂移（V3.7.17）。
    { id: 'terrain_google_preset', label: '山体（已停用）', stack: ['vector_google_combo_pb_hillshade_wgs'], hidden: true },
    { id: 'terrain_opentopomap_preset', label: '开放地形', stack: ['terrain_opentopomap'] },
    { id: 'terrain_esa_preset', label: '欧空局地形', stack: ['terrain_esa'] },

    // 农田专题
    {
        id: 'hn_basic_farmland_preset',
        label: '河南基本农田',
        stack: ['imagery_tianditu', 'theme_hn_basic_farmland_wmts', 'label_tianditu'],
    },
    {
        id: 'hn_farmland_preset',
        label: '河南耕地',
        stack: ['imagery_tianditu', 'theme_hn_farmland_wmts', 'label_tianditu'],
    },
    {
        id: 'gd_basic_farmland_preset',
        label: '广东基本农田',
        stack: ['imagery_tianditu', 'theme_gd_basic_farmland_wms', 'label_tianditu'],
    },

    // Windy 气象系列
    { id: 'ship66_preset', label: '船舶网', stack: ['ships66'] },
    { id: 'windy_preset', label: '户外', stack: ['theme_windy'] },
    { id: 'windy2_preset', label: '冬季', stack: ['theme_windy2'] },
    { id: 'windy_outer_preset', label: '轮廓', stack: ['theme_windy_outer'] },
    { id: 'windy_greenland_preset', label: '灰色', stack: ['theme_windy_greenland'] },

    // 极地与海洋系列
    {
        id: 'arcgis_ocean_preset',
        label: '海洋',
        stack: ['theme_arcgis_ocean_base', 'theme_arcgis_ocean_ref'],
    },
    {
        id: 'arcgis_terrain_base_preset',
        label: '地形底色',
        stack: ['theme_arcgis_terrain_base'],
    },
    { id: 'arcgis_polar_ant_preset', label: '南极影像', stack: ['imagery_arcgis_polar_ant_img'] },
    { id: 'arcgis_polar_arc_preset', label: '北极影像', stack: ['imagery_arcgis_polar_arc_img'] },
    {
        id: 'arcgis_polar_arc_base_preset',
        label: '北极地图',
        stack: ['theme_arcgis_polar_arc_base', 'label_arcgis_polar_arc_ref'],
    },

    // Maps For Free (MFF) 浮雕系列
    { id: 'mff_relief_preset', label: '地形浮雕', stack: ['terrain_relief'] },
    {
        id: 'mff_water_preset',
        label: '水体',
        stack: ['terrain_relief', 'theme_mff_water', 'label_tianditu'],
    },
    {
        id: 'mff_admin_preset',
        label: '边界',
        stack: ['terrain_relief', 'theme_mff_admin', 'label_tianditu'],
    },
    {
        id: 'mff_streets_preset',
        label: '街道',
        stack: ['terrain_relief', 'theme_mff_streets', 'label_tianditu'],
    },
    {
        id: 'mff_forest_preset',
        label: '森林',
        stack: ['terrain_relief', 'theme_mff_forest', 'label_tianditu'],
    },

    // 其他与自定义
    { id: 'vector_geoq_hydro_preset', label: '水系', stack: ['vector_geoq_hydro'] },

    // Google 水系叠加（底部影像 + 水系纠偏叠加层）
    {
        id: 'imagery_google_water_preset',
        label: '水系',
        stack: ['imagery_tuxin', 'vector_google_combo_water_wgs'],
    },

    // Sentinel-2 无云年度影像（EOX，2016~2025）
    {
        id: 'imagery_s2_cloudless_2016_preset',
        label: '无云2016',
        stack: ['imagery_s2_cloudless_2016', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2017_preset',
        label: '无云2017',
        stack: ['imagery_s2_cloudless_2017', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2018_preset',
        label: '无云2018',
        stack: ['imagery_s2_cloudless_2018', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2019_preset',
        label: '无云2019',
        stack: ['imagery_s2_cloudless_2019', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2020_preset',
        label: '无云2020',
        stack: ['imagery_s2_cloudless_2020', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2021_preset',
        label: '无云2021',
        stack: ['imagery_s2_cloudless_2021', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2022_preset',
        label: '无云2022',
        stack: ['imagery_s2_cloudless_2022', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2023_preset',
        label: '无云2023',
        stack: ['imagery_s2_cloudless_2023', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2024_preset',
        label: '无云2024',
        stack: ['imagery_s2_cloudless_2024', 'label_tianditu'],
    },
    {
        id: 'imagery_s2_cloudless_2025_preset',
        label: '无云2025',
        stack: ['imagery_s2_cloudless_2025', 'label_tianditu'],
    },
    // MineMap（四维图新）纯注记：源为 GCJ-02 加偏，已在图层定义处走 gcj2wgs 逐瓦片纠偏；
    // 仅标注无底图，选中后需再叠加影像（与 Stamen 注记 preset 同形态）。
    // 追加在列表末尾——URL 参数 l 为 1-based 索引契约，插在中间会改变既有预设编号、破坏已分享链接。
    {
        id: 'label_minedata_preset',
        label: '注记',
        stack: ['label_minedata'],
    },
    // OpenFreeMap Liberty 矢量样式（OSM 数据 + ol-mapbox-style 全量样式），追加在末尾以保持 l 索引契约
    {
        id: 'vector_openfreemap_liberty_preset',
        label: 'Liberty矢量',
        stack: ['vector_openfreemap_liberty'],
    },
    // 追加在末尾，保持既有 URL 参数 l 的 1-based 编号不变。
    {
        id: 'vector_amap_clean_hd_preset',
        label: '简洁512（无道路）',
        stack: ['vector_amap_clean_hd'],
    },
    {
        id: 'vector_amap_clean_wgs_preset',
        label: '简洁纠偏',
        stack: ['vector_amap_256_ltype_1_wgs'],
    },
    {
        id: 'vector_amap_clean_roads_preset',
        label: '简洁有路（无注记）',
        stack: ['vector_amap_clean_roads'],
    },
    {
        id: 'vector_amap_pure_roads_wgs_preset',
        label: '简洁底图+纯道路',
        stack: ['vector_amap_256_ltype_1_wgs', 'vector_amap_roads_wgs'],
    },
    // 高德 256px 电子底图 ltype 常用组合（GCJ + WGS），逐条显式声明，追加在末尾保持 URL l 索引不变
    {
        id: 'vector_amap_256_ltype_1_gcj_preset',
        label: '地貌',
        stack: ['vector_amap_256_ltype_1_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_1_wgs_preset',
        label: '地貌',
        stack: ['vector_amap_256_ltype_1_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_2_gcj_preset',
        label: '路网',
        stack: ['vector_amap_256_ltype_2_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_2_wgs_preset',
        label: '路网',
        stack: ['vector_amap_256_ltype_2_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_3_gcj_preset',
        label: '地貌+路网',
        stack: ['vector_amap_256_ltype_3_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_3_wgs_preset',
        label: '地貌+路网',
        stack: ['vector_amap_256_ltype_3_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_4_gcj_preset',
        label: '注记',
        stack: ['vector_amap_256_ltype_4_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_4_wgs_preset',
        label: '注记',
        stack: ['vector_amap_256_ltype_4_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_5_gcj_preset',
        label: '地貌+注记',
        stack: ['vector_amap_256_ltype_5_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_5_wgs_preset',
        label: '地貌+注记',
        stack: ['vector_amap_256_ltype_5_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_6_gcj_preset',
        label: '路网+注记',
        stack: ['vector_amap_256_ltype_6_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_6_wgs_preset',
        label: '路网+注记',
        stack: ['vector_amap_256_ltype_6_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_7_gcj_preset',
        label: '地貌+路网+注记',
        stack: ['vector_amap_256_ltype_7_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_7_wgs_preset',
        label: '地貌+路网+注记',
        stack: ['vector_amap_256_ltype_7_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_8_gcj_preset',
        label: '建筑',
        stack: ['vector_amap_256_ltype_8_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_8_wgs_preset',
        label: '建筑',
        stack: ['vector_amap_256_ltype_8_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_11_gcj_preset',
        label: '地貌+路网+建筑',
        stack: ['vector_amap_256_ltype_11_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_11_wgs_preset',
        label: '地貌+路网+建筑',
        stack: ['vector_amap_256_ltype_11_wgs'],
    },
    {
        id: 'vector_amap_256_ltype_15_gcj_preset',
        label: '全要素',
        stack: ['vector_amap_256_ltype_15_gcj'],
    },
    {
        id: 'vector_amap_256_ltype_15_wgs_preset',
        label: '全要素',
        stack: ['vector_amap_256_ltype_15_wgs'],
    },
    // Google 全组合（依据 Google_tiles.md）：GCJ 原生与 WGS 原生均提供两种坐标格式，追加在末尾保持 l 索引不变
    // V3.7.17：以下两项为已移除标准电子组合的 URL 编号占位，勿删、勿移动。
    { id: 'vector_google_combo_standard_gcj_preset', label: '标准电子（已停用）', stack: ['vector_google_combo_standard_gcj'], hidden: true },
    { id: 'vector_google_combo_standard_wgs_preset', label: '标准电子（已停用）', stack: ['vector_google_combo_standard_wgs'], hidden: true },
    {
        id: 'vector_google_combo_hybrid_gcj_preset',
        label: '混合影像',
        stack: ['vector_google_combo_hybrid_gcj'],
    },
    {
        id: 'vector_google_combo_hybrid_wgs_preset',
        label: '混合影像',
        stack: ['vector_google_combo_hybrid_wgs'],
    },
    {
        id: 'vector_google_combo_labels_gcj_preset',
        label: '仅注记',
        stack: ['vector_google_combo_labels_gcj'],
    },
    {
        id: 'vector_google_combo_labels_wgs_preset',
        label: '仅注记',
        stack: ['vector_google_combo_labels_wgs'],
    },
    {
        id: 'vector_google_combo_road_labeled_gcj_preset',
        label: '纯路网含注记',
        stack: ['vector_google_combo_road_labeled_gcj'],
    },
    {
        id: 'vector_google_combo_road_labeled_wgs_preset',
        label: '纯路网含注记',
        stack: ['vector_google_combo_road_labeled_wgs'],
    },
    {
        id: 'vector_google_combo_road_skeleton_gcj_preset',
        label: '纯路网骨架',
        stack: ['vector_google_combo_road_skeleton_gcj'],
    },
    {
        id: 'vector_google_combo_road_skeleton_wgs_preset',
        label: '纯路网骨架',
        stack: ['vector_google_combo_road_skeleton_wgs'],
    },
    {
        id: 'vector_google_combo_road_text_gcj_preset',
        label: '纯路网注记',
        stack: ['vector_google_combo_road_text_gcj'],
    },
    {
        id: 'vector_google_combo_road_text_wgs_preset',
        label: '纯路网注记',
        stack: ['vector_google_combo_road_text_wgs'],
    },
    {
        id: 'vector_google_combo_water_gcj_preset',
        label: '纯水体',
        stack: ['vector_google_combo_water_gcj'],
    },
    {
        id: 'vector_google_combo_water_wgs_preset',
        label: '纯水体',
        stack: ['vector_google_combo_water_wgs'],
    },
    {
        id: 'vector_google_combo_pb_roadmap_gcj_preset',
        label: 'PB标准电子',
        stack: ['vector_google_combo_pb_roadmap_gcj'],
    },
    {
        id: 'vector_google_combo_pb_roadmap_wgs_preset',
        label: 'PB标准电子',
        stack: ['vector_google_combo_pb_roadmap_wgs'],
    },
    // V3.7.17：PB纯路网已移除，保留 URL 编号槽位。
    { id: 'vector_google_combo_pb_roadline_gcj_preset', label: 'PB纯路网（已停用）', stack: ['vector_google_combo_pb_roadline_gcj'], hidden: true },
    { id: 'vector_google_combo_pb_roadline_wgs_preset', label: 'PB纯路网（已停用）', stack: ['vector_google_combo_pb_roadline_wgs'], hidden: true },
    {
        id: 'vector_google_combo_satellite_wgs_preset',
        label: '纯卫星',
        stack: ['vector_google_combo_satellite_wgs'],
    },
    {
        id: 'vector_google_combo_satellite_gcj_preset',
        label: '纯卫星',
        stack: ['vector_google_combo_satellite_gcj'],
    },
    {
        id: 'vector_google_combo_terrain_wgs_preset',
        label: '纯地形',
        stack: ['vector_google_combo_terrain_wgs'],
    },
    {
        id: 'vector_google_combo_terrain_gcj_preset',
        label: '纯地形',
        stack: ['vector_google_combo_terrain_gcj'],
    },
    {
        id: 'vector_google_combo_terrain_hybrid_wgs_preset',
        label: '地形混合',
        stack: ['vector_google_combo_terrain_hybrid_wgs'],
    },
    {
        id: 'vector_google_combo_terrain_hybrid_gcj_preset',
        label: '地形混合',
        stack: ['vector_google_combo_terrain_hybrid_gcj'],
    },
    {
        id: 'vector_google_combo_clean_terrain_wgs_preset',
        label: '干净地形',
        stack: ['vector_google_combo_clean_terrain_wgs'],
    },
    {
        id: 'vector_google_combo_clean_terrain_gcj_preset',
        label: '干净地形',
        stack: ['vector_google_combo_clean_terrain_gcj'],
    },
    {
        id: 'vector_google_combo_clean_terrain_no_road_wgs_preset',
        label: '干净地形无路',
        stack: ['vector_google_combo_clean_terrain_no_road_wgs'],
    },
    {
        id: 'vector_google_combo_clean_terrain_no_road_gcj_preset',
        label: '干净地形无路',
        stack: ['vector_google_combo_clean_terrain_no_road_gcj'],
    },
    {
        id: 'vector_google_combo_pb_hillshade_wgs_preset',
        label: 'PB山体阴影',
        stack: ['vector_google_combo_pb_hillshade_wgs'],
    },
    {
        id: 'vector_google_combo_pb_hillshade_gcj_preset',
        label: 'PB山体阴影',
        stack: ['vector_google_combo_pb_hillshade_gcj'],
    },
    // V3.7.16：补齐「纠偏/代理版 ↔ 原始版」矩阵，追加在末尾以保持既有 1..148 编号不变
    { id: 'label_minedata_gcj_preset', label: 'MineMap注记(GCJ)', stack: ['label_minedata_gcj'] },
    { id: 'amap_label_gcj_preset', label: '高德注记(GCJ)', stack: ['amap_label_gcj'] },
    { id: 'vector_amap_gcj_preset', label: '高德地貌+建筑(GCJ)', stack: ['vector_amap_gcj'] },
    {
        id: 'vector_amap_roads_gcj_preset',
        label: '高德纯道路(GCJ)',
        stack: ['vector_amap_roads_gcj'],
    },
    { id: 'vector_baidu_preset', label: '百度地图(BD09)', stack: ['vector_baidu'] },
    // V3.7.17：船舶网直连已移除，保留 URL 编号槽位。
    { id: 'ships66_direct_preset', label: '船舶网(直连)（已停用）', stack: ['ships66_direct'], hidden: true },
    {
        id: 'vector_amap_hd_wgs_preset',
        label: '高德地貌+建筑(512 WGS)',
        stack: ['vector_amap_hd_wgs'],
    },
    {
        id: 'vector_amap_clean_hd_wgs_preset',
        label: '高德简洁电子(512 WGS)',
        stack: ['vector_amap_clean_hd_wgs'],
    },
    {
        id: 'vector_amap_clean_roads_wgs_preset',
        label: '高德简洁有路(512 WGS)',
        stack: ['vector_amap_clean_roads_wgs'],
    },
    { id: 'label_tuxin_wgs_preset', label: '图新注记', stack: ['label_tuxin'] },
    { id: 'vector_tuxin_wgs_preset', label: '图新矢量', stack: ['vector_tuxin'] },
    { id: 'imagery_tuxin_wgs_preset', label: '图新影像', stack: ['imagery_tuxin'] },
    { id: 'vector_geoq_hydro_wgs_preset', label: 'GeoQ水系', stack: ['vector_geoq_hydro_wgs'] },
    {
        id: 'imagery_google_standard_wgs_preset',
        label: 'Google标准电子(WGS)',
        stack: ['imagery_google_standard_wgs'],
    },
    // V3.7.16：补齐互联网/GISer 高频公共底图，追加在末尾保持既有 1..162 编号不变
    { id: 'imagery_bing_aerial_preset', label: 'Bing影像', stack: ['imagery_bing_aerial'] },
    { id: 'vector_bing_road_preset', label: 'Bing道路', stack: ['vector_bing_road'] },
    { id: 'imagery_bing_hybrid_preset', label: 'Bing混合影像', stack: ['imagery_bing_hybrid'] },
    { id: 'vector_mapbox_streets_preset', label: 'Mapbox街道', stack: ['vector_mapbox_streets'] },
    {
        id: 'terrain_mapbox_outdoors_preset',
        label: 'Mapbox户外',
        stack: ['terrain_mapbox_outdoors'],
    },
    { id: 'vector_mapbox_light_preset', label: 'Mapbox浅色', stack: ['vector_mapbox_light'] },
    { id: 'vector_mapbox_dark_preset', label: 'Mapbox深色', stack: ['vector_mapbox_dark'] },
    {
        id: 'vector_maptiler_bright_preset',
        label: 'MapTiler明亮',
        stack: ['vector_maptiler_bright'],
    },
    {
        id: 'vector_maptiler_positron_preset',
        label: 'MapTiler极简',
        stack: ['vector_maptiler_positron'],
    },
    { id: 'vector_carto_voyager_preset', label: 'CARTO Voyager', stack: ['vector_carto_voyager'] },
    {
        id: 'vector_carto_positron_nolabels_preset',
        label: 'CARTO极简无注记',
        stack: ['vector_carto_positron_nolabels'],
    },
    {
        id: 'vector_carto_dark_nolabels_preset',
        label: 'CARTO深色无注记',
        stack: ['vector_carto_dark_nolabels'],
    },
    { id: 'terrain_usgs_topo_preset', label: 'USGS地形图', stack: ['terrain_usgs_topo'] },
    { id: 'imagery_usgs_preset', label: 'USGS影像', stack: ['imagery_usgs'] },
    // V3.7.17：USGS影像地形已移除，保留 URL 编号槽位。
    { id: 'imagery_usgs_topo_preset', label: 'USGS影像地形（已停用）', stack: ['imagery_usgs_topo'], hidden: true },
    { id: 'label_openseamap_preset', label: 'OpenSeaMap海图注记', stack: ['label_openseamap'] },
    {
        id: 'vector_openrailwaymap_preset',
        label: 'OpenRailwayMap铁路',
        stack: ['vector_openrailwaymap'],
    },
    {
        id: 'imagery_nasa_modis_terra_preset',
        label: 'NASA MODIS真彩色',
        stack: ['imagery_nasa_modis_terra'],
    },
    {
        id: 'imagery_nasa_viirs_night_preset',
        label: 'NASA VIIRS夜间灯光',
        stack: ['imagery_nasa_viirs_night'],
    },
    // CARTO Basemaps 全量栅格/矢量样式（官方 7 栅格 + 6 矢量）
    { id: 'vector_carto_voyager_nolabels_preset', label: 'CARTO Voyager无注记', stack: ['vector_carto_voyager_nolabels'] },
    { id: 'vector_carto_voyager_labels_under_preset', label: 'CARTO Voyager注记在下', stack: ['vector_carto_voyager_labels_under'] },
    { id: 'vector_carto_mvt_voyager_preset', label: 'CARTO矢量Voyager', stack: ['vector_carto_mvt_voyager'] },
    { id: 'vector_carto_mvt_voyager_nolabels_preset', label: 'CARTO矢量Voyager无注记', stack: ['vector_carto_mvt_voyager_nolabels'] },
    { id: 'vector_carto_mvt_positron_preset', label: 'CARTO矢量极简', stack: ['vector_carto_mvt_positron'] },
    { id: 'vector_carto_mvt_positron_nolabels_preset', label: 'CARTO矢量极简无注记', stack: ['vector_carto_mvt_positron_nolabels'] },
    { id: 'vector_carto_mvt_dark_matter_preset', label: 'CARTO矢量深色', stack: ['vector_carto_mvt_dark_matter'] },
    { id: 'vector_carto_mvt_dark_matter_nolabels_preset', label: 'CARTO矢量深色无注记', stack: ['vector_carto_mvt_dark_matter_nolabels'] },
    // 公开免 key 矢量瓦片：OpenFreeMap / VersaTiles / MapLibre Demotiles
    { id: 'vector_ofm_bright_preset', label: 'OFM明亮矢量', stack: ['vector_ofm_bright'] },
    { id: 'vector_ofm_positron_preset', label: 'OFM极简矢量', stack: ['vector_ofm_positron'] },
    { id: 'vector_ofm_dark_preset', label: 'OFM深色矢量', stack: ['vector_ofm_dark'] },
    { id: 'vector_ofm_fiord_preset', label: 'OFM蓝调矢量', stack: ['vector_ofm_fiord'] },
    { id: 'vector_versatiles_colorful_preset', label: 'VersaTiles彩色矢量', stack: ['vector_versatiles_colorful'] },
    { id: 'vector_maplibre_demo_preset', label: 'MapLibre演示矢量', stack: ['vector_maplibre_demo'] },
    { id: 'vector_stadia_alidade_smooth_preset', label: 'Stadia柔和', stack: ['vector_stadia_alidade_smooth'] },
    { id: 'vector_stadia_alidade_smooth_dark_preset', label: 'Stadia柔和深色', stack: ['vector_stadia_alidade_smooth_dark'] },
    { id: 'vector_stadia_alidade_bright_preset', label: 'Stadia明亮', stack: ['vector_stadia_alidade_bright'] },
    { id: 'vector_stadia_outdoors_preset', label: 'Stadia户外', stack: ['vector_stadia_outdoors'] },
    { id: 'vector_stadia_osm_bright_preset', label: 'Stadia OSM明亮', stack: ['vector_stadia_osm_bright'] },
    { id: 'vector_stadia_stamen_toner_preset', label: 'Stadia黑白', stack: ['vector_stadia_stamen_toner'] },
    { id: 'vector_stadia_stamen_terrain_preset', label: 'Stadia地形', stack: ['vector_stadia_stamen_terrain'] },
    { id: 'vector_stadia_stamen_watercolor_preset', label: 'Stadia水彩', stack: ['vector_stadia_stamen_watercolor'] },
    { id: 'vector_maptiler_streets-v4_preset', label: 'MapTiler街道', stack: ['vector_maptiler_streets-v4'] },
    { id: 'vector_maptiler_dataviz-v4-light_preset', label: 'MapTiler数据浅色', stack: ['vector_maptiler_dataviz-v4-light'] },
    { id: 'vector_maptiler_dataviz-v4-dark_preset', label: 'MapTiler数据深色', stack: ['vector_maptiler_dataviz-v4-dark'] },
    { id: 'vector_maptiler_topo-v4_preset', label: 'MapTiler地形', stack: ['vector_maptiler_topo-v4'] },
    { id: 'vector_maptiler_outdoor-v4_preset', label: 'MapTiler户外', stack: ['vector_maptiler_outdoor-v4'] },
    { id: 'vector_jawg_streets_preset', label: 'Jawg街道', stack: ['vector_jawg_streets'] },
    { id: 'vector_jawg_dark_preset', label: 'Jawg深色', stack: ['vector_jawg_dark'] },
    { id: 'vector_jawg_light_preset', label: 'Jawg浅色', stack: ['vector_jawg_light'] },
    { id: 'vector_jawg_terrain_preset', label: 'Jawg地形', stack: ['vector_jawg_terrain'] },
    { id: 'vector_jawg_lagoon_preset', label: 'Jawg蓝调', stack: ['vector_jawg_lagoon'] },
    { id: 'vector_jawg_sunny_preset', label: 'Jawg暖色', stack: ['vector_jawg_sunny'] },
    { id: 'vector_jawg_blueprint_preset', label: 'Jawg蓝图', stack: ['vector_jawg_blueprint'] },
    { id: 'vector_protomaps_light_preset', label: 'Protomaps明亮', stack: ['vector_protomaps_light'] },
    { id: 'vector_protomaps_dark_preset', label: 'Protomaps深色', stack: ['vector_protomaps_dark'] },
    { id: 'vector_protomaps_white_preset', label: 'Protomaps白色', stack: ['vector_protomaps_white'] },
    { id: 'vector_protomaps_grayscale_preset', label: 'Protomaps灰度', stack: ['vector_protomaps_grayscale'] },
    { id: 'vector_protomaps_black_preset', label: 'Protomaps黑色', stack: ['vector_protomaps_black'] },
    { id: 'vector_americana_preset', label: 'OSM Americana矢量', stack: ['vector_americana'] },

    // V3.7.18：NASA GIBS 图层组（追加到末尾，保持 URL l 编号锚点）
    // stack 顺序 = 渲染底→顶（双引擎一致）：底座在前，专题/叠加层其次，注记最后。
    // order 仅用于目录排序与 URL l 编号契约，不参与 zIndex；层带由 zBand 决定。
    { id: 'imagery_nasa_blue_marble_preset', label: 'NASA蓝弹珠', stack: ['imagery_nasa_blue_marble', 'label_nasa_reference'] },
    { id: 'imagery_nasa_blue_marble_relief_preset', label: 'NASA蓝弹珠晕渲', stack: ['imagery_nasa_blue_marble_relief', 'label_nasa_reference'] },
    { id: 'imagery_nasa_blue_marble_bathymetry_preset', label: 'NASA蓝弹珠海陆浮雕', stack: ['imagery_nasa_blue_marble_bathymetry', 'label_nasa_reference'] },
    { id: 'imagery_nasa_black_marble_dnb_preset', label: 'NASA黑弹珠夜光', stack: ['imagery_nasa_black_marble_dnb', 'label_nasa_reference'] },
    { id: 'imagery_nasa_modis_terra_true_preset', label: 'NASA MODIS真彩色', stack: ['imagery_nasa_modis_terra_true', 'label_nasa_reference'] },
    { id: 'imagery_nasa_viirs_noaa20_true_preset', label: 'NASA VIIRS NOAA-20真彩色', stack: ['imagery_nasa_viirs_noaa20_true', 'label_nasa_reference'] },
    { id: 'imagery_nasa_viirs_snpp_true_preset', label: 'NASA VIIRS NPP真彩色', stack: ['imagery_nasa_viirs_snpp_true', 'label_nasa_reference'] },
    { id: 'imagery_nasa_modis_terra_721_preset', label: 'NASA MODIS假彩色721', stack: ['imagery_nasa_modis_terra_721', 'label_nasa_reference'] },
    { id: 'imagery_nasa_landsat_weld_true_monthly_preset', label: 'NASA Landsat全球真彩色', stack: ['imagery_nasa_landsat_weld_true_monthly', 'label_nasa_reference_15m'] },
    { id: 'terrain_nasa_srtm_color_preset', label: 'NASA SRTM高程', stack: ['terrain_nasa_srtm_color', 'label_nasa_reference'] },
    { id: 'terrain_nasa_aster_color_relief_preset', label: 'NASA ASTER晕渲', stack: ['terrain_nasa_aster_color_relief', 'label_nasa_reference'] },
    { id: 'terrain_nasa_gedi_biomass_preset', label: 'NASA GEDI生物量', stack: ['imagery_nasa_blue_marble_bathymetry', 'terrain_nasa_gedi_biomass', 'label_nasa_reference'] },
    { id: 'terrain_nasa_modis_snow_ndsi_preset', label: 'NASA MODIS积雪', stack: ['imagery_nasa_blue_marble_bathymetry', 'terrain_nasa_modis_snow_ndsi', 'label_nasa_reference'] },
    { id: 'terrain_nasa_modis_snow_daily_preset', label: 'NASA MODIS积雪(日)', stack: ['imagery_nasa_blue_marble_bathymetry', 'terrain_nasa_modis_snow_daily', 'label_nasa_reference'] },
    { id: 'terrain_nasa_viirs_ndvi_8day_preset', label: 'NASA VIIRS植被指数', stack: ['imagery_nasa_blue_marble_bathymetry', 'terrain_nasa_viirs_ndvi_8day', 'label_nasa_reference'] },
    { id: 'terrain_nasa_landsat_ndvi_annual_preset', label: 'NASA Landsat植被年产品', stack: ['imagery_nasa_blue_marble_bathymetry', 'terrain_nasa_landsat_ndvi_annual', 'label_nasa_reference'] },
    { id: 'terrain_nasa_landsat_ndvi_monthly_preset', label: 'NASA Landsat植被月产品', stack: ['imagery_nasa_blue_marble_bathymetry', 'terrain_nasa_landsat_ndvi_monthly', 'label_nasa_reference'] },
    { id: 'terrain_nasa_smap_soil_moisture_preset', label: 'NASA SMAP土壤水分', stack: ['imagery_nasa_blue_marble_bathymetry', 'terrain_nasa_smap_soil_moisture', 'label_nasa_reference'] },
    { id: 'theme_nasa_ghrsst_sst_preset', label: 'NASA MUR海表温度', stack: ['imagery_nasa_blue_marble', 'theme_nasa_ghrsst_sst', 'label_nasa_reference'] },
    { id: 'theme_nasa_modis_chlorophyll_preset', label: 'NASA MODIS叶绿素', stack: ['imagery_nasa_blue_marble', 'theme_nasa_modis_chlorophyll', 'label_nasa_reference'] },
    { id: 'theme_nasa_modis_aod_preset', label: 'NASA MODIS气溶胶', stack: ['imagery_nasa_blue_marble', 'theme_nasa_modis_aod', 'label_nasa_reference'] },
    { id: 'theme_nasa_airs_precipitation_preset', label: 'NASA AIRS降水', stack: ['imagery_nasa_blue_marble', 'theme_nasa_airs_precipitation', 'label_nasa_reference'] },
    { id: 'theme_nasa_modis_cloud_fraction_preset', label: 'NASA MODIS云量', stack: ['imagery_nasa_blue_marble', 'theme_nasa_modis_cloud_fraction', 'label_nasa_reference'] },
    { id: 'theme_nasa_merra2_dust_preset', label: 'NASA MERRA2沙尘', stack: ['imagery_nasa_blue_marble', 'theme_nasa_merra2_dust', 'label_nasa_reference'] },
    { id: 'theme_nasa_firms_viirs_snpp_day_preset', label: 'NASA VIIRS火点', stack: ['imagery_nasa_blue_marble', 'theme_nasa_firms_viirs_snpp_day', 'label_nasa_reference'] },
    { id: 'label_nasa_reference_preset', label: 'NASA OSM注记', stack: ['imagery_nasa_blue_marble_bathymetry', 'label_nasa_reference'] },
    { id: 'label_nasa_reference_15m_preset', label: 'NASA OSM精细注记', stack: ['imagery_nasa_blue_marble_bathymetry', 'label_nasa_reference_15m'] },
    { id: 'theme_nasa_reference_features_preset', label: 'NASA OSM要素', stack: ['imagery_nasa_blue_marble_bathymetry', 'theme_nasa_reference_features'] },
    { id: 'theme_nasa_coastlines_preset', label: 'NASA OSM海岸线', stack: ['imagery_nasa_blue_marble_bathymetry', 'theme_nasa_coastlines'] },
    { id: 'theme_nasa_coastlines_15m_preset', label: 'NASA OSM精细海岸线', stack: ['imagery_nasa_blue_marble_bathymetry', 'theme_nasa_coastlines_15m'] },

    // 2026-11-29 实测通过：free-basemaps-20261129.md 候选（追加末尾，保持 l 编号锚点）
    // 叠加注记前先判定底图是否自带注记：矢量瓦片样式、OSM 全样式、带注记的国家/地区底图均已自带，
    // 禁止再叠 label_nasa_reference（会双套标注）；仅无注记的影像/正射/专题底座才追加。
    { id: 'theme_noaa_nowcoast_radar_preset', label: 'NOAA天气雷达', stack: ['imagery_esri_world_imagery', 'theme_noaa_nowcoast_radar', 'label_nasa_reference'] },
    { id: 'theme_eumetview_mtg_rgb_preset', label: 'MTG全圆盘', stack: ['imagery_nasa_blue_marble', 'theme_eumetview_mtg_rgb', 'label_nasa_reference'] },
    { id: 'terrain_gebco_latest_preset', label: '海底地形', stack: ['theme_gebco_latest', 'label_nasa_reference'] },
    { id: 'electronic_waymarked_hiking_preset', label: '徒步路线叠加', stack: ['imagery_esri_world_imagery', 'electronic_waymarked_hiking', 'label_nasa_reference'] },
    { id: 'electronic_waymarked_cycling_preset', label: '骑行路线叠加', stack: ['imagery_esri_world_imagery', 'electronic_waymarked_cycling', 'label_nasa_reference'] },
    { id: 'electronic_waymarked_mtb_preset', label: '山地车路线叠加', stack: ['imagery_esri_world_imagery', 'electronic_waymarked_mtb', 'label_nasa_reference'] },
    { id: 'electronic_waymarked_slopes_preset', label: '滑雪道叠加', stack: ['imagery_esri_world_imagery', 'electronic_waymarked_slopes', 'label_nasa_reference'] },
    { id: 'electronic_opensnowmap_pistes_preset', label: 'OpenSnowMap雪道', stack: ['imagery_esri_world_imagery', 'electronic_opensnowmap_pistes', 'label_nasa_reference'] },
    { id: 'electronic_osm_france_preset', label: 'OSM France', stack: ['electronic_osm_france'] },
    { id: 'electronic_osm_hot_preset', label: 'OSM HOT', stack: ['electronic_osm_hot'] },
    { id: 'imagery_esri_world_imagery_preset', label: '全球影像', stack: ['imagery_esri_world_imagery', 'label_nasa_reference'] },
    { id: 'terrain_eox_terrain_light_preset', label: '浅色地形镶嵌', stack: ['terrain_eox_terrain_light', 'label_nasa_reference'] },
    { id: 'electronic_mella_countries_preset', label: '深色国家图', stack: ['electronic_mella_countries'] },
    { id: 'imagery_france_ign_ortho_preset', label: '法国正射影像', stack: ['imagery_france_ign_ortho', 'label_nasa_reference'] },
    { id: 'electronic_germany_basemapde_preset', label: '德国地形图', stack: ['electronic_germany_basemapde'] },
    { id: 'electronic_bkg_topplusopen_preset', label: 'TopPlusOpen地形图', stack: ['electronic_bkg_topplusopen'] },
    { id: 'electronic_netherlands_pdok_preset', label: '荷兰标准背景图', stack: ['electronic_netherlands_pdok'] },
    { id: 'electronic_japan_gsi_std_preset', label: '日本标准图', stack: ['electronic_japan_gsi_std'] },
    { id: 'imagery_spain_ign_pnoa_preset', label: '西班牙PNOA正射', stack: ['imagery_spain_ign_pnoa', 'label_nasa_reference'] },
    { id: 'imagery_usgs_naip_wms_preset', label: 'NAIP航片', stack: ['imagery_usgs_naip_wms', 'label_nasa_reference'] },
    { id: 'vector_maptoolkit_summer_preset', label: '夏日矢量图', stack: ['vector_maptoolkit_summer'] },
    { id: 'vector_maptoolkit_hiking_preset', label: '徒步矢量图', stack: ['vector_maptoolkit_hiking'] },

    // 2026-11-29 实测通过：Thunderforest 10 种样式（用户提供的 Hobby key）
    { id: 'electronic_thunderforest_cycle_preset', label: '骑行地图', stack: ['electronic_thunderforest_cycle'] },
    { id: 'electronic_thunderforest_transport_preset', label: '交通地图', stack: ['electronic_thunderforest_transport'] },
    { id: 'terrain_thunderforest_landscape_preset', label: '自然地貌图', stack: ['terrain_thunderforest_landscape'] },
    { id: 'terrain_thunderforest_outdoors_preset', label: '户外地形图', stack: ['terrain_thunderforest_outdoors'] },
    { id: 'electronic_thunderforest_transport_dark_preset', label: '深色交通图', stack: ['electronic_thunderforest_transport_dark'] },
    { id: 'electronic_thunderforest_spinal_preset', label: '重金属主题图', stack: ['electronic_thunderforest_spinal'] },
    { id: 'electronic_thunderforest_pioneer_preset', label: '复古铁路图', stack: ['electronic_thunderforest_pioneer'] },
    { id: 'electronic_thunderforest_mobile_atlas_preset', label: '高对比图集', stack: ['electronic_thunderforest_mobile_atlas'] },
    { id: 'electronic_thunderforest_neighbourhood_preset', label: '社区街道图', stack: ['electronic_thunderforest_neighbourhood'] },
    { id: 'electronic_thunderforest_atlas_preset', label: '通用图集', stack: ['electronic_thunderforest_atlas'] },

    // 2026-11-29 实测通过：Tracestrack 栅格 4 种 + 矢量 1 种
    { id: 'terrain_tracestrack_topo_zh_preset', label: '中文地形图', stack: ['terrain_tracestrack_topo_zh'] },
    { id: 'terrain_tracestrack_topo_en_preset', label: '英文地形图', stack: ['terrain_tracestrack_topo_en'] },
    { id: 'electronic_tracestrack_standard_zh_preset', label: '中文标准图', stack: ['electronic_tracestrack_standard_zh'] },
    { id: 'terrain_tracestrack_topo_auto_preset', label: '自动语言地形图', stack: ['terrain_tracestrack_topo_auto'] },
    { id: 'vector_tracestrack_topo_preset', label: '地形矢量图', stack: ['vector_tracestrack_topo'] },

    // 2026-12-04 新增：天地图 MVT 主题族（同一瓦片源，样式表切换）。
    // 只允许追加到末尾——插入中间会使后续预设的 URL l 编号整体漂移，历史分享链接失效。
    {
        id: 'vector_tianditu_mvt_amap_preset',
        label: '天地图MVT(高德素雅)',
        stack: ['vector_tianditu_mvt_amap'],
    },
    {
        id: 'vector_tianditu_mvt_default_preset',
        label: '天地图MVT(官方默认)',
        stack: ['vector_tianditu_mvt_default'],
    },
    {
        id: 'vector_tianditu_mvt_google_preset',
        label: '天地图MVT(谷歌清新)',
        stack: ['vector_tianditu_mvt_google'],
    },
    {
        id: 'vector_tianditu_mvt_dark_preset',
        label: '天地图MVT(暗夜黑金)',
        stack: ['vector_tianditu_mvt_dark'],
    },

    // 2026-12-24 新增：高德旧版电子地图（style=7，原版 GCJ-02 + 代理纠偏 WGS-84）
    // 只允许追加到末尾——插入中间会使后续预设的 URL l 编号整体漂移，历史分享链接失效。
    {
        id: 'vector_amap_old_style7_gcj_preset',
        label: '高德旧版电子(GCJ)',
        stack: ['vector_amap_old_style7_gcj'],
    },
    {
        id: 'vector_amap_old_style7_wgs_preset',
        label: '高德旧版电子(WGS代理)',
        stack: ['vector_amap_old_style7_wgs'],
    },

    // 2027-01-01 新增：高德 MVT 2D 矢量瓦片。
    // 只允许追加到末尾——插入中间会使后续预设的 URL l 编号整体漂移，历史分享链接失效。
    {
        id: 'vector_amap_mvt_2d_preset',
        label: '高德MVT',
        stack: ['vector_amap_mvt_2d'],
    },
    {
        id: 'vector_amap_mvt_normal_preset',
        label: '高德MVT(标准3D)',
        stack: ['vector_amap_mvt_normal'],
    },
    {
        id: 'vector_amap_mvt_whitesmoke_preset',
        label: '高德MVT(远山黛)',
        stack: ['vector_amap_mvt_whitesmoke'],
    },
    {
        id: 'vector_amap_mvt_light_preset',
        label: '高德MVT(月光银)',
        stack: ['vector_amap_mvt_light'],
    },
    {
        id: 'vector_amap_mvt_fresh_preset',
        label: '高德MVT(草色青)',
        stack: ['vector_amap_mvt_fresh'],
    },
    {
        id: 'vector_amap_mvt_google_preset',
        label: '高德MVT(谷歌清新)',
        stack: ['vector_amap_mvt_google'],
    },
    {
        id: 'vector_amap_mvt_dark_preset',
        label: '高德MVT(幻影黑)',
        stack: ['vector_amap_mvt_dark'],
    },
    {
        id: 'vector_amap_mvt_grey_preset',
        label: '高德MVT(雅士灰)',
        stack: ['vector_amap_mvt_grey'],
    },
    {
        id: 'vector_amap_mvt_blue_preset',
        label: '高德MVT(靛青蓝)',
        stack: ['vector_amap_mvt_blue'],
    },
    {
        id: 'vector_amap_mvt_darkblue_preset',
        label: '高德MVT(极夜蓝)',
        stack: ['vector_amap_mvt_darkblue'],
    },
    {
        id: 'vector_amap_mvt_macaron_preset',
        label: '高德MVT(马卡龙)',
        stack: ['vector_amap_mvt_macaron'],
    },
    {
        id: 'vector_amap_mvt_wine_preset',
        label: '高德MVT(酱籽)',
        stack: ['vector_amap_mvt_wine'],
    },
    {
        id: 'vector_amap_mvt_graffiti_preset',
        label: '高德MVT(涂鸦)',
        stack: ['vector_amap_mvt_graffiti'],
    },

    {
        id: 'vector_amap_mvt_nolabel_preset',
        label: '高德MVT(无注记)',
        stack: ['vector_amap_mvt_nolabel'],
    },
];

/** Preset labels use the public 1-based URL layer number. */
export const ALL_BASEMAP_PRESETS: BasemapPresetDefinition[] = BASEMAP_PRESETS.map(
    (preset, index) => ({
        ...preset,
        label: `${index + 1} ${preset.label}`,
    }),
);

/**
 * URL 图层选项列表:用于 URL 参数 l 的图层索引映射(与 ALL_BASEMAP_PRESETS 同序)。
 * 原位于 basemapResolver.ts,随预设数据一并抽离至无 ol 依赖层。
 */
export const URL_LAYER_OPTIONS = ALL_BASEMAP_PRESETS.map((preset) => preset.id);
