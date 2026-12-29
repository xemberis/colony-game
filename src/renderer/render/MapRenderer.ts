import Phaser from 'phaser';
import { AmbientTrafficLayer } from './AmbientTrafficLayer';
import { CopperForgeLayer } from './CopperForgeLayer';
import { ensureRoadAtlas, ROAD_ATLAS, ROAD_DIRS } from './roadAtlas';
import { bakeGroundTexture } from './groundTexture';
import type { RoadCell } from '../state/roadPath';
import { MASK_FILL_WHITE } from '../../shared/visualConstants';
import type { WorldMapAccessor } from '../state/worldMap';
import type { BuildingInstance } from '../data/schema';
import { BUILDING_REGISTRY, getBuildingDef } from '../data/buildingRegistry';
import { computeAdjacencyMul, type BuildingProductionDetail } from '../state/productionSystem';
import { computeTerrainOutputMul, meetsTerrainPlacement } from '../state/terrainOutput';
import { formatRate } from '../state/productionSystem';
import { ROAD_STATUS_LABELS, type BuildingLogistics } from '../state/roadNetwork';
import { RESOURCE_LABEL } from '../data/resourceRegistry';
import { getEleganceSource, footprintDistance } from '../state/eleganceSystem';
import { isHousing } from '../state/housingEvolution';

import { COLORS, COLORS_HEX, UI } from '../../shared/palette';
import { terrainColor, resourceNodeColor, resourceNodePoints, TILE_SIZE, NODE_MARKER_INSET } from './mapColors';
import { getBuildingSigil } from './buildingSigils';
import { getBuildingAnchor } from './buildingAnchorOverrides';
import { wallDepthCrop, type HouseXY } from './wallDepthCrop';
import { ISO_TILE_W, ISO_TILE_H, gridToIso, gridCenterToIso, isoToGridF } from './iso';
import { readScroll, readZoom } from './viewportMath';
import { MAP_ZOOM_MAX, type Rect } from './cameraMath';
import { fitZoomFor, coverZoomFor, closeZoomFor, clampScrollFor, scrollForZoomAtAnchor, clampZoom } from './cameraMath';
import { fitMapCaption, worldRectForMask, worldToGridCell } from './viewportMath';
import { ALL_SCATTER_IDS, SCATTER_BY_TERRAIN, RIVER_EDGE, SCATTER_KEY_PREFIX, type ScatterSlot } from '../data/scatterConfig';
import { createRng, type RngHandle } from '../state/rng';
import { bankProfile, terrainRelief, surfaceStyle, TERRAIN_NEIGHBORS, visualNoise, waterStreak, FIELD_IDS, FIELD_COLORS, fieldRows, wallContact, wallNeighborPairs, type GroundPoint } from './terrainDetail';
import { findRiverBends, bendShoulder, highlandFacets } from './mapMasses';
import { SMOKE_BUILDING_IDS, MARKET_BUILDING_IDS, FARM_BUILDING_IDS, FARM_SEASON_TINTS, SMOKE_TEX_KEY, SPARKLE_TEX_KEY } from './buildingAnims';

// Current WebPs: transparent pixels below the painted contact, out of 1024.
const LAND_PLANT_BOTTOM_PAD: Readonly<Partial<Record<string, number>>> = {
  tree_locust: 56, tree_mulberry: 101, tree_pine: 41, tree_willow: 43, bush_shrub: 87,
};

const TERRAIN_PREFERENCE_IDS = new Set(['bld_farm', 'bld_hemp_field', 'bld_mulberry_grove', 'bld_woodcutter', 'bld_quarry', 'bld_water_mill', 'bld_tin_mine']);

/** v0.9：左右面板折叠时只露 28px 竖条；recompute 视口要靠它 */
export const PANEL_COLLAPSED_WIDTH = 28;

/** v1.0 #5：地图缩放范围。MAP_ZOOM_MAX 看细节；缩小**真实下限是 fitMinZoom()**（整张图刚好装进视口，
 *  随地图/视口大小动态变化），不是 MAP_ZOOM_MIN——后者只作为 ZoomControl 的名义参考，UI 实际锁止取
 *  getMinZoom()。中间档由 ZOOM_STEP 控制。 */
export { MAP_ZOOM_MIN, MAP_ZOOM_MAX } from './cameraMath';
export interface MapCameraView { x: number; y: number; zoom: number; fitAll: boolean }
/** v2：缩放每档乘法因子（放大 ×、缩小 ÷）。适配 fit≈0.1 的小 zoom 量级——加法步进会一步越界。 */
export const MAP_ZOOM_STEP_FACTOR = 1.2;
/** v4：近景放大上限的参数——最大放大时屏幕大约容纳 BUILDINGS_ON_SCREEN_TARGET 栋平均建筑。
 *  代表性建筑占地 AVG_BUILDING_TILES×AVG_BUILDING_TILES 格（多数 2×2~3×3，取 3）。
 *  想让建筑显得更小、屏里更多栋 → 调大 BUILDINGS_ON_SCREEN_TARGET；想更近 → 调小。MAP_ZOOM_MAX=2.0 是硬上限。 */
export const AVG_BUILDING_TILES = 3;
export const BUILDINGS_ON_SCREEN_TARGET = 8;
/** 建筑精灵缩放上限：防细高/窄地基建筑(footprintWidthFrac 极小)算出爆炸性 scale 撑满屏。
 *  正常建筑 scale≈0.2~0.6，1.5 留足余量又能拦住异常值。 */
export const MAP_BUILDING_MAX_SCALE = 1.5;

const FINISHED_PAINTED_CONTACT_IDS = new Set([
  'bld_market', 'bld_water_mill',
  'bld_bamboo_garden', 'bld_willow_pavilion', 'bld_brewery',
  'bld_tile_house', 'bld_manor', 'bld_stone_plaza', 'bld_ward_arch',
  'bld_well', 'bld_academy', 'bld_ancestor_shrine', 'bld_stele_yard',
  'bld_pottery_kiln', 'bld_loom_house', 'bld_charcoal_kiln',
  'bld_censor', 'bld_observatory', 'bld_nine_cauldrons',
  'bld_palace', 'bld_grand_temple', 'bld_stable',
  'bld_woodcutter', 'bld_quarry', 'bld_tin_mine',
  'bld_village_school', 'bld_envoy_lodge', 'bld_granary',
  'bld_beacon_tower', 'bld_watchtower', 'bld_imperial_guard',
  'bld_house', 'bld_relay_station', 'bld_barracks',
  'bld_iron_forge', 'bld_training_ground', 'bld_chariot_works',
  'bld_smithy', 'bld_post_road',
]);

/** 折叠态查询接口；MapRenderer 不直接耦合 GameStore，由 GameScene 注入 */
export interface PanelLayoutSource {
  isLeftCollapsed(): boolean;
  isRightCollapsed(): boolean;
  extraTopInset?(): number;
}

/**
 * MapRenderer：把 WorldMap + buildings 画到 Phaser Graphics 上（Slice D）。
 *
 * 设计原则：
 *   - 一次性 bake terrain 到底层 Graphics（少量重绘成本，大幅省掉 per-frame 开销）
 *   - 资源点画在 terrain 上方独立 layer
 *   - buildings 单独 layer，方便后续 Slice E 加 hover/click
 *   - rerender* 方法只在数据变化时调用（不放在 update loop）
 */

/** 按亮度因子 f 抖动一个 0xRRGGBB 颜色（每通道 ×f，clamp 0..255）。用于地形 per-tile 杂斑。 */
function jitterColor(c: number, f: number): number {
  const r = Math.min(255, Math.round(((c >> 16) & 0xff) * f));
  const g = Math.min(255, Math.round(((c >> 8) & 0xff) * f));
  const b = Math.min(255, Math.round((c & 0xff) * f));
  return (r << 16) | (g << 8) | b;
}

interface TerrainDetailChunk {
  gfx: Phaser.GameObjects.Graphics;
  bounds: Rect;
  key?: string;
  image?: Phaser.GameObjects.Image;
  used: number;
}

let nextTerrainDetailKey = 0;

export interface BuildHoverPreview {
  gridX: number; gridY: number; w: number; h: number; valid: boolean;
  defId?: string;
  buildings?: readonly BuildingInstance[];
  ignoreIndex?: number;
  farmYield?: { output: number; access: BuildingLogistics };
}

export class MapRenderer {
  private roadGfx: Phaser.GameObjects.Graphics | null = null;
  private roadImages: Phaser.GameObjects.Image[] = [];
  private scatterCell = new WeakMap<Phaser.GameObjects.Image, {x:number; y:number}>();
  private roadPreviewGfx: Phaser.GameObjects.Graphics | null = null;
  private coverageGfx: Phaser.GameObjects.Graphics | null = null;
  private feedbackTexts: Phaser.GameObjects.Text[] = [];
  private shortageTexts: Phaser.GameObjects.Text[] = [];
  private buildPreview: BuildHoverPreview | null = null;
  private terrainHintGfx: Phaser.GameObjects.Graphics | null = null;
  private terrainHintKey = '';
  private terrainGfx: Phaser.GameObjects.Graphics | null;
  private groundSurface: ReturnType<typeof bakeGroundTexture>;
  private terrainDetailGfx: Phaser.GameObjects.Graphics | null;
  private terrainDetailChunks: TerrainDetailChunk[] = [];
  private terrainDetailAccess = 0;
  /** 等距投影：让最左 tile 的 local x = 0（最左点出现在 gy=height-1 行）。constructor 算定。 */
  private isoOffsetX = 0;
  /** 等距地图在屏幕上的菱形包围盒像素尺寸（相机居中/clamp 用）。constructor 算定。 */
  private mapPxW = 0;
  private mapPxH = 0;
  private nodesGfx: Phaser.GameObjects.Graphics | null;
  private buildingsGfx: Phaser.GameObjects.Graphics | null;
  private hoverGfx: Phaser.GameObjects.Graphics | null;
  /** Slice H：建筑沙印 Text 对象池 — rerender 时按需复用/扩展，避免每次 destroy+new */
  private sigilTexts: Phaser.GameObjects.Text[] = [];
  private phaseSigils: Phaser.GameObjects.Text[] = [];
  /** 平行数组：上次每个 sigil text 的 fontPx，用于跳过未变 setFontSize（DeepSeek 二审 perf） */
  private sigilLastFontPx: number[] = [];
  /** 平行数组：上次每个 sigil text 的颜色 hex，用于跳过未变 setColor */
  private sigilLastColor: string[] = [];
  /** v0.9 Pillar 3.2：建筑 sprite 池 — 与 sigilTexts 同 idx 平行，
   *  texture 已加载用 image，否则用 sigil；二者择一显示。 */
  private buildingImages: Phaser.GameObjects.Image[] = [];
  private wallDepthImages: Phaser.GameObjects.Image[] = [];
  /** W4 散布层：树/石等绝对坐标精灵，一次性烘焙，随 recenter 平移（与建筑精灵同机制）。 */
  private scatterOccupied = new Set<string>();
  private scatterTextures: readonly unknown[] = [];
  private scatterTint: number | undefined;
  private scatterImages: Phaser.GameObjects.Image[] = [];
  /** 地形贴图层（TileSprite + 类型遮罩）：把 plain.webp 等无缝纹理贴到对应地形 tile。
   *  不用当年出畸变的 RenderTexture，改 TileSprite+GeometryMask。每种地形一层。 */
  private terrainTexLayers: { sprite: Phaser.GameObjects.TileSprite; maskGfx: Phaser.GameObjects.Graphics; mask: Phaser.Display.Masks.GeometryMask }[] = [];
  /** 平行数组：上次每个 image 的 textureKey，用于跳过未变 setTexture（避免重测纹理） */
  private buildingImageLastKey: string[] = [];
  /** Slice H：建造完成 800ms 金边脉冲 — 一次一个临时 Graphics，淡出后销毁
   * 同时存 tween 引用，destroy 时能 stop()，避免 onComplete 在 destroy 之后还触发 NPE
   */
  private activePulses: Array<{ g: Phaser.GameObjects.Graphics; tween: Phaser.Tweens.Tween }> = [];
  /** Phase4 Juice：上浮淡出的飘字（建成/晋阶/资源大变动）。同 activePulses 做 tween 跟踪 + destroy 清理。 */
  private floatLabels: Array<{ t: Phaser.GameObjects.Text; tween: Phaser.Tweens.Tween }> = [];
  /** 脉冲淡出毫秒 */
  private static readonly PULSE_MS = 800;
  /** 飘字上浮淡出毫秒 */
  private static readonly FLOAT_MS = 1100;
  // origin 不再 readonly：resize 时需要 recenter
  private originX: number;
  private originY: number;
  private readonly width: number;
  private readonly height: number;
  private readonly scene: Phaser.Scene;
  /** 持有 accessor 以便窗口 resize 后重烘焙 RT（清掉可能被 renderer resize 污染的 framebuffer） */
  private readonly accessor: WorldMapAccessor;
  private destroyed = false;
  /** A-3：冬季雪花粒子发射器 */
  private snowEmitter: Phaser.GameObjects.Particles.ParticleEmitter | null = null;
  /** A-4：建筑微动画粒子发射器池 */
  private buildingEmitters: Phaser.GameObjects.Particles.ParticleEmitter[] = [];
  /** A-4：当前季节（农田色调用） */
  private currentSeason: 0 | 1 | 2 | 3 = 0;
  private groundBuildings: readonly BuildingInstance[] = [];
  /** v0.9：可见视口 mask graphic（不渲染，仅作为 GeometryMask 形状源）。所有地图层 + sigil + pulse 走它。 */
  private viewportMaskGfx: Phaser.GameObjects.Graphics | null = null;
  private viewportMask: Phaser.Display.Masks.GeometryMask | null = null;
  private traffic: AmbientTrafficLayer | null = null;
  private copperForges: CopperForgeLayer | null = null;
  private trafficView: Rect = { x: 0, y: 0, w: 0, h: 0 };
  /** 折叠态来源（GameScene 注入；不传时所有面板视为展开） */
  private panelSource: PanelLayoutSource | null = null;

  /**
   * 计算可用视口（考虑 HUD + 左右面板的折叠态）。
   * v0.9 升级：折叠态下 left/right inset 缩到 PANEL_COLLAPSED_WIDTH+16；展开态保持原 256/280+16。
   */
  getViewportBounds(): Rect {
    const cam = this.scene.cameras.main;
    return this.computeViewportRect(cam.width, cam.height);
  }

  private computeViewportRect(camWidth: number, camHeight: number): { x: number; y: number; w: number; h: number } {
    const leftCollapsed = this.panelSource?.isLeftCollapsed() ?? false;
    const rightCollapsed = this.panelSource?.isRightCollapsed() ?? false;
    const leftPanelW = leftCollapsed ? PANEL_COLLAPSED_WIDTH : UI.buildPanelWidth;
    const rightPanelW = rightCollapsed ? PANEL_COLLAPSED_WIDTH : UI.rightPanelWidth;
    const leftInset = 8 + leftPanelW + 8;
    const rightInset = rightPanelW + 8 + 8;
    const topInset = UI.topbarHeight + UI.toolbarHeight + UI.settlementbarHeight + (this.panelSource?.extraTopInset?.() ?? 0) + 8; // 2026-06-19：顶栏 + 主功能工具栏
    const bottomInset = 8;
    return {
      x: leftInset,
      y: topInset,
      w: Math.max(0, camWidth - leftInset - rightInset),
      h: Math.max(0, camHeight - topInset - bottomInset),
    };
  }

  private static readonly ISO_HW = ISO_TILE_W / 2;
  private static readonly ISO_HH = ISO_TILE_H / 2;
  /** 等距：格子顶点 → 图层局部坐标（iso.ts 纯投影 + isoOffsetX 平移，保证 local x ≥ 0）。 */
  private isoVert(gx: number, gy: number): { x: number; y: number } {
    const p = gridToIso(gx, gy);
    return { x: p.sx + this.isoOffsetX, y: p.sy };
  }

  /** 等距：格子中心 → 图层局部坐标（iso.ts 纯投影 + 平移，便于精灵 bottom-center 落位）。 */
  private isoCenter(gx: number, gy: number): { x: number; y: number } {
    const p = gridCenterToIso(gx, gy);
    return { x: p.sx + this.isoOffsetX, y: p.sy };
  }

  /** footprint(wT×hT 格) 块的菱形：中心局部坐标 cx/cy + 相对中心的 4 顶点 rel（脉冲缩放用）。 */
  private footprintDiamond(gx: number, gy: number, wT: number, hT: number):
    { cx: number; cy: number; rel: { x: number; y: number }[] } {
    const top = this.isoVert(gx, gy);
    const right = this.isoVert(gx + wT, gy);
    const bot = this.isoVert(gx + wT, gy + hT);
    const left = this.isoVert(gx, gy + hT);
    const cx = (top.x + bot.x) / 2;
    const cy = (top.y + bot.y) / 2;
    return {
      cx, cy, rel: [
        { x: top.x - cx, y: top.y - cy }, { x: right.x - cx, y: right.y - cy },
        { x: bot.x - cx, y: bot.y - cy }, { x: left.x - cx, y: left.y - cy },
      ],
    };
  }

  /**
   * 计算地图 origin，使等距菱形地图（mapPxW×mapPxH）居中于"可用视口"
   * （扣除 HUD 顶栏 + 左 BuildPanel + 右 CourtPanel 后的中央矩形）。
   */
  private computeOrigin(camWidth: number, camHeight: number): { x: number; y: number } {
    const vp = this.computeViewportRect(camWidth, camHeight);
    return {
      x: vp.x + Math.floor((vp.w - this.mapPxW) / 2),
      y: vp.y + Math.floor((vp.h - this.mapPxH) / 2),
    };
  }

  /** v0.9：把 mask graphic 重画到当前视口矩形，并把 mask 应用到所有地图 layer。
   *  hotfix#4：vp.w / vp.h <= 0 时**不重画**，保留上一帧正确的 mask；否则中间帧
   *  把 mask 变成 0×0 会让整个地图层不可见，肉眼看就是"卡死"。
   *  v1.0 #5：mask 是世界坐标对象，相机 zoom/scroll 后会被一起变换。要让它最终 render
   *  到固定的 screen viewport (vp.x..vp.x+vp.w)，反向除 zoom + 加 scroll 补偿
   *  （算式在 viewportMath.worldRectForMask）。 */
  private refreshViewportMask(): void {
    if (this.destroyed) return;
    const cam = this.scene.cameras.main;
    const vp = this.computeViewportRect(cam.width, cam.height);
    if (vp.w <= 0 || vp.h <= 0) {
      this.trafficView = { x: 0, y: 0, w: 0, h: 0 };
      return;
    }
    const mg = this.viewportMaskGfx;
    if (!mg) return;
    const r = worldRectForMask(
      vp,
      (cam.zoom as number | undefined),
      (cam.scrollX as number | undefined),
      (cam.scrollY as number | undefined),
    );
    this.trafficView = r;
    this.updateScatterVisibility(r);
    mg.clear();
    mg.fillStyle(MASK_FILL_WHITE, 1);
    mg.fillRect(r.x, r.y, r.w, r.h);
    this.updateTerrainDetailVisibility(r, readZoom(cam));
    this.refreshTerrainHints(r);
    this.refreshFeedbackTextScale();
  }

  /**
   * v1.0 #5：缩放地图。anchorScreenX/Y 给定时在该屏幕点居中（鼠标滚轮放在哪缩在哪），
   * 否则在 viewport 中心缩。zoom clamp 到 [MAP_ZOOM_MIN, MAP_ZOOM_MAX]，缩放后调
   * clampScroll + refreshViewportMask 一并刷新。返回实际生效的 zoom 值。
   */
  setMapZoom(targetZoom: number, anchorScreenX?: number, anchorScreenY?: number): number {
    if (this.destroyed) return 1;
    const cam = this.scene.cameras.main;
    const oldZoom = readZoom(cam);
    const minZoom = this.getMinZoom();
    const newZoom = clampZoom(targetZoom, minZoom, this.getMaxZoom());
    if (Math.abs(newZoom - oldZoom) < 1e-4) return oldZoom;
    const vp = this.computeViewportRect(cam.width, cam.height);
    // DeepSeek 复审[安全]：锚点可能是异常 pointer 传来的 NaN——非有限值回退到视口中心，避免写 NaN scroll 崩渲染。
    const ax = (anchorScreenX !== undefined && Number.isFinite(anchorScreenX)) ? anchorScreenX : (vp.x + vp.w / 2);
    const ay = (anchorScreenY !== undefined && Number.isFinite(anchorScreenY)) ? anchorScreenY : (vp.y + vp.h / 2);
    const cur = readScroll(cam);
    const next = scrollForZoomAtAnchor(ax, ay, oldZoom, newZoom, cur.x, cur.y);
    if (typeof cam.setZoom === 'function') cam.setZoom(newZoom);
    cam.scrollX = next.x;
    cam.scrollY = next.y;
    this.clampScroll();
    this.rememberView(vp, newZoom === minZoom);
    this.refreshViewportMask();
    return newZoom;
  }

  /**
   * 开局/主动重置默认铺满整图并居中。缩小到 getMinZoom 时可看全图。
   */
  private initialZoom(): number {
    return this.getDefaultZoom();
  }

  /**
   * v4：近景放大上限——玩家能放大到的最近档（约 BUILDINGS_ON_SCREEN_TARGET 栋建筑填满屏幕）。
   * 按真实 ISO tile 尺寸 + 建筑 footprint + 当前视口面积算出；不低于 coverZoom，不超过 MAP_ZOOM_MAX。
   * 开局/主动重置用 getDefaultZoom()。放大和窗口变化均受此上限约束。
   */
  getMaxZoom(): number {
    const cam = this.scene.cameras.main;
    const vp = this.computeViewportRect(cam.width, cam.height);
    const cover = this.coverZoom();
    if (vp.w <= 0 || vp.h <= 0) return Math.min(MAP_ZOOM_MAX, Math.max(cover, 1));
    // 一栋 AVG×AVG 建筑的等距包围盒（zoom=1）：宽 = AVG*ISO_TILE_W，高 = AVG*ISO_TILE_H。
    const bw = AVG_BUILDING_TILES * ISO_TILE_W;
    const bh = AVG_BUILDING_TILES * ISO_TILE_H;
    return closeZoomFor(vp.w, vp.h, bw, bh, BUILDINGS_ON_SCREEN_TARGET, cover);
  }

  /** v3：缩小下限 = fitMinZoom（整张地图刚好完整可见）。往外缩到这一档可看全图（带黑边），供 ZoomControl 判"最远"。 */
  getMinZoom(): number {
    return this.fitMinZoom();
  }

  /** 整张等距地图刚好装进可用视口的 fit 缩放（公式在 cameraMath.fitZoomFor）。 */
  private fitMinZoom(): number {
    const cam = this.scene.cameras.main;
    const vp = this.computeViewportRect(cam.width, cam.height);
    return fitZoomFor(vp.w, vp.h, this.mapPxW, this.mapPxH);
  }

  /** v3：铺满视口的缩放（公式在 cameraMath.coverZoomFor）。 */
  private coverZoom(): number {
    const cam = this.scene.cameras.main;
    const vp = this.computeViewportRect(cam.width, cam.height);
    return coverZoomFor(vp.w, vp.h, this.mapPxW, this.mapPxH);
  }

  /** 开局和主动重置的目标缩放 = 铺满整图并居中（= coverZoom）。 */
  getDefaultZoom(): number {
    return this.coverZoom();
  }

  /** v1.0 #5：当前相机 zoom（用于 UI 显示） */
  getMapZoom(): number {
    const cam = this.scene.cameras.main;
    return readZoom(cam);
  }

  /**
   * v1.0 #5：相机平移（屏幕像素）。dx/dy 正方向 = 鼠标向右/下拖。
   * 拖动逻辑：scrollX 减去 dx/zoom（向右拖 → 看到左边的世界 → scroll 减小）。
   */
  panBy(dxScreen: number, dyScreen: number): void {
    if (this.destroyed) return;
    const cam = this.scene.cameras.main;
    const z = readZoom(cam);
    const cur = readScroll(cam);
    cam.scrollX = cur.x - dxScreen / z;
    cam.scrollY = cur.y - dyScreen / z;
    this.clampScroll();
    if (cam.scrollX !== cur.x || cam.scrollY !== cur.y) {
      this.rememberView(this.computeViewportRect(cam.width, cam.height), false);
    }
    this.refreshViewportMask();
  }

  /** v1.0 #5：重置——居中到地图中心 tile（等距大地图下比 scroll=0 更"对准聚落区"）。 */
  resetView(): void {
    if (this.destroyed) return;
    this.manualView = null;
    const cam = this.scene.cameras.main;
    if (typeof cam.setZoom === 'function') cam.setZoom(this.initialZoom());
    this.centerOnTile(Math.floor(this.width / 2), Math.floor(this.height / 2));
  }

  // 存地图局部坐标，不存屏幕位置或整数格号。折叠面板、改变窗口大小均会平移地图原点。
  // 仅玩家平移/缩放时更新，避免连续 resize 的中间帧把焦点夹到边界后永久漂移。
  private manualView: MapCameraView | null = null;

  private rememberView(vp: Rect, fitAll: boolean): void {
    this.manualView = this.readCameraView(vp, fitAll) ?? this.manualView;
  }

  private readCameraView(vp: Rect, fitAll: boolean): MapCameraView | undefined {
    const cam = this.scene.cameras.main;
    const zoom = readZoom(cam);
    const { x, y } = readScroll(cam);
    if (vp.w <= 0 || vp.h <= 0 || !Number.isFinite(zoom) || zoom <= 0) return;
    const cx = x + (vp.x + vp.w / 2) / zoom - this.originX;
    const cy = y + (vp.y + vp.h / 2) / zoom - this.originY;
    if (Number.isFinite(cx) && Number.isFinite(cy)) return { x: cx, y: cy, zoom, fitAll };
  }

  captureCameraView(): MapCameraView | undefined {
    const cam = this.scene.cameras.main;
    const vp = this.computeViewportRect(cam.width, cam.height);
    return this.readCameraView(vp, Math.abs(readZoom(cam) - this.getMinZoom()) < 1e-4);
  }

  restoreCameraView(view: MapCameraView): void {
    if (this.destroyed) return;
    this.manualView = { ...view };
    const cam = this.scene.cameras.main;
    this.refitViewport(this.computeViewportRect(cam.width, cam.height));
  }

  private refitViewport(vp: Rect): void {
    this.recenter();
    const view = this.manualView;
    if (!view) {
      this.resetView();
      return;
    }
    const cam = this.scene.cameras.main;
    const min = this.getMinZoom();
    cam.setZoom?.(view.fitAll ? min : clampZoom(view.zoom, min, this.getMaxZoom()));
    const zoom = readZoom(cam);
    cam.scrollX = this.originX + view.x - (vp.x + vp.w / 2) / zoom;
    cam.scrollY = this.originY + view.y - (vp.y + vp.h / 2) / zoom;
    this.clampScroll();
    this.refreshViewportMask();
  }

  /** 把相机居中到某格（世界点 origin+isoCenter 落在可用视口中心）。初始 + reset 用。 */
  centerOnTile(gx: number, gy: number): void {
    if (this.destroyed) return;
    const cam = this.scene.cameras.main;
    const c = this.isoCenter(gx, gy);
    const z = readZoom(cam);
    const vp = this.computeViewportRect(cam.width, cam.height);
    cam.scrollX = (this.originX + c.x) - (vp.x + vp.w / 2) / z;
    cam.scrollY = (this.originY + c.y) - (vp.y + vp.h / 2) / z;
    this.clampScroll();
    this.refreshViewportMask();
  }

  /**
   * v1.0 #5：clamp camera scroll 让地图始终至少完全填满 viewport。
   * 当 zoom < 1 / 地图小于 viewport 时，scroll 锁回 0（由 originX 居中）。
   * 当 zoom > 1 / 地图大于 viewport 时，scroll 不能让 map 边离开 viewport 边。
   */
  private clampScroll(): void {
    const cam = this.scene.cameras.main;
    const vp = this.computeViewportRect(cam.width, cam.height);
    const z = readZoom(cam);
    const cur = readScroll(cam);
    const next = clampScrollFor(
      cur.x,
      cur.y,
      vp, z,
      this.originX, this.originY, this.mapPxW, this.mapPxH,
    );
    cam.scrollX = next.x;
    cam.scrollY = next.y;
  }

  /**
   * v0.9：注入折叠态查询源。GameScene 在 create 后调一次，传入读取 GameStore 的小 adapter。
   * 不传或 null 时视所有面板为展开。
   */
  setPanelLayoutSource(src: PanelLayoutSource | null): void {
    this.panelSource = src;
    this.refreshViewportMask();
    this.recenter();
  }

  /**
   * 窗口画布尺寸切换（maximize↔窗口化）后调：重新居中 + **重烘焙地貌/散布/资源点**。
   * renderer.resize() 理论上不毁 RT 的独立 framebuffer，但 Windows ANGLE 上切换瞬间可能留下
   * 损坏状态——重烘焙是廉价且确定的"复位"（仅真实 resize 时调，不在面板折叠时调）。
   */
  rebuildAfterResize(): void {
    if (this.destroyed) return;
    // 等距重写后地面是 Graphics 菱形（无 RenderTexture）→ resize 不再有 RT framebuffer 失效问题。
    // v2：退化帧（视口算出 ≤0，maximize 中间帧）一律跳过——既不重 fit 也不重烘焙，保留上一帧好状态；
    // 真正的居中由 ensureFittedToViewport() 在尺寸稳定后兜底完成（见 update 心跳）。
    const cam = this.scene.cameras.main;
    const vp = this.computeViewportRect(cam.width, cam.height);
    if (!Number.isFinite(vp.w) || !Number.isFinite(vp.h) || vp.w <= 0 || vp.h <= 0) return;
    this.refitViewport(vp);
    this.lastFitW = cam.width;
    this.lastFitH = cam.height;
    this.bakeTerrain(this.accessor);
    this.bakeResourceNodes(this.accessor);
  }

  /** 上次完成视口适配时的相机尺寸。 */
  private lastFitW = -1;
  private lastFitH = -1;

  /**
   * 请求下一帧重新适配可用视口，即使相机尺寸没变。
   * 用于"视口可用区变了但画布尺寸没变"的场景——面板折叠/展开、读档后布局变化。
   * 重置 lastFit 让 ensureFittedToViewport 下一帧必然重算（避免在事件回调里直接动相机的时序坑）。
   */
  requestRefit(): void {
    this.lastFitW = -1;
    this.lastFitH = -1;
  }

  /**
   * v2（修右下角偏移真因）：每帧 O(1) 守护。
   * 真因：构造时相机可能还停在配置尺寸（1366）而非真实最大化尺寸，或 maximize 过程中夹了退化帧，
   * 导致"居中只在错误尺寸上发生过一次、之后再没人纠正"。这里在 update 里轮询——
   *   - 视口退化（vp≤0）：跳过，等下一帧（自愈）。
   *   - 相机尺寸相对上次 fit 变化 >1px：恢复手动焦点，未操作时按开局默认视野居中。
   *   - 尺寸没变：直接 no-op，**不动用户的缩放/拖动**。
   */
  ensureFittedToViewport(): void {
    if (this.destroyed) return;
    const cam = this.scene.cameras.main;
    const w = cam.width;
    const h = cam.height;
    if (!Number.isFinite(w) || !Number.isFinite(h)) return;
    const vp = this.computeViewportRect(w, h);
    if (vp.w <= 0 || vp.h <= 0) return; // 退化帧：保留上一帧，等稳定
    if (Math.abs(w - this.lastFitW) <= 1 && Math.abs(h - this.lastFitH) <= 1) return; // 尺寸未变
    this.lastFitW = w;
    this.lastFitH = h;
    this.refitViewport(vp);
  }

  constructor(scene: Phaser.Scene, accessor: WorldMapAccessor) {
    const dim = accessor.getDimensions();
    this.width = dim.width;
    this.height = dim.height;
    this.scene = scene;
    this.accessor = accessor;

    // 等距投影几何：最左点在 gy=height-1 处 x = -(height-1)*HW；右移 isoOffsetX 让 local x≥0。
    this.isoOffsetX = (this.height - 1) * MapRenderer.ISO_HW;
    this.mapPxW = (this.width + this.height) * MapRenderer.ISO_HW;
    this.mapPxH = (this.width + this.height) * MapRenderer.ISO_HH;

    // 居中：地图放在"可用区域"（扣 HUD + 左右面板）中央，避免视觉黑边
    const cam = scene.cameras.main;
    // ★真因修复：把相机原点设为 (0,0)，让 zoom 以左上角为基准 → 屏幕坐标 = (世界 − scroll) × zoom，
    // 与本类所有 scroll/居中/clamp/锚点计算的简化模型一致。Phaser 默认原点 (0.5,0.5) 会让缩放绕画面中心，
    // 引入 中心×(1−zoom) 偏移项；zoom=1 时为 0（旧版无缩放故无碍），但 fit≈0.2 时该项达 ~768px，
    // 把整张地图（及 mask）整体推向右下角——这正是"开局甩到右下、缩放越小偏越多"的根因。
    if (typeof (cam as { setOrigin?: (x: number, y: number) => unknown }).setOrigin === 'function') {
      cam.setOrigin(0, 0);
    }
    const o = this.computeOrigin(cam.width, cam.height);
    this.originX = o.x;
    this.originY = o.y;

    this.terrainGfx = scene.add.graphics({ x: this.originX, y: this.originY });
    this.terrainGfx.setDepth(-10); // 纯色地形垫底；地形贴图层 -9 叠其上、节点/建筑/散布在 0+
    this.nodesGfx = scene.add.graphics({ x: this.originX, y: this.originY });
    this.buildingsGfx = scene.add.graphics({ x: this.originX, y: this.originY });
    // hover 在最上层（drawn last → 顶层），用于 Slice E 放置预览
    this.hoverGfx = scene.add.graphics({ x: this.originX, y: this.originY });
    this.hoverGfx.setDepth(19000);

    // v0.9：viewport mask —— 一个不渲染的 graphic，作为 GeometryMask 的形状源。
    // 用 setVisible(false) 让它不参与绘制；只用做 mask alpha 测试。
    this.viewportMaskGfx = scene.add.graphics();
    this.viewportMaskGfx.setVisible(false);
    this.viewportMask = this.viewportMaskGfx.createGeometryMask();
    this.traffic = new AmbientTrafficLayer(scene, accessor, (x, y) => this.gridToScreen(x, y), this.viewportMask);
    this.copperForges = new CopperForgeLayer(scene, this.viewportMask);
    this.terrainGfx.setMask(this.viewportMask);
    this.nodesGfx.setMask(this.viewportMask);
    this.buildingsGfx.setMask(this.viewportMask);
    this.hoverGfx.setMask(this.viewportMask);
    this.refreshViewportMask();
    this.terrainDetailGfx = scene.add.graphics({ x: this.originX, y: this.originY });
    this.terrainDetailGfx.setDepth(-8);
    this.terrainDetailGfx.setMask(this.viewportMask);

    this.bakeTerrain(accessor);
    this.rerenderRoads();
    this.bakeTerrainDetail(accessor);
    this.bakeResourceNodes(accessor);
    this.syncScatter(new Set()); // W4 散布层（树/石）
    this.groundSurface = bakeGroundTexture(scene, accessor, this.terrainGfx);
    if (this.groundSurface) {
      this.groundSurface.image.setMask(this.viewportMask);
      this.terrainGfx.clear().setVisible(false);
    } else {
      this.bakeTerrainTexture(accessor);
    }

    // 等距大地图：开局先缩到"概览"缩放（看到大片可用空地，破除"地图太小"错觉），再居中到地图中心。
    if (typeof cam.setZoom === 'function') cam.setZoom(this.initialZoom());
    this.centerOnTile(Math.floor(this.width / 2), Math.floor(this.height / 2));
    // 地图外/菱形空角的底色用暗土色，避免露出刺眼纯黑（比 BG_INK 略暖、低调）。
    if (typeof scene.cameras.main.setBackgroundColor === 'function') {
      scene.cameras.main.setBackgroundColor(0x241d14);
    }
    this.ensureAnimTextures();
  }

  private ensureAnimTextures(): void {
    const make = (this.scene as unknown as { make?: { graphics?: Function } }).make;
    if (!make?.graphics) return;
    if (!this.scene.textures || typeof this.scene.textures.exists !== 'function') return; // c930-05: 贴图面缺席回退，不构造期抛
    if (!this.scene.textures.exists(SMOKE_TEX_KEY)) {
      const g = make.graphics({ x: 0, y: 0 }, false) as Phaser.GameObjects.Graphics;
      g.fillStyle(0x666666, 0.6);
      g.fillCircle(4, 4, 4);
      (g as unknown as { generateTexture(k: string, w: number, h: number): void }).generateTexture(SMOKE_TEX_KEY, 8, 8);
      g.destroy();
    }
    if (!this.scene.textures.exists(SPARKLE_TEX_KEY)) {
      const g = make.graphics({ x: 0, y: 0 }, false) as Phaser.GameObjects.Graphics;
      g.fillStyle(0xffdd88, 0.9);
      g.fillCircle(2, 2, 2);
      (g as unknown as { generateTexture(k: string, w: number, h: number): void }).generateTexture(SPARKLE_TEX_KEY, 4, 4);
      g.destroy();
    }
  }

  /**
   * 等距地面烘焙：每个 tile 画成一个菱形（四个格点 (x,y)(x+1,y)(x+1,y+1)(x,y+1) 投影成顶/右/底/左），
   * 按地形上色。无 RenderTexture（故 resize 不再畸变）、无网格线（同型相邻菱形融成大色块，Anno 风）。
   * 手绘地貌贴图留 Phase 2；本阶段先用纯色菱形验证投影/对位。
   */
  private bakeTerrain(accessor: WorldMapAccessor): void {
    const g = this.terrainGfx;
    if (!g) return;
    g.clear();
    const read = (x: number, y: number) => accessor.getTile(x, y)?.terrain;
    const relief = highlandFacets(this.width, this.height, read);
    // 从后往前（x+y 递增）画，保证视觉叠压顺序自然
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const tile = accessor.getTile(x, y);
        if (!tile) continue;
        const top = this.isoVert(x, y);
        const right = this.isoVert(x + 1, y);
        const bottom = this.isoVert(x + 1, y + 1);
        const left = this.isoVert(x, y + 1);
        // Large-scale relief, rather than isolated noisy tiles.
        const color = surfaceStyle[tile.terrain]?.base ?? terrainColor(tile.terrain);
        const face = relief.get(y * this.width + x);
        if (face) {
          const center = this.isoCenter(x, y);
          const edges = [top, right, bottom, left, top];
          for (let side = 0; side < face.length; side++) {
            g.fillStyle(jitterColor(color, face[side]!), 1);
            const a = edges[side]!, b = edges[side + 1]!;
            g.fillTriangle(a.x, a.y, b.x, b.y, center.x, center.y);
          }
        } else {
          g.fillStyle(jitterColor(color, terrainRelief(x, y, tile.terrain)), 1);
          g.fillPoints([top, right, bottom, left], true);
        }
      }
    }
    // At a diagonal turn, wet tiles share a vertex only. Paint a small moisture
    // transition here; the darker navigable/blocked tile itself is unchanged.
    for (const { x, y, dx } of findRiverBends(this.width, this.height, read)) {
      const corner = this.isoVert(x, y);
      const vertical = dx === 1;
      for (const side of [-1, 1] as const) {
        for (const [weight, tint, alpha] of [
          [1, 0x777e64, 0.94], [0.86, 0x56776a, 0.96], [0.72, surfaceStyle.river.base, 1],
        ] as const) {
          const points = bendShoulder(vertical, side, weight).map(p => ({ x: corner.x + p.x, y: corner.y + p.y }));
          g.fillStyle(tint, alpha);
          g.fillPoints(points, true);
        }
      }
    }
  }

  /**
   * 地形贴图层：把无缝纹理(terrain_<t>.webp)贴到对应地形 tile 上。
   * 用 TileSprite(平铺纹理)+ 类型 GeometryMask(裁成该地形的菱形群)——避开当年出畸变的 RenderTexture。
   * TileSprite 超尺寸覆盖整图、由遮罩裁形；深度 -9（纯色地形 -10 之上、节点/建筑/散布之下）。
   * 一次性烘焙；随 recenter 平移。缺纹理则跳过（该地形保留纯色）。
   * 测试期先只贴 'plain'（最大片米黄）；验证不畸变后再扩到其余地形。
   */
  private bakeTerrainTexture(accessor: WorldMapAccessor): void {
    for (const l of this.terrainTexLayers) { l.sprite.destroy(); l.mask.destroy(); l.maskGfx.destroy(); }
    this.terrainTexLayers = [];
    const textures = this.scene.textures;
    if (!textures || typeof textures.exists !== 'function') return;
    const TYPES = ['plain', 'hills', 'forest', 'mountain', 'river'] as const; // 全地形真实地貌
    const margin = ISO_TILE_W;
    for (const terr of TYPES) {
      const key = `terrain_${terr}`;
      if (!textures.exists(key)) continue;
      const maskGfx = this.scene.add.graphics({ x: this.originX, y: this.originY }).setVisible(false);
      maskGfx.fillStyle(MASK_FILL_WHITE, 1);
      let any = false;
      for (let y = 0; y < this.height; y++) {
        for (let x = 0; x < this.width; x++) {
          const tile = accessor.getTile(x, y);
          if (!tile || tile.terrain !== terr) continue;
          any = true;
          maskGfx.fillPoints(
            [this.isoVert(x, y), this.isoVert(x + 1, y), this.isoVert(x + 1, y + 1), this.isoVert(x, y + 1)], true);
        }
      }
      if (!any) { maskGfx.destroy(); continue; }
      const sprite = this.scene.add
        .tileSprite(this.originX - margin, this.originY, this.mapPxW + margin * 2, this.mapPxH, key)
        .setOrigin(0, 0);
      const mask = maskGfx.createGeometryMask();
      const viewport = this.viewportMask;
      if (viewport && typeof mask.preRenderWebGL === 'function') {
        // Game objects accept one mask. Nest the viewport stencil around the biome mask.
        const preGL = mask.preRenderWebGL.bind(mask);
        const postGL = mask.postRenderWebGL.bind(mask);
        const preCanvas = mask.preRenderCanvas.bind(mask);
        const postCanvas = mask.postRenderCanvas.bind(mask);
        mask.preRenderWebGL = (renderer, child, camera) => {
          viewport.preRenderWebGL(renderer, child, camera);
          preGL(renderer, child, camera);
        };
        mask.postRenderWebGL = (renderer) => {
          postGL(renderer);
          viewport.postRenderWebGL(renderer);
        };
        mask.preRenderCanvas = (renderer, child, camera) => {
          viewport.preRenderCanvas(renderer, child, camera);
          preCanvas(renderer, child, camera);
        };
        mask.postRenderCanvas = (renderer) => {
          postCanvas(renderer);
          viewport.postRenderCanvas(renderer);
        };
      }
      sprite.setMask(mask);
      sprite.setDepth(-9);
      const style = surfaceStyle[terr];
      sprite.tileScaleX = style.scale;
      sprite.tileScaleY = style.scaleY ?? style.scale;
      sprite.setAlpha(style.opacity);
      this.terrainTexLayers.push({ sprite, maskGfx, mask });
    }
  }

  /** Bake boundary and water detail; independent of simulation RNG and per-frame work. */
  private bakeTerrainDetail(accessor: WorldMapAccessor): void {
    const firstChunk = this.terrainDetailGfx;
    if (!firstChunk) return;
    let g = firstChunk;
    let activeBounds: Rect = { x: 0, y: 0, w: 0, h: 0 };
    const chunkSize = 16;
    const chunks = new Map<number, TerrainDetailChunk>();
    const chunksAcross = Math.ceil(this.width / chunkSize);
    const riverCorners = new Set(findRiverBends(this.width, this.height,
      (x, y) => accessor.getTile(x, y)?.terrain).map(({ x, y }) => y * (this.width + 1) + x));
    const chunkFor = (x: number, y: number): Phaser.GameObjects.Graphics => {
      const cx = Math.floor(x / chunkSize), cy = Math.floor(y / chunkSize);
      const key = cy * chunksAcross + cx;
      const cached = chunks.get(key);
      if (cached) { activeBounds = cached.bounds; return cached.gfx; }
      const gfx = chunks.size === 0 ? firstChunk : this.scene.add.graphics({ x: this.originX, y: this.originY });
      if (gfx !== firstChunk) {
        gfx.setDepth(-8);
        if (this.viewportMask) gfx.setMask(this.viewportMask);
      }
      const x0 = cx * chunkSize, y0 = cy * chunkSize;
      const x1 = Math.min(x0 + chunkSize, this.width), y1 = Math.min(y0 + chunkSize, this.height);
      const left = this.isoVert(x0, y1), right = this.isoVert(x1, y0);
      const top = this.isoVert(x0, y0), bottom = this.isoVert(x1, y1);
      // One half-tile border covers details blending across a chunk boundary.
      const bounds = { x: left.x - ISO_TILE_W / 2, y: top.y - ISO_TILE_H / 2,
        w: right.x - left.x + ISO_TILE_W, h: bottom.y - top.y + ISO_TILE_H };
      const chunk: TerrainDetailChunk = { gfx, bounds, used: 0 };
      this.terrainDetailChunks.push(chunk);
      chunks.set(key, chunk);
      activeBounds = bounds;
      gfx.setPosition(this.originX + bounds.x, this.originY + bounds.y);
      return gfx;
    };
    const band = (first: GroundPoint[], second: GroundPoint[], color: number, opacity: number) => {
      g.fillStyle(color, opacity);
      for (let i = 1; i < first.length; i++) {
        g.fillPoints([first[i - 1], first[i], second[i], second[i - 1]], true);
      }
    };
    const project = (x: number, y: number) => {
      const p = this.isoVert(x, y);
      return { x: p.x - activeBounds.x, y: p.y - activeBounds.y };
    };
    const profile = (x: number, y: number, dir: number, inset: number) =>
      bankProfile(x, y, dir, inset).map(p => project(p.x, p.y));
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const tile = accessor.getTile(x, y);
        if (!tile) continue;
        const waterNeighbors = tile.terrain === 'river'
          ? TERRAIN_NEIGHBORS.map(([dx, dy]) => accessor.getTile(x + dx, y + dy))
          : undefined;
        if (waterNeighbors) {
          g = chunkFor(x, y);
          const mask = waterNeighbors.reduce((bits, next, dir) =>
            next?.terrain === 'river' ? bits | (1 << dir) : bits, 0);
          for (let n = 0; n < 3; n++) {
            if (visualNoise(x, y, 31 + n) < 0.24) continue;
            const [a, b] = waterStreak(x, y, n, mask);
            const p = project(x + a.x, y + a.y);
            const q = project(x + b.x, y + b.y);
            g.lineStyle(n === 0 ? 1.25 : 0.7, 0xb2c7ae, n === 0 ? 0.20 : 0.12);
            g.lineBetween(p.x, p.y, q.x, q.y);
          }
        }
        for (let dir = 0; dir < TERRAIN_NEIGHBORS.length; dir++) {
          const [dx, dy] = TERRAIN_NEIGHBORS[dir]!;
          const neighbor = waterNeighbors ? waterNeighbors[dir] : accessor.getTile(x + dx, y + dy);
          if (!neighbor || neighbor.terrain === tile.terrain) continue;
          if (waterNeighbors) {
            g = chunkFor(x, y);
            const points = bankProfile(x, y, dir, 0);
            const joined = (p: GroundPoint) => riverCorners.has(p.y * (this.width + 1) + p.x);
            // Stop the bank short so it does not paint an X across an actual bend.
            const from = joined(points[0]!) ? 1 : 0;
            const to = joined(points[4]!) ? 4 : 5;
            const bank = (inset: number) => profile(x, y, dir, inset).slice(from, to);
            const edge = bank(0);
            const wet = bank(0.12);
            band(edge, bank(-0.15), 0xbca280, 0.55);
            band(edge, wet, 0x655e42, 0.8);
            band(wet, bank(0.32), 0x88a58e, 0.28);
            g.lineStyle(0.95, 0xb0bba0, 0.44);
            g.strokePoints(wet, false);
          } else if (neighbor.terrain !== 'river' && dir < 2) {
            g = chunkFor(x, y);
            const edge = profile(x, y, dir, 0);
            const forestPlain = (tile.terrain === 'forest' && neighbor.terrain === 'plain') ||
              (tile.terrain === 'plain' && neighbor.terrain === 'forest');
            // Let the cached forest fringe provide the soft part of this transition.
            const blendAlpha = forestPlain ? 0.10 : 0.23;
            const blend = 0.15 + visualNoise(x, y, dir + 121) * 0.14;
            band(edge, profile(x, y, dir, blend), surfaceStyle[neighbor.terrain]?.base ?? terrainColor(neighbor.terrain), blendAlpha);
            band(edge, profile(x, y, dir, -blend), surfaceStyle[tile.terrain]?.base ?? terrainColor(tile.terrain), blendAlpha);
            // Woodland casts a short shadow to the lower right; its upper left
            // rim catches the same light as the mountain facets.
            if (tile.terrain === 'forest' || neighbor.terrain === 'forest') {
              const forestHere = tile.terrain === 'forest';
              const lit = (forestHere ? dir : (dir + 2) % 4) >= 2;
              band(edge, profile(x, y, dir, forestHere ? -0.24 : 0.24), 0x303c2c, forestPlain ? (lit ? 0.04 : 0.09) : (lit ? 0.10 : 0.29));
              g.lineStyle(0.8, 0xb3bb83, forestPlain ? (lit ? 0.12 : 0.05) : (lit ? 0.36 : 0.12));
              g.strokePoints(profile(x, y, dir, forestHere ? 0.06 : -0.06), false);
            }
          }
        }
      }
    }
  }

  private updateTerrainDetailVisibility(vp: Rect, zoom: number): void {
    const alpha = Math.min(1, Math.max(0, (zoom - 0.40) / 0.23));
    const visible: TerrainDetailChunk[] = [];
    const cachedOutside: TerrainDetailChunk[] = [];
    for (const chunk of this.terrainDetailChunks) {
      const { gfx, bounds, image } = chunk;
      const x = this.originX + bounds.x, y = this.originY + bounds.y;
      const inView = alpha > 0 && x < vp.x + vp.w && x + bounds.w > vp.x
        && y < vp.y + vp.h && y + bounds.h > vp.y;
      if (inView) visible.push(chunk);
      else {
        gfx.setVisible(false);
        image?.setVisible(false);
        if (image) cachedOutside.push(chunk);
      }
    }
    const limit = 8;
    const cacheable = visible.length <= limit
      && typeof this.scene.textures?.createCanvas === 'function';
    const retain = Math.max(0, limit - (cacheable ? visible.length : 0));
    cachedOutside.sort((a, b) => b.used - a.used);
    for (const chunk of cachedOutside.slice(retain)) this.disposeTerrainDetailImage(chunk);
    for (const chunk of visible) {
      // Rasterize only needed chunks, then reuse the image instead of submitting
      // all bank polygons each frame. The vector command buffer remains a fallback.
      if (!chunk.image && cacheable && typeof chunk.gfx.generateTexture === 'function') {
        const key = '__terrain_detail_' + nextTerrainDetailKey++;
        chunk.gfx.setAlpha(1);
        chunk.gfx.generateTexture(key, chunk.bounds.w, chunk.bounds.h);
        if (this.scene.textures.exists(key)) {
          const image = this.scene.add.image(this.originX + chunk.bounds.x, this.originY + chunk.bounds.y, key);
          image.setOrigin(0, 0);
          image.setDepth(-8);
          if (this.viewportMask) image.setMask(this.viewportMask);
          chunk.image = image;
          chunk.key = key;
        }
      }
      chunk.used = ++this.terrainDetailAccess;
      chunk.gfx.setVisible(!chunk.image);
      if (chunk.image) {
        chunk.image.setVisible(true);
        chunk.image.setAlpha(alpha);
      } else chunk.gfx.setAlpha(alpha);
    }
  }

  private disposeTerrainDetailImage(chunk: TerrainDetailChunk): void {
    chunk.image?.destroy();
    if (chunk.key) this.scene.textures.remove(chunk.key);
    delete chunk.image;
    delete chunk.key;
  }

  /**
   * W4 散布层：按 scatterConfig 在地形上撒树/石/草（确定性 PRNG，per-tile 不变）。
   * 绝对坐标精灵，一次性烘焙；resize 由 recenter() 平移（同建筑精灵），故不在热路径。
   * 缺素材的 pool 项自动跳过（texture 不存在）。深度 = 地图局部基底 y，与建筑精灵正确穿插。
   */
  private syncScatter(occupied: Set<string>): void {
    // 每次只比较实际占格与少量贴图；单纯完工/换季不销毁全图精灵。
    const manager = this.scene.textures;
    if (!manager || typeof manager.exists !== 'function') return;
    const textures = ALL_SCATTER_IDS.map(id => {
      const key = SCATTER_KEY_PREFIX + id;
      if (!manager.exists(key)) return null;
      return typeof manager.get === 'function' ? manager.get(key) : key;
    });
    if (occupied.size === this.scatterOccupied.size &&
        textures.length === this.scatterTextures.length &&
        textures.every((t, i) => t === this.scatterTextures[i]) &&
        [...occupied].every(key => this.scatterOccupied.has(key))) return;
    this.bakeScatter(this.accessor, occupied);
    this.scatterOccupied = occupied;
    this.scatterTextures = textures;
  }

  private bakeScatter(accessor: WorldMapAccessor, occupied: Set<string>): void {
    for (const im of this.scatterImages) im.destroy();
    this.scatterImages = [];
    const textures = this.scene.textures;
    if (!textures || typeof textures.exists !== 'function') return;
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (occupied.has(`${x},${y}`)) continue; // 跳过建筑占用格，避免树/石叠在建筑上
        const tile = accessor.getTile(x, y);
        if (!tile) continue;
        const rng = createRng((Math.imul(x, 92837111) ^ Math.imul(y, 689287499)) >>> 0);
        const c = this.isoCenter(x, y);
        if (tile.terrain === 'river') {
          const shores = TERRAIN_NEIGHBORS
            .map(([dx, dy], dir) => ({ dir, neighbor: accessor.getTile(x + dx, y + dy) }))
            .filter(({ neighbor }) => neighbor && neighbor.terrain !== 'river');
          if (shores.length && rng.next() <= RIVER_EDGE.prob) {
            const index = Math.floor(visualNoise(x, y, 201) * shores.length);
            const shore = shores[index];
            const contact = shore && bankProfile(x, y, shore.dir, 0.11)[2];
            if (contact) {
              const p = this.isoVert(contact.x, contact.y);
              this.emitScatter(RIVER_EDGE, rng, p.x, p.y, textures, 0.18);
            }
          }
          continue;
        }
        const cfg = SCATTER_BY_TERRAIN[tile.terrain];
        if (!cfg || cfg.slots.length === 0) continue;
        for (const slot of cfg.slots) {
          if (rng.next() > slot.prob) continue;
          this.emitScatter(slot, rng, c.x, c.y, textures);
        }
      }
    }
  }

  /** Only sprites intersecting the viewport edge need a stencil pass. */
  private updateScatterVisibility(view: Rect): void {
    this.updateStreetVisibility(view);
    const right = view.x + view.w, bottom = view.y + view.h;
    for (const image of this.scatterImages) {
      const left = image.x - image.displayWidth / 2, top = image.y - image.displayHeight;
      const end = left + image.displayWidth;
      const cell = this.scatterCell.get(image);
      const visible = end >= view.x && left <= right && image.y >= view.y && top <= bottom
        && (!cell || !this.accessor.getRoad(cell.x,cell.y));
      image.setVisible(visible);
      if (!visible) continue;
      const inside = left >= view.x && end <= right && top >= view.y && image.y <= bottom;
      if (inside && image.mask) image.clearMask();
      else if (!inside && this.viewportMask && !image.mask) image.setMask(this.viewportMask);
    }
  }

  /** Preserve stencil clipping only for images intersecting a viewport edge.
   * Keep rotated buildings conservatively masked. The camera has no rotation. */
  private updateStreetVisibility(view: Rect): void {
    if (view.w <= 0 || view.h <= 0) return;
    const right = view.x + view.w, bottom = view.y + view.h;
    for (const group of [this.buildingImages, this.wallDepthImages, this.roadImages]) {
      for (const im of group) {
        const width = im.displayWidth, height = im.displayHeight;
        if (!(width > 0 && height > 0)) continue;
        const left = im.x - im.originX * width, top = im.y - im.originY * height;
        const visible = !!im.rotation || (left <= right && top <= bottom && left + width >= view.x && top + height >= view.y);
        if (im.visible !== visible) im.setVisible(visible);
        if (!visible) continue;
        const inside = !im.rotation && left > view.x && top > view.y && left + width < right && top + height < bottom;
        if (inside && im.mask) im.clearMask();
        else if (!inside && this.viewportMask && !im.mask) im.setMask(this.viewportMask);
      }
    }
  }

  /** 按一个 slot 放一个散布精灵：从有素材的 pool 项中 prng 选，jitter+缩放抖动+50%翻转。 */
  private emitScatter(
    slot: ScatterSlot, rng: RngHandle, cx: number, cy: number, textures: Phaser.Textures.TextureManager, jitter = 1,
  ): void {
    const avail = slot.pool.filter((id) => textures.exists(SCATTER_KEY_PREFIX + id));
    if (avail.length === 0) return;
    const pick = avail[Math.floor(rng.next() * avail.length)] ?? avail[0];
    const key = SCATTER_KEY_PREFIX + pick;
    const scaleTiles = slot.minScale + rng.next() * (slot.maxScale - slot.minScale);
    const jx = (rng.next() - 0.5) * MapRenderer.ISO_HW * 0.7 * jitter;
    const jy = (rng.next() - 0.5) * MapRenderer.ISO_HH * 0.7 * jitter;
    const wx = this.originX + cx + jx;
    const wy = this.originY + cy + jy;
    const im = this.scene.add.image(wx, wy, key).setOrigin(0.5, 1);
    const nativeH = (im.height as number) || ISO_TILE_H;
    let s = (scaleTiles * ISO_TILE_H) / nativeH;
    if (!Number.isFinite(s) || s <= 0) s = 0.1;
    im.setScale(s);
    // rock_boulder.webp 的接地阴影止于 880/1024；补回透明下缘，不改格子或排序深度。
    if (pick === 'rock_boulder') im.y += nativeH * s * (144 / 1024);
    // The two shoreline WebPs have different transparent margins below the painted contact.
    if (slot === RIVER_EDGE && pick === 'reed_clump') im.y += nativeH * s * (114 / 1024);
    if (slot === RIVER_EDGE && pick === 'grass_tuft') im.y += nativeH * s * (179 / 1024);
    // Shift only the painted contact; sorting and tile occupancy keep the original jittered anchor.
    const plantPad = pick === undefined ? undefined : LAND_PLANT_BOTTOM_PAD[pick];
    if (plantPad) im.y += nativeH * s * (plantPad / 1024);
    if (rng.next() < 0.5) im.setFlipX(true);
    im.setDepth(cy + jy);
    if (this.viewportMask) im.setMask(this.viewportMask);
    if (this.scatterTint !== undefined) im.setTint(this.scatterTint);
    this.scatterImages.push(im);
    if (slot !== RIVER_EDGE) {
      const tile = isoToGridF(cx - this.isoOffsetX, cy);
      this.scatterCell.set(im, { x: Math.floor(tile.gx), y: Math.floor(tile.gy) });
    }
  }

  private bakeResourceNodes(accessor: WorldMapAccessor): void {
    const g = this.nodesGfx;
    if (!g) return;
    g.clear();
    const map = accessor.toRaw();
    for (const n of map.resourceNodes) {
      // 防御：mapGen 之外的 source（存档损坏 / 未来 bug）可能塞越界节点。
      // 越界就跳过 + warn，宁可丢失节点也不画到 graphics 区域外覆盖 UI。
      if (!accessor.inBounds(n.position.x, n.position.y)) {
        console.warn('[MapRenderer] skipping out-of-bounds resource node:', n);
        continue;
      }
      const color = resourceNodeColor(n.kind);
      const r = ISO_TILE_H * 0.32;
      const c = this.isoCenter(n.position.x, n.position.y);
      const cy = c.y - ISO_TILE_H * 0.10; // 描边也不跨到相邻格。
      g.fillStyle(COLORS.INK, 0.45);
      g.fillPoints(resourceNodePoints(n.kind, c.x, cy, r + 1.2), true);
      g.fillStyle(color, 0.8);
      g.fillPoints(resourceNodePoints(n.kind, c.x, cy, r), true);
      g.fillStyle(COLORS.PAPER, 0.5);
      g.fillCircle(c.x - r * 0.10, cy - r * 0.18, r * 0.15);
    }
  }

  /** 重画 buildings layer。每次 BUILDING_PLACED / BUILDING_COMPLETED 触发。 */
  rerenderBuildings(buildings: readonly BuildingInstance[]): void {
    this.groundBuildings = buildings;
    this.traffic?.sync(buildings);
    this.copperForges?.clear();
    const g = this.buildingsGfx;
    if (!g) return;
    g.clear();
    // 池子先全部隐藏，下面按需逐个亮起
    this.phaseSigils.length = 0;
    for (const t of this.sigilTexts) t.setVisible(false);
    for (const im of this.buildingImages) im.setVisible(false);
    const housesByRow = new Map<number, HouseXY[]>();
    for (const b of buildings) {
      if (b.defId !== 'bld_house' || b.status === 'blueprint') continue;
      const row = housesByRow.get(b.position.y);
      if (row) row.push(b.position);
      else housesByRow.set(b.position.y, [b.position]);
    }
    let wallDepthIdx = 0;
    let sigilIdx = 0; // 沙印 text 池索引：每栋建筑占一槽
    let imgIdx = 0;   // 建筑精灵池索引：仅"有原画"的建筑占槽（与 sigil 池解耦，避免有图/无图交错时错位）

    const textures = this.scene.textures;
    let skippedUnknown1 = 0; const unknownDefIds1 = new Set<string>(); // c930-08 案②：skip 可观测
    for (const [buildingIndex, b] of buildings.entries()) {
      const def = getBuildingDef(b.defId);
      if (!def) { skippedUnknown1++; unknownDefIds1.add(b.defId); continue; }
      const wT = def.size.width;
      const hT = def.size.height;
      // 等距：footprint 块的四个角（格点投影）→ 菱形；水平中心 cx、最低点 frontY、等距宽 isoW
      const topV = this.isoVert(b.position.x, b.position.y);
      const rightV = this.isoVert(b.position.x + wT, b.position.y);
      const botV = this.isoVert(b.position.x + wT, b.position.y + hT);
      const leftV = this.isoVert(b.position.x, b.position.y + hT);
      const cx = (topV.x + botV.x) / 2;
      const frontY = botV.y;
      const isoW = rightV.x - leftV.x;
      const diamond = [topV, rightV, botV, leftV];
      // 深度：按屏幕 y（块最低点）排序，越靠下越前，遮挡正确
      const depth = frontY;

      const isWorking = b.status === 'working';
      const isBlueprint = b.status === 'blueprint';
      const hasSprite = !!textures && typeof textures.exists === 'function' && textures.exists(def.assetKey);
      const anchor = hasSprite ? getBuildingAnchor(def.assetKey) : undefined;
      const paintedGround = anchor?.paintedGround === true;

      // 仅"缺图占位"建筑才画菱形（填色 + 金边 footprint）。
      // 有原画的建筑不再画 footprint 金边：① 符合"地图无格线/像纪元"设计铁律；
      // ② AI 原画地基与引擎精确 2:1 网格无法像素级重合，画出参照线只会把这点误差暴露成"没对齐"。
      if (!hasSprite || isBlueprint) {
        const fill = isBlueprint ? COLORS.INK : isWorking ? COLORS.WOOD : COLORS.WOOD_LIGHT;
        g.fillStyle(fill, isBlueprint ? 0.12 : isWorking ? 1 : 0.6);
        g.fillPoints(diamond, true);
        g.lineStyle(2, isBlueprint ? COLORS.INK : COLORS.GOLD_DIM, isBlueprint ? 0.55 : 1);
        g.strokePoints(diamond, true);
        if (def.tier >= 3) {
          g.lineStyle(1, COLORS.GOLD, 0.9);
          g.strokePoints(diamond, true);
        }
      }

      // sprite：bottom-center 锚在 footprint 前下角，宽度≈等距块宽（方形原画，等比）
      if (!isBlueprint) {
        // The wall master has a narrow directional contact shadow. A broad
        // screen-space ellipse underneath cuts across the neighbouring tiles.
        // These finished illustrations already show ground contact; an oval
        // beneath their apron spills across the narrow road and river margins.
        const finishedPaintedContact = isWorking && paintedGround &&
          (FIELD_IDS.has(b.defId) || FINISHED_PAINTED_CONTACT_IDS.has(b.defId));
        if (!finishedPaintedContact && !(b.defId === 'bld_city_wall' && paintedGround)) {
          const contactY = frontY - (botV.y - topV.y) * 0.10;
          g.fillStyle(0x34271d, 0.13);
          g.fillEllipse(cx + isoW * 0.035, contactY, isoW * 0.80, (botV.y - topV.y) * 0.26, 16);
          g.fillStyle(0x30261d, 0.13);
          g.fillEllipse(cx, contactY, isoW * 0.62, (botV.y - topV.y) * 0.17, 16);
        }
        if (!FIELD_IDS.has(b.defId) && !paintedGround) {
          // Thin solid plinth follows the two visible footprint faces. The
          // artwork remains anchored to the original ground contact vertex.
          const rise = isWorking ? (def.tier >= 2 ? 3 : 2) : 1;
          // The post-road artwork sits on packed earth, not a raised stone apron.
          const stone = def.tier >= 2 && b.defId !== 'bld_post_road';
          const alpha = isWorking ? 0.94 : 0.45;
          const down = (p: GroundPoint, amount: number) => ({ x: p.x, y: p.y + amount });
          g.fillStyle(stone ? 0x9c927b : 0xa38b62, alpha);
          g.fillPoints(diamond, true);
          g.fillStyle(stone ? 0x797363 : 0x806b4a, alpha);
          g.fillPoints([leftV, botV, down(botV, rise), down(leftV, rise)], true);
          g.fillStyle(stone ? 0x605e54 : 0x695839, alpha);
          g.fillPoints([botV, rightV, down(rightV, rise), down(botV, rise)], true);
          // A short entry step, rather than an outline around every map tile.
          if (isWorking) {
            const entry = { x: (leftV.x + botV.x) / 2, y: (leftV.y + botV.y) / 2 };
            g.fillStyle(stone ? 0xb0a58a : 0xb39b70, 0.95);
            g.fillPoints([
              { x: entry.x - 4, y: entry.y - 2 }, { x: entry.x + 4, y: entry.y + 2 },
              { x: entry.x + 1, y: entry.y + 5 }, { x: entry.x - 7, y: entry.y + 1 },
            ], true);
          }
        }
      }
      if (!isBlueprint && FIELD_IDS.has(b.defId) && !paintedGround) {
        const inset = 0.08;
        const corners = [[inset, inset], [wT - inset, inset], [wT - inset, hT - inset], [inset, hT - inset]];
        const border = corners.map(([x, y]) => this.isoVert(b.position.x + x!, b.position.y + y!));
        g.fillStyle(FIELD_COLORS[this.currentSeason], 0.62);
        g.fillPoints(border, true);
        g.lineStyle(2.4, 0x8c7652, 0.85);
        g.strokePoints(border, true);
        for (const row of fieldRows(wT, hT, b.defId)) {
          const [a, z] = row.map(p => this.isoVert(b.position.x + p.x, b.position.y + p.y));
          g.lineStyle(b.defId === 'bld_mulberry_grove' ? 3 : 1.4, 0x514c33, 0.62);
          g.lineBetween(a!.x, a!.y, z!.x, z!.y);
          g.lineStyle(0.8, FIELD_COLORS[this.currentSeason], 0.95);
          g.lineBetween(a!.x, a!.y - 1, z!.x, z!.y - 1);
        }
      }
      let im = this.buildingImages[imgIdx];
      if (anchor) {
        if (!im) {
          im = this.scene.add.image(0, 0, def.assetKey).setOrigin(0.5, 1);
          if (this.viewportMask) im.setMask(this.viewportMask);
          this.buildingImages.push(im);
          this.buildingImageLastKey.push(def.assetKey);
        } else if (this.buildingImageLastKey[imgIdx] !== def.assetKey) {
          im.setTexture(def.assetKey);
          this.buildingImageLastKey[imgIdx] = def.assetKey;
        }
        // 数据驱动锚点(buildingAnchors)：把"原画里地基的前下顶点"锚到 footprint 前下顶点，
        // 并让"原画里地基宽 = footprintWidthFrac×原画宽"缩放到地块等距宽 isoW，使菱形地基正好叠在地块上。
        // Legacy assets measure X at the width midpoint. Visually calibrated
        // rectangular assets can instead use the true front tip as the origin.
        const a = anchor;
        im.setOrigin(a.anchorXFrac, a.anchorYFrac);
        const inset = a.footprintInsetFrac ?? 0;
        const artWidth = isoW * (1 - inset);
        const artX = a.anchorAtFrontTip ? cx + (botV.x - cx) * (1 - inset) : cx;
        im.setPosition(this.originX + artX, this.originY + botV.y - (botV.y - topV.y) * inset / 2);
        const nativeW = (im.width as number) || isoW;
        // 缩放：原画地基宽 → isoW。footprintWidthFrac/nativeW 异常时回退整宽；再 clamp 防细高建筑 scale 爆炸。
        const denom = a.footprintWidthFrac * nativeW;
        let scale = denom > 0 ? artWidth / denom : (nativeW > 0 ? artWidth / nativeW : 1);
        if (!Number.isFinite(scale)) scale = nativeW > 0 ? artWidth / nativeW : 1;
        scale = Math.min(scale, MAP_BUILDING_MAX_SCALE);
        if (a.verticalCalibration === undefined) im.setScale(scale);
        else im.setScale(scale, scale * a.verticalCalibration);
        // A pooled sprite must drop the previous asset's art-only angle.
        if (a.rotationDegrees !== undefined || im.rotation) {
          im.setRotation((a.rotationDegrees ?? 0) * Math.PI / 180);
        }
        im.setAlpha(isBlueprint ? 0.3 : isWorking ? 1 : 0.55);
        if (isBlueprint) im.setTint?.(COLORS.INK);
        else im.clearTint?.();
        im.setDepth(depth);
        im.setVisible(true);
        if (im.isCropped) im.setCrop();
        if (b.defId === 'bld_smithy') this.copperForges?.add(buildingIndex, im);
        // Keep an isolated wall pixel-identical and use the local split only
        // beside the supported house footprints. The cut is in the R7 master,
        // independent of camera offset/zoom and building map position.
        if (b.defId === 'bld_city_wall' && wT === 5 && hT === 1 && paintedGround
            && !isBlueprint && im.width === 1024 && im.height === 768
            && typeof im.setCrop === 'function') {
          const y = b.position.y;
          const crops = wallDepthCrop(b.position.x, y, [
            ...(housesByRow.get(y + 1) ?? []), ...(housesByRow.get(y - 2) ?? []),
          ]);
          if (crops) {
            const half = im.width / 2;
            let back = this.wallDepthImages[wallDepthIdx++];
            if (!back) {
              back = this.scene.add.image(0, 0, def.assetKey);
              if (this.viewportMask) back.setMask(this.viewportMask);
              this.wallDepthImages.push(back);
            }
            const normal = b.position.x + y + wT + hT;
            im.setCrop(0, 0, half, im.height)
              .setDepth(depth + (crops.frontLeft - normal) * MapRenderer.ISO_HH);
            back.setOrigin(a.anchorXFrac, a.anchorYFrac).setPosition(im.x, im.y)
              .setScale(scale).setAlpha(im.alpha).setCrop(half, 0, half, im.height)
              .setDepth(depth + (crops.rearRight - normal) * MapRenderer.ISO_HH).setVisible(true);
          }
        }
        if (FIELD_IDS.has(b.defId) && isWorking) {
          // Whole-sprite multiplication also colors the farmhouse and stone banks.
          im.setTint(paintedGround ? [0xf0edd4, 0xe5ead0, 0xf9e6c8, 0xcbd2d5][this.currentSeason] : FARM_SEASON_TINTS[this.currentSeason]);
        }
        imgIdx++;
      }

      // 沙印 fallback（缺图时）：footprint 中心
      const center = this.isoCenter(b.position.x + (wT - 1) / 2, b.position.y + (hT - 1) / 2);
      const sigil = getBuildingSigil(b.defId, def.name);
      const phase = hasSprite
        ? isBlueprint ? '蓝图' : b.status === 'constructing' ? '施工中' : null
        : null;
      const fallbackFontPx = Math.max(12, Math.floor(Math.min(isoW, ISO_TILE_H * (wT + hT)) * 0.4));
      const fontPx = phase ? 14 : fallbackFontPx;
      const wantColor = phase ? COLORS_HEX.PAPER : isWorking ? COLORS_HEX.GOLD : COLORS_HEX.PAPER_DIM;
      let t = this.sigilTexts[sigilIdx];
      if (!t) {
        t = this.scene.add.text(0, 0, '', {
          fontFamily: '"Noto Serif SC", "Source Han Serif SC", serif',
          fontSize: `${fontPx}px`,
          color: wantColor,
          fontStyle: 'bold',
        }).setOrigin(0.5, 0.5);
        if (this.viewportMask) t.setMask(this.viewportMask);
        this.sigilTexts.push(t);
        this.sigilLastFontPx.push(fontPx);
        this.sigilLastColor.push(wantColor);
      } else {
        if (this.sigilLastFontPx[sigilIdx] !== fontPx) {
          t.setFontSize(fontPx);
          this.sigilLastFontPx[sigilIdx] = fontPx;
        }
        if (this.sigilLastColor[sigilIdx] !== wantColor) {
          t.setColor(wantColor);
          this.sigilLastColor[sigilIdx] = wantColor;
        }
      }
      const bg = phase ? COLORS_HEX.INK : '';
      if ((t.style?.backgroundColor ?? '') !== bg) t.setBackgroundColor?.(bg);
      const textScale = phase ? 1 / readZoom(this.scene.cameras.main) : 1;
      if (t.scale !== textScale) t.setScale?.(textScale);
      t.setPosition(this.originX + center.x, this.originY + (phase ? frontY - 8 : center.y));
      t.setText(phase ? ` ${phase} ` : isBlueprint ? `图·${sigil}` : sigil);
      t.setAlpha(phase || isWorking ? 1 : isBlueprint ? 0.5 : 0.7);
      t.setDepth(phase ? 19002 : depth);
      t.setVisible(!hasSprite || phase !== null);
      if (phase) this.phaseSigils.push(t);
      sigilIdx++;
    }
    if (skippedUnknown1 > 0) console.error(`[MapRenderer] ${skippedUnknown1} building(s) skipped, unknown defId: [${[...unknownDefIds1].join(", ")}]`); // c930-08 案②
    const walls = buildings.filter(b => b.defId === 'bld_city_wall' && b.status !== 'blueprint');
    const wallFootprints = walls.map(b => ({ ...b.position, ...getBuildingDef(b.defId)!.size }));
    for (const [i, j] of wallNeighborPairs(wallFootprints)) {
      const contact = wallContact(wallFootprints[i]!, wallFootprints[j]!);
      if (!contact) continue;
      const [p, q] = contact.map(v => this.isoVert(v.x, v.y));
      g.lineStyle(7, 0x554c3d, 0.9);
      g.lineBetween(p!.x, p!.y - 3, q!.x, q!.y - 3);
      g.lineStyle(2, 0xb3a183, 0.95);
      g.lineBetween(p!.x, p!.y - 7, q!.x, q!.y - 7);
    }
    // 池只增不减会泄漏（DeepSeek 二审 memory）：截断多余槽位
    while (this.sigilTexts.length > sigilIdx) {
      this.sigilTexts.pop()?.destroy();
      this.sigilLastFontPx.pop();
      this.sigilLastColor.pop();
    }
    while (this.buildingImages.length > imgIdx) {
      this.buildingImages.pop()?.destroy();
      this.buildingImageLastKey.pop();
    }

    while (this.wallDepthImages.length > wallDepthIdx) this.wallDepthImages.pop()?.destroy();

    // A-4：建筑微动画 — 重建粒子发射器
    this.syncBuildingEmitters(buildings);

    // W4：占用或贴图确实变化才重建；散布位置仍按地块固定。
    const occupied = new Set<string>();
    for (const b of buildings) {
      const bd = getBuildingDef(b.defId);
      const bw = bd?.size.width ?? 1;
      const bh = bd?.size.height ?? 1;
      for (let dx = 0; dx < bw; dx++) {
        for (let dy = 0; dy < bh; dy++) occupied.add(`${b.position.x + dx},${b.position.y + dy}`);
      }
    }
    this.syncScatter(occupied);
    this.updateScatterVisibility(this.trafficView);
  }

  /** Slice E hooks: convert screen → grid coords. Useful for click-to-place.
   *  ⚠ 名为 screen 实为 world→grid：调用方传的是 pointer.worldX/worldY，本方法不除 zoom、不减 scroll
   *  （换算在 viewportMath.worldToGridCell，越界返 null 的语义与 viewportCenterTile 的夹边语义保持两份）。 */
  screenToGrid(screenX: number, screenY: number): { x: number; y: number } | null {
    return worldToGridCell(screenX, screenY, this.originX, this.originY, this.isoOffsetX, this.width, this.height);
  }

  /**
   * 当前视口中心对准的格子（resize 时用：origin/zoom 都会变，用格子坐标做"锚"最稳）。
   * 与 screenToGrid 不同——这里把超界点**夹回边界**而非返回 null，保证总能拿到一个对准目标。
   */
  viewportCenterTile(): { x: number; y: number } {
    const cam = this.scene.cameras.main;
    const z = readZoom(cam);
    const vp = this.computeViewportRect(cam.width, cam.height);
    // 视口中心屏幕点 → 世界点（world = scroll + screen/zoom）
    const cur = readScroll(cam);
    const worldX = cur.x + (vp.x + vp.w / 2) / z;
    const worldY = cur.y + (vp.y + vp.h / 2) / z;
    const lx = worldX - this.originX - this.isoOffsetX;
    const ly = worldY - this.originY;
    const a = lx / MapRenderer.ISO_HW;
    const bb = ly / MapRenderer.ISO_HH;
    const x = Math.max(0, Math.min(this.width - 1, Math.round((a + bb) / 2)));
    const y = Math.max(0, Math.min(this.height - 1, Math.round((bb - a) / 2)));
    return { x, y };
  }

  /** grid 坐标 → 屏幕像素（该 tile 菱形中心）。 */
  gridToScreen(gridX: number, gridY: number): { x: number; y: number } {
    const c = this.isoCenter(gridX, gridY);
    return { x: this.originX + c.x, y: this.originY + c.y };
  }

  /** 格子中心 → 最终屏幕像素（含相机 scroll/zoom；相机 origin 已设 (0,0)）。
   *  用于把 popover 锚到建筑地基屏幕位置，而非鼠标点（点高屋顶会离地基很远）。 */
  gridToScreenPixel(gridX: number, gridY: number): { x: number; y: number } {
    const w = this.gridToScreen(gridX, gridY);
    const cam = this.scene.cameras.main;
    const z = readZoom(cam);
    const cur = readScroll(cam);
    const sx = cur.x;
    const sy = cur.y;
    return { x: (w.x - sx) * z, y: (w.y - sy) * z };
  }

  /**
   * 屏幕坐标 → 世界格坐标（连续值，未取整）——gridToScreenPixel 的精确逆（l1007-37 提取）。
   *
   * 口径与 T8 逆对桩（MapRenderer.t8-inverse.l100705.test.ts）逐位同源：
   * screen/zoom + scroll → 减 origin/isoOffsetX（isoCenter 的平移项逆扣）→
   * isoToGridF → 减 0.5（gridCenterToIso 是顶点投影 (gx+0.5, gy+0.5)，逆还原格中心）。
   * 点击命中取整用 isoToGrid(worldFromScreen(x, y))。
   */
  worldFromScreen(screenX: number, screenY: number): { gx: number; gy: number } {
    const cam = this.scene.cameras.main;
    const z = readZoom(cam);
    const cur = readScroll(cam);
    const wx = screenX / z + cur.x;
    const wy = screenY / z + cur.y;
    const gf = isoToGridF(wx - this.originX - this.isoOffsetX, wy - this.originY);
    return { gx: gf.gx - 0.5, gy: gf.gy - 0.5 };
  }

  /** 单 tile 像素尺寸（DOM overlay 用同样的 TILE_SIZE）。 */
  getTileSize(): number {
    return TILE_SIZE;
  }

  /** 地图的左上角屏幕坐标（DOM overlay panel 对齐用）。 */
  getOrigin(): { x: number; y: number } {
    return { x: this.originX, y: this.originY };
  }

  /** 地图尺寸（grid）。 */
  getDimensions(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /**
   * Slice I：建筑落地（BUILDING_PLACED）的 fade+scale 入场动画。
   * 一个临时金色矩形从 1.5x scale + 高 alpha 缓动到 1x scale + alpha 0，350ms 内消失。
   * 不画金边只画半透明 fill —— 与 pulseBuildingCompleted 的金边脉冲视觉上能区分（落地=温和，建成=金边亮一下）。
   */
  pulseBuildingPlacement(b: BuildingInstance): void {
    if (this.destroyed) return;
    const def = getBuildingDef(b.defId);
    if (!def) return;
    const d = this.footprintDiamond(b.position.x, b.position.y, def.size.width, def.size.height);
    const g = this.scene.add.graphics({ x: this.originX + d.cx, y: this.originY + d.cy });
    g.fillStyle(COLORS.GOLD, 0.55);
    g.fillPoints(d.rel, true);
    g.lineStyle(2, COLORS.GOLD, 0.9);
    g.strokePoints(d.rel, true);
    g.setScale(1.5);
    g.setAlpha(0.85);
    // v0.9：脉冲也走视口 mask，避免脉冲在 HUD/面板上闪
    if (this.viewportMask) g.setMask(this.viewportMask);

    const tween = this.scene.tweens.add({
      targets: g,
      scale: 1,
      alpha: 0,
      duration: 350,
      ease: 'Cubic.easeOut',
      onComplete: () => {
        if (this.destroyed) return;
        const idx = this.activePulses.findIndex(p => p.g === g);
        if (idx >= 0) this.activePulses.splice(idx, 1);
        g.destroy();
      },
    });
    this.activePulses.push({ g, tween });
  }

  /**
   * Slice H：建造完成时的金边脉冲——亮一下，800ms 内淡出并销毁。
   * 调用方在 BUILDING_COMPLETED 事件回调里调一次即可（GameScene 已接线）。
   * 多个 pulse 可以并存（玩家高速建多个建筑）。
   */
  pulseBuildingCompleted(b: BuildingInstance): void {
    if (this.destroyed) return;
    const def = getBuildingDef(b.defId);
    if (!def) return;
    const d = this.footprintDiamond(b.position.x, b.position.y, def.size.width, def.size.height);
    const g = this.scene.add.graphics({ x: this.originX + d.cx, y: this.originY + d.cy });
    // 金边菱形脉冲
    g.lineStyle(3, COLORS.GOLD, 1);
    g.strokePoints(d.rel, true);
    // v0.9：完成脉冲也走视口 mask
    if (this.viewportMask) g.setMask(this.viewportMask);

    // 淡出 + 自销。DeepSeek 二审 critical：destroyed-guard 防止 destroy 后 onComplete 仍触发；
    // 同时把 tween 入活跃池，destroy() 能 stop() 它（多保险）
    const tween = this.scene.tweens.add({
      targets: g,
      alpha: 0,
      duration: MapRenderer.PULSE_MS,
      onComplete: () => {
        if (this.destroyed) return;
        const idx = this.activePulses.findIndex(p => p.g === g);
        if (idx >= 0) this.activePulses.splice(idx, 1);
        g.destroy();
      },
    });
    this.activePulses.push({ g, tween });
  }

  /**
   * Phase4 Juice：在某格中心上方冒一行飘字，1.1s 内上浮 ~34px 并淡出后自销。
   * 用于建成/晋阶/资源大变动等"有反馈"的瞬间。缺坐标/越界/destroyed 时静默 no-op。
   * 多条可并存；走视口 mask，避免在 HUD/面板上飘。
   */
  private static readonly MAX_FLOATS = 6;
  floatTextAtTile(gridX: number, gridY: number, text: string, colorHex: number): void {
    if (this.destroyed || !text) return;
    if (!Number.isFinite(gridX) || !Number.isFinite(gridY)) return;
    // DeepSeek 复审：并发上限，防一 tick 内多座同时完工堆积过多 tween 卡帧——超限丢最早的。
    while (this.floatLabels.length >= MapRenderer.MAX_FLOATS) {
      const oldest = this.floatLabels.shift();
      if (oldest) { oldest.tween.stop(); oldest.t.destroy(); }
    }
    const c = this.isoCenter(gridX, gridY);
    const cx = this.originX + c.x;
    const cy = this.originY + c.y - ISO_TILE_H * 0.5;
    const t = this.scene.add.text(cx, cy, text, {
      fontFamily: 'serif',
      fontSize: '15px',
      color: `#${colorHex.toString(16).padStart(6, '0')}`,
      stroke: '#1a1208',
      strokeThickness: 3,
    });
    t.setOrigin(0.5, 1);
    t.setDepth(60); // 在建筑/脉冲之上
    if (this.viewportMask) t.setMask(this.viewportMask);
    const tween = this.scene.tweens.add({
      targets: t,
      y: cy - 34,
      alpha: 0,
      duration: MapRenderer.FLOAT_MS,
      ease: 'Quad.easeOut',
      onComplete: () => {
        if (this.destroyed) return;
        const idx = this.floatLabels.findIndex(f => f.t === t);
        if (idx >= 0) this.floatLabels.splice(idx, 1);
        t.destroy();
      },
    });
    this.floatLabels.push({ t, tween });
  }

  /**
   * Slice G hardening：窗口缩放后重新计算 origin，让地图保持在新视口中央。
   * 4 个 graphics layer 都跟着移动；hover 在调用方下一次 pointermove 自然刷新。
   */
  recenter(): void {
    // DeepSeek 复审：destroy 后若仍有 resize/折叠事件触达，提前返回（虽然各层已 ?. + 数组清空，显式守卫更稳）
    if (this.destroyed) return;
    // v0.9：先刷 mask（视口可能因折叠变化），再算 origin
    this.refreshViewportMask();
    const cam = this.scene.cameras.main;
    const o = this.computeOrigin(cam.width, cam.height);
    const newOriginX = o.x;
    const newOriginY = o.y;
    if (newOriginX === this.originX && newOriginY === this.originY) return;
    const dx = newOriginX - this.originX;
    const dy = newOriginY - this.originY;
    this.originX = newOriginX;
    this.originY = newOriginY;
    this.terrainGfx?.setPosition(this.originX, this.originY);
    this.groundSurface?.image.setPosition(this.originX - MapRenderer.ISO_HW, this.originY);
    this.terrainDetailGfx?.setPosition(this.originX, this.originY);
    for (const { gfx, bounds, image } of this.terrainDetailChunks) {
      gfx.setPosition(this.originX + bounds.x, this.originY + bounds.y);
      image?.setPosition(this.originX + bounds.x, this.originY + bounds.y);
    }
    this.nodesGfx?.setPosition(this.originX, this.originY);
    this.buildingsGfx?.setPosition(this.originX, this.originY);
    this.hoverGfx?.setPosition(this.originX, this.originY);
    this.roadGfx?.setPosition(this.originX, this.originY);
    for (const image of this.roadImages) image.setPosition(image.x + dx, image.y + dy);
    this.roadPreviewGfx?.setPosition(this.originX, this.originY);
    this.coverageGfx?.setPosition(this.originX, this.originY);
    this.terrainHintGfx?.setPosition(this.originX, this.originY);
    this.terrainHintKey = "";
    for (const t of [...this.feedbackTexts, ...this.shortageTexts]) t.setPosition(t.x + dx, t.y + dy);
    // sigil text 不在 buildingsGfx 容器内，要单独平移；隐藏的 text 也要跟着，否则下次复用错位
    for (const t of this.sigilTexts) t.setPosition(t.x + dx, t.y + dy);
    // sprite 同理：不在 buildingsGfx 容器内，单独平移
    for (const im of this.buildingImages) im.setPosition(im.x + dx, im.y + dy);
    for (const im of this.wallDepthImages) im.setPosition(im.x + dx, im.y + dy);
    // W4 散布精灵同理（绝对坐标，随 origin 平移）
    for (const im of this.scatterImages) im.setPosition(im.x + dx, im.y + dy);
    this.updateScatterVisibility(this.trafficView);
    // 地形贴图层（TileSprite 在 originX-margin，遮罩在 origin）随 origin 平移
    for (const l of this.terrainTexLayers) {
      l.sprite.setPosition(l.sprite.x + dx, l.sprite.y + dy);
      l.maskGfx.setPosition(this.originX, this.originY);
    }
    // 进行中的脉冲也跟着移动（不然 resize 时正在闪的金边会卡在旧坐标）
    for (const p of this.activePulses) p.g.setPosition(this.originX, this.originY);
    // 飘字也跟着平移（它们用绝对坐标，不在 origin 容器里）
    for (const f of this.floatLabels) f.t.setPosition(f.t.x + dx, f.t.y + dy);
    const vp = this.computeViewportRect(cam.width, cam.height);
    this.updateTerrainDetailVisibility(worldRectForMask(vp, cam.zoom, cam.scrollX, cam.scrollY), readZoom(cam));
  }

  /**
   * 显示 / 隐藏建造预览。
   * - preview=null 隐藏
   * - valid=true → 半透明绿框；false → 半透明红框
   * 调用方负责传入 gridX/gridY（建议先 screenToGrid 再过来）。
   * 越界或 NaN 输入直接清空（防御 Slice E pointer 边界）。
   */
  rerenderRoads(): void {
    if (this.destroyed) return;
    this.traffic?.sync(this.groundBuildings);
    this.roadGfx?.clear();
    let used = 0;
    let atlas: boolean | undefined;
    for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) {
      const type = this.accessor.getRoad(x, y);
      if (!type) continue;
      const center = this.isoCenter(x, y);
      atlas ??= ensureRoadAtlas(this.scene.textures);
      if (atlas) {
        let frame = type === 2 ? 16 : 0;
        for (const [i, [dx, dy]] of ROAD_DIRS.entries()) {
          if (this.accessor.getRoad(x + dx, y + dy)) frame |= 1 << i;
        }
        const piece = this.roadImages[used++] ??= this.scene.add.image(0, 0, ROAD_ATLAS).setScale(0.5).setDepth(-1);
        piece.setFrame('road-' + frame).setPosition(this.originX + center.x, this.originY + center.y);
        continue;
      }
      const g = this.roadGfx ??= this.makeRoadLayer(-1);
      g.lineStyle(type === 2 ? 15 : 11, type === 2 ? 0xaaa48f : 0xb69c72, 1);
      // Draw each half independently so mixed road grades join at the tile edge.
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (!this.accessor.getRoad(x + dx, y + dy)) continue;
        const neighbor = this.isoCenter(x + dx, y + dy);
        g.lineBetween(center.x, center.y, (center.x + neighbor.x) / 2, (center.y + neighbor.y) / 2);
      }
      g.fillStyle(type === 2 ? 0xaaa48f : 0xb69c72, 1);
      g.fillCircle(center.x, center.y, type === 2 ? 7.5 : 5.5);
    }
    while (this.roadImages.length > used) this.roadImages.pop()?.destroy();
    this.updateScatterVisibility(this.trafficView);
  }

  updateTraffic(deltaMs: number, paused: boolean): void {
    const zoom = this.getMapZoom();
    this.traffic?.update(deltaMs, this.trafficView, zoom, paused);
    this.copperForges?.update(deltaMs, paused, this.trafficView, zoom);
  }

  setForgeProduction(buildings: readonly BuildingInstance[], details: readonly BuildingProductionDetail[]): void {
    this.copperForges?.sync(buildings, details);
  }

  setRoadPreview(preview: { cells: readonly RoadCell[]; valid: boolean } | null): void {
    if (this.destroyed) return;
    this.roadPreviewGfx?.clear();
    if (!preview) return;
    const g = this.roadPreviewGfx ??= this.makeRoadLayer(19001);
    g.fillStyle(preview.valid ? COLORS.STONE_GREEN : COLORS.CINNABAR, 0.55);
    for (const cell of preview.cells) {
      if (!this.accessor.inBounds(cell.x, cell.y)) continue;
      const d = this.footprintDiamond(cell.x, cell.y, 1, 1);
      g.fillPoints(d.rel.map(p => ({ x: d.cx + p.x, y: d.cy + p.y })), true);
    }
    // The cross marks refusal of the whole stroke, not the first blocked tile.
    const end = preview.cells.at(-1);
    if (preview.valid || !end || !this.accessor.inBounds(end.x, end.y)) return;
    const center = this.isoCenter(end.x, end.y);
    const zoom = readZoom(this.scene.cameras.main);
    const arm = 7 / zoom;
    for (const [width, color] of [[5, COLORS.BG_INK], [2.5, COLORS.PAPER]] as const) {
      g.lineStyle(width / zoom, color, 1);
      g.lineBetween(center.x - arm, center.y - arm, center.x + arm, center.y + arm);
      g.lineBetween(center.x - arm, center.y + arm, center.x + arm, center.y - arm);
    }
  }

  setLogisticsCoverage(cells: readonly RoadCell[] | null): void {
    if (this.destroyed) return;
    this.coverageGfx?.clear();
    if (!cells?.length) return;
    const g = this.coverageGfx ??= this.makeRoadLayer(18000);
    g.fillStyle(COLORS.STONE_GREEN, 0.28);
    for (const cell of cells ?? []) {
      if (!this.accessor.inBounds(cell.x, cell.y)) continue;
      const d = this.footprintDiamond(cell.x, cell.y, 1, 1);
      g.fillPoints(d.rel.map(p => ({ x: d.cx + p.x, y: d.cy + p.y })), true);
    }
  }

  private makeRoadLayer(depth: number): Phaser.GameObjects.Graphics {
    const g = this.scene.add.graphics({ x: this.originX, y: this.originY }).setDepth(depth);
    if (this.viewportMask) g.setMask(this.viewportMask);
    return g;
  }

  setHoverPreview(
    preview: BuildHoverPreview | null,
  ): void {
    const g = this.hoverGfx;
    if (!g || this.destroyed) return;
    g.clear();
    for (const t of this.feedbackTexts) t.destroy();
    this.feedbackTexts = [];
    this.buildPreview = null;
    if (!preview || !preview.defId) {
      this.terrainHintGfx?.clear();
      this.terrainHintKey = '';
    }
    if (!preview) return;
    const { gridX, gridY, w, h, valid } = preview;
    if (![gridX, gridY, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
      this.terrainHintGfx?.clear();
      this.terrainHintKey = '';
      return;
    }
    this.buildPreview = preview;
    const def = preview.defId ? getBuildingDef(preview.defId) : undefined;
    if (!def) { this.terrainHintGfx?.clear(); this.terrainHintKey = ''; }
    if (def) {
      const cam = this.scene.cameras.main;
      this.refreshTerrainHints(worldRectForMask(this.computeViewportRect(cam.width, cam.height), cam.zoom, cam.scrollX, cam.scrollY));
      const reverseRules = [...BUILDING_REGISTRY.values()].flatMap(candidate => (candidate.adjacencyBonus ?? []).filter(rule => rule.partnerDefId === def.id));
      const range = Math.max(0, ...[...(def.adjacencyBonus ?? []), ...reverseRules].map(rule => rule.range));
      if (range > 0) {
        const left = gridX, right = gridX + w, top = gridY, bottom = gridY + h;
        const outline = [
          this.isoVert(left - range, top), this.isoVert(left, top - range),
          this.isoVert(right, top - range), this.isoVert(right + range, top),
          this.isoVert(right + range, bottom), this.isoVert(right, bottom + range),
          this.isoVert(left, bottom + range), this.isoVert(left - range, bottom),
        ];
        g.lineStyle(2, COLORS.GOLD, 0.45);
        g.strokePoints(outline, true);
      }
      const self: BuildingInstance = { defId: def.id, position: { x: gridX, y: gridY }, status: 'working', tier: def.tier, constructionProgress: 100, modifiers: [] };
      const buildings = (preview.buildings ?? []).filter((_, index) => index !== preview.ignoreIndex);
      const eleganceSource = getEleganceSource(def.id);
      const site = { x: gridX, y: gridY, width: w, height: h };
      const center = this.isoCenter(gridX + (w-1)/2, gridY + (h-1)/2);
      const projectedBuildings = [...buildings, self];
      for (const other of buildings) {
        const partner = getBuildingDef(other.defId);
        if (!partner || other.status !== 'working') continue;
        if (eleganceSource && isHousing(other.defId) &&
            footprintDistance(site, { ...other.position, ...partner.size }) <= eleganceSource.radius) {
          const d = this.footprintDiamond(other.position.x, other.position.y, partner.size.width, partner.size.height);
          const points = d.rel.map(p => ({ x: d.cx + p.x, y: d.cy + p.y }));
          const positive = eleganceSource.value > 0;
          g.fillStyle(positive ? COLORS.STONE_GREEN : COLORS.CINNABAR, 0.28);
          g.fillPoints(points, true);
          g.lineStyle(2, positive ? COLORS.GOLD : COLORS.CINNABAR, 0.8);
          g.strokePoints(points, true);
        }
        const forward = def.output.some(output => computeAdjacencyMul(self, def, output.resource, [other], getBuildingDef).mul > 1);
        const reverse = partner.adjacencyBonus?.some(rule => rule.partnerDefId === def.id) ? partner.output.flatMap(output => {
          const before = computeAdjacencyMul(other, partner, output.resource, buildings, getBuildingDef).mul;
          const after = computeAdjacencyMul(other, partner, output.resource, projectedBuildings, getBuildingDef).mul;
          return after > before ? [`${partner.name} +${Math.round((after-1)*100)}% ${RESOURCE_LABEL[output.resource]}`] : [];
        }) : [];
        if (!forward && !reverse.length) continue;
        const pc = this.isoCenter(other.position.x + (partner.size.width-1)/2, other.position.y + (partner.size.height-1)/2);
        g.lineStyle(2, COLORS.GOLD, 0.75);
        g.lineBetween(center.x, center.y, pc.x, pc.y);
        if (reverse.length) this.feedbackTexts.push(this.mapLabel(pc.x, pc.y - ISO_TILE_H, reverse.join(' · '), COLORS_HEX.GOLD));
      }
      const labels = def.output.flatMap(output => {
        const result = computeAdjacencyMul(self, def, output.resource, buildings, getBuildingDef);
        return result.mul > 1 ? [`+${Math.round((result.mul-1)*100)}% ${RESOURCE_LABEL[output.resource]}`] : [];
      });
      if (TERRAIN_PREFERENCE_IDS.has(def.id)) {
        const factor = computeTerrainOutputMul(def, gridX, gridY, this.accessor);
        const site = factor === 1.35 ? '临河沃土' : factor === 1.4 ? (def.id === 'bld_woodcutter' ? '林木丰茂' : '山石丰厚') : factor < 1 ? '地势减产' : '地势产出';
        labels.push(`${site} ×${factor.toFixed(2)}`);
      }
      const estimate = preview.farmYield;
      const caption = [labels.join(' · ')];
      if (estimate) {
        const status = estimate.access.roadStatus;
        const transport = status === 'unrestricted' ? '' : ' · ' + ROAD_STATUS_LABELS[status];
        caption.push(`此田建成后约产 ${formatRate(estimate.output)} 粮/日${transport}`);
      }
      if (labels.length || estimate) {
        const text = this.mapLabel(center.x, center.y - ISO_TILE_H, caption.filter(Boolean).join('\n'), COLORS_HEX.GOLD);
        this.addFittedFeedback(text, this.isoVert(gridX + w, gridY + h).y);
      }
    }
    // 等距：footprint 块菱形高亮（绿=可放 / 红=不可放）
    const top = this.isoVert(gridX, gridY);
    const right = this.isoVert(gridX + w, gridY);
    const bot = this.isoVert(gridX + w, gridY + h);
    const left = this.isoVert(gridX, gridY + h);
    const pts = [top, right, bot, left];
    const fill = valid ? COLORS.STONE_GREEN : COLORS.CINNABAR;
    g.fillStyle(fill, 0.35);
    g.fillPoints(pts, true);
    g.lineStyle(2, fill, 1);
    g.strokePoints(pts, true);
    if (!valid) {
      // Keep the same footprint, but make refusal readable without red/green.
      const c = this.isoVert(gridX + w / 2, gridY + h / 2);
      const arm = Math.min(w, h, 2) * 9;
      for (const [width, color] of [[6, COLORS.BG_INK], [3, COLORS.PAPER]] as const) {
        g.lineStyle(width, color, 1);
        g.lineBetween(c.x - arm, c.y - arm, c.x + arm, c.y + arm);
        g.lineBetween(c.x - arm, c.y + arm, c.x + arm, c.y - arm);
      }
    }
  }

  /** UI-only cue for the existing ground-cell demolition target. */
  setDemolitionPreview(instance: BuildingInstance): void {
    this.setHoverPreview(null);
    const g = this.hoverGfx;
    const def = getBuildingDef(instance.defId);
    if (!g || !def || this.destroyed) return;
    const { x, y } = instance.position;
    const { width: w, height: h } = def.size;
    const points = [this.isoVert(x, y), this.isoVert(x + w, y),
      this.isoVert(x + w, y + h), this.isoVert(x, y + h)];
    const zoom = readZoom(this.scene.cameras.main);
    g.fillStyle(COLORS.CINNABAR, 0.2);
    g.fillPoints(points, true);
    g.lineStyle(5 / zoom, COLORS.BG_INK, 0.95);
    g.strokePoints(points, true);
    g.lineStyle(2 / zoom, COLORS.PAPER, 1);
    g.strokePoints(points, true);
    const front = points[2]!;
    const text = this.mapLabel(front.x, front.y, ` 拆除目标：${def.name} `, COLORS_HEX.PAPER);
    this.addFittedFeedback(text);
  }

  private addFittedFeedback(text: Phaser.GameObjects.Text, footprintBottom?: number): void {
    const cam = this.scene.cameras.main;
    const zoom = readZoom(cam);
    const scroll = readScroll(cam);
    const position = fitMapCaption(
      { x: (text.x - scroll.x) * zoom, y: (text.y - scroll.y) * zoom },
      text,
      this.computeViewportRect(cam.width, cam.height),
      footprintBottom === undefined ? undefined : (this.originY + footprintBottom - scroll.y) * zoom,
    );
    if (position) {
      text.setPosition(position.x / zoom + scroll.x, position.y / zoom + scroll.y);
      this.feedbackTexts.push(text);
    } else {
      text.destroy();
    }
  }

  private mapLabel(x: number, y: number, label: string, color: string): Phaser.GameObjects.Text {
    const text = this.scene.add.text(this.originX + x, this.originY + y, label, {
      fontFamily: 'serif', fontSize: '14px', color,
      backgroundColor: COLORS_HEX.INK,
    }).setOrigin(0.5, 1).setDepth(20000);
    if (this.viewportMask) text.setMask(this.viewportMask);
    text.setScale?.(1 / readZoom(this.scene.cameras.main));
    return text;
  }

  private refreshFeedbackTextScale(): void {
    const scale = 1 / readZoom(this.scene.cameras.main);
    for (const text of [...this.feedbackTexts, ...this.shortageTexts]) text.setScale?.(scale);
    for (const text of this.phaseSigils) {
      if (text.scale !== scale) text.setScale?.(scale);
    }
  }

  /** Refresh only status labels; daily production must not rebake terrain or particles. */
  setProductionDetails(buildings: readonly BuildingInstance[], details: readonly BuildingProductionDetail[]): void {
    if (this.destroyed) return;
    for (const text of this.shortageTexts) text.destroy();
    this.shortageTexts = [];
    for (const detail of details) {
      const b = buildings[detail.buildingIndex];
      const def = b && getBuildingDef(b.defId);
      const resource = detail.shortageResource ?? detail.limitingResource;
      if (!b || !def || b.status !== 'working' || !resource || detail.inputSupplyRatio >= 1) continue;
      const c = this.isoCenter(b.position.x + (def.size.width-1)/2, b.position.y + (def.size.height-1)/2);
      this.shortageTexts.push(this.mapLabel(c.x, c.y - ISO_TILE_H * def.size.height, `缺${RESOURCE_LABEL[resource]}`, COLORS_HEX.PAPER));
    }
  }

  private refreshTerrainHints(view: Rect): void {
    const def = this.buildPreview?.defId ? getBuildingDef(this.buildPreview.defId) : undefined;
    if (!def || this.destroyed) return;
    if (!TERRAIN_PREFERENCE_IDS.has(def.id)) { this.terrainHintGfx?.clear(); this.terrainHintKey = ''; return; }
    const key = `${def.id}:${view.x}:${view.y}:${view.w}:${view.h}`;
    if (key === this.terrainHintKey) return;
    this.terrainHintKey = key;
    if (!this.terrainHintGfx) {
      this.terrainHintGfx = this.scene.add.graphics({ x: this.originX, y: this.originY });
      this.terrainHintGfx.setDepth(1);
      if (this.viewportMask) this.terrainHintGfx.setMask(this.viewportMask);
    }
    const g = this.terrainHintGfx;
    g.clear();
    const corners = [[view.x,view.y],[view.x+view.w,view.y],[view.x,view.y+view.h],[view.x+view.w,view.y+view.h]].map(([x,y]) => isoToGridF(x!-this.originX-this.isoOffsetX,y!-this.originY));
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map(p => p.gx))));
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map(p => p.gy))));
    const x1 = Math.min(this.width-def.size.width, Math.ceil(Math.max(...corners.map(p => p.gx))));
    const y1 = Math.min(this.height-def.size.height, Math.ceil(Math.max(...corners.map(p => p.gy))));
    for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++) {
      if (!this.accessor.isBuildable(x,y,def.size.width,def.size.height)) continue;
      const preferred = computeTerrainOutputMul(def,x,y,this.accessor) > 1
        || ((def.id === 'bld_water_mill' || def.id === 'bld_tin_mine') && meetsTerrainPlacement(def,x,y,this.accessor));
      if (!preferred) continue;
      g.fillStyle(COLORS.STONE_GREEN, 0.16);
      g.fillPoints([this.isoVert(x,y),this.isoVert(x+1,y),this.isoVert(x+1,y+1),this.isoVert(x,y+1)], true);
    }
  }

  // ─── A-4：建筑微动画 ───────────────────────────────────────────

  private syncBuildingEmitters(buildings: readonly BuildingInstance[]): void {
    for (const em of this.buildingEmitters) em.destroy();
    this.buildingEmitters = [];
    if (this.destroyed) return;
    const addParticles = (this.scene.add as unknown as { particles?: Function }).particles;
    if (!addParticles) return;

    let totalParticles = 0;
    let skippedUnknown2 = 0; const unknownDefIds2 = new Set<string>(); // c930-08 案②：skip 可观测
    for (const b of buildings) {
      if (b.status !== 'working') continue;
      if (totalParticles >= 200) break;

      const def = getBuildingDef(b.defId);
      if (!def) { skippedUnknown2++; unknownDefIds2.add(b.defId); continue; }
      const wT = def.size.width;
      const hT = def.size.height;
      const topV = this.isoVert(b.position.x, b.position.y);
      const botV = this.isoVert(b.position.x + wT, b.position.y + hT);
      const cx = this.originX + (topV.x + botV.x) / 2;
      const topY = this.originY + topV.y;

      // The copper forge has an artwork-aligned, production-driven effect.
      if (SMOKE_BUILDING_IDS.has(b.defId) && b.defId !== 'bld_smithy') {
        const em = this.scene.add.particles(cx, topY, SMOKE_TEX_KEY, {
          speedY: { min: -25, max: -45 },
          speedX: { min: -8, max: 8 },
          scale: { start: 0.4, end: 1.0 },
          alpha: { start: 0.5, end: 0 },
          lifespan: 2000,
          quantity: 1,
          frequency: 280,
          maxParticles: 20,
        });
        em.setDepth(10000);
        this.buildingEmitters.push(em);
        totalParticles += 20;
      } else if (MARKET_BUILDING_IDS.has(b.defId)) {
        const frontY = this.originY + botV.y;
        const em = this.scene.add.particles(cx, frontY - 10, SPARKLE_TEX_KEY, {
          speedY: { min: -10, max: -20 },
          speedX: { min: -15, max: 15 },
          scale: { start: 0.6, end: 0 },
          alpha: { start: 0.8, end: 0 },
          lifespan: 1500,
          quantity: 1,
          frequency: 500,
          maxParticles: 10,
        });
        em.setDepth(10000);
        this.buildingEmitters.push(em);
        totalParticles += 10;
      }
    }
    if (skippedUnknown2 > 0) console.error(`[MapRenderer] ${skippedUnknown2} building(s) skipped, unknown defId: [${[...unknownDefIds2].join(", ")}]`); // c930-08 案②
  }

  // ─── A-3：季节色调 ─────────────────────────────────────────────

  private static readonly SEASON_TINTS: Record<0 | 1 | 2 | 3, number> = {
    0: 0xd4f0c0, // 春：嫩绿淡粉
    1: 0xf0e8a0, // 夏：深绿金黄
    2: 0xf0c070, // 秋：橙红棕褐
    3: 0xc8d8e8, // 冬：灰白青蓝
  };

  setSeasonTint(season: 0 | 1 | 2 | 3, redrawBuildings = true): void {
    const tint = MapRenderer.SEASON_TINTS[season];
    this.scatterTint = tint;
    const changed = this.currentSeason !== season;
    this.currentSeason = season;
    if (changed && redrawBuildings && this.groundBuildings.length) this.rerenderBuildings(this.groundBuildings);
    for (const im of this.scatterImages) {
      im.setTint(tint);
    }
    if (season === 3) {
      this.startSnow();
    } else {
      this.stopSnow();
    }
  }

  clearSeasonTint(): void {
    this.scatterTint = undefined;
    for (const im of this.scatterImages) {
      im.clearTint();
    }
    this.stopSnow();
  }

  private startSnow(): void {
    if (this.snowEmitter || this.destroyed) return;
    const addParticles = (this.scene.add as unknown as { particles?: Function }).particles;
    const make = (this.scene as unknown as { make?: { graphics?: Function } }).make;
    if (!addParticles || !make?.graphics) return;
    const texKey = '__snow_flake__';
    if (!this.scene.textures || typeof this.scene.textures.exists !== 'function') return; // c930-05: 同源守卫
    if (!this.scene.textures.exists(texKey)) {
      const g = make.graphics({ x: 0, y: 0 }, false) as Phaser.GameObjects.Graphics;
      g.fillStyle(MASK_FILL_WHITE, 0.8);
      g.fillCircle(3, 3, 3);
      (g as unknown as { generateTexture(k: string, w: number, h: number): void }).generateTexture(texKey, 6, 6);
      g.destroy();
    }
    this.snowEmitter = this.scene.add.particles(0, 0, texKey, {
      x: { min: 0, max: this.mapPxW },
      y: -10,
      lifespan: 4000,
      speedY: { min: 20, max: 50 },
      speedX: { min: -10, max: 10 },
      scale: { start: 0.5, end: 0.2 },
      alpha: { start: 0.7, end: 0 },
      quantity: 1,
      frequency: 80,
      maxParticles: 50,
    });
    this.snowEmitter.setDepth(9999);
  }

  private stopSnow(): void {
    if (!this.snowEmitter) return;
    this.snowEmitter.destroy();
    this.snowEmitter = null;
  }

  destroy(): void {
    this.traffic?.destroy();
    this.traffic = null;
    this.roadGfx?.destroy(); this.roadGfx = null;
    for (const piece of this.roadImages) piece.destroy();
    this.roadImages = [];
    this.roadPreviewGfx?.destroy(); this.roadPreviewGfx = null;
    this.coverageGfx?.destroy(); this.coverageGfx = null;
    if (this.destroyed) return;
    this.destroyed = true;
    this.groundBuildings = [];
    this.terrainGfx?.destroy();
    if (this.groundSurface) {
      this.groundSurface.image.destroy();
      this.scene.textures.remove(this.groundSurface.key);
      this.groundSurface = undefined;
    }
    for (const chunk of this.terrainDetailChunks) {
      this.disposeTerrainDetailImage(chunk);
      if (chunk.gfx !== this.terrainDetailGfx) chunk.gfx.destroy();
    }
    this.terrainDetailChunks = [];
    this.terrainDetailGfx?.destroy();
    this.terrainDetailGfx = null;
    this.nodesGfx?.destroy();
    this.buildingsGfx?.destroy();
    this.hoverGfx?.destroy();
    this.terrainHintGfx?.destroy();
    this.terrainHintGfx = null;
    this.buildPreview = null;
    for (const t of [...this.feedbackTexts, ...this.shortageTexts]) t.destroy();
    this.feedbackTexts = [];
    this.shortageTexts = [];
    this.terrainGfx = null;
    this.nodesGfx = null;
    this.buildingsGfx = null;
    this.hoverGfx = null;
    // v0.9 mask cleanup：destroy mask 实例 + mask graphic
    if (this.viewportMask) {
      this.viewportMask.destroy();
      this.viewportMask = null;
    }
    this.viewportMaskGfx?.destroy();
    this.viewportMaskGfx = null;
    for (const t of this.sigilTexts) t.destroy();
    this.sigilTexts = [];
    this.phaseSigils = [];
    this.sigilLastFontPx = [];
    this.sigilLastColor = [];
    this.copperForges?.clear();
    this.copperForges = null;
    for (const im of this.buildingImages) im.destroy();
    for (const im of this.wallDepthImages) im.destroy();
    this.wallDepthImages = [];
    for (const im of this.scatterImages) im.destroy();
    for (const l of this.terrainTexLayers) { l.sprite.destroy(); l.mask.destroy(); l.maskGfx.destroy(); }
    this.terrainTexLayers = [];
    this.buildingImages = [];
    this.buildingImageLastKey = [];
    // 进行中的脉冲：先 stop tween（DeepSeek 二审 critical：避免 destroy 后 onComplete 仍触发），
    // 再 destroy graphics。onComplete 里也加了 this.destroyed 守卫，三层保险。
    for (const p of this.activePulses) {
      p.tween.stop();
      p.g.destroy();
    }
    this.activePulses = [];
    // 飘字同理：先停 tween 再销毁 Text
    for (const f of this.floatLabels) {
      f.tween.stop();
      f.t.destroy();
    }
    this.floatLabels = [];
    this.stopSnow();
    for (const em of this.buildingEmitters) em.destroy();
    this.buildingEmitters = [];
  }
}
