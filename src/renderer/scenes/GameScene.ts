import { requiredSitingHint } from '../ui/buildingSitingCopy';
import Phaser from 'phaser';
import { findUnlabeledTargets } from '../state/modifierDescriber';
import { GameStore, STATE_EVENTS } from '../state/gameStore';
import { REGISTRY_KEYS, registryGet, registrySet } from '../ui/registry';
import type { GameStateEventMap } from '../state/stateEvents';
import { MapRenderer, MAP_ZOOM_STEP_FACTOR, type MapCameraView } from '../render/MapRenderer';
import { BuildMode, checkBuildAt } from '../state/buildMode';
import { computeOrthogonalRoadPath, type RoadCell } from '../state/roadPath';
import { getSettlementAnchor } from '../state/roadNetwork';
import type { BuildingInstance } from '../data/schema';
import { getBuildingDef } from '../data/buildingRegistry';
import { BuildingPopover } from '../ui/BuildingPopover';
import { formatCost as materialList } from '../ui/courtFormat';
import type { ResumeNotice } from '../ui/SaveLoadPanel';
import { TimeSystem } from '../state/timeSystem';
import { dayToCalendar } from '../state/calendar';
import { FONTS, UI } from '../../shared/palette';
import { DYNASTY_TRANSITION_NARRATION, ENDING_NARRATION } from '../data/storyChapters';
import type { TransitionData } from './TransitionScene';
import type { EndingId } from '../state/storyDriver';
import { computeAmbientMix, SILENT_AMBIENT_MIX } from '../state/ambientMix';
import type { BuildingProductionDetail } from '../state/productionSystem';
import type { SettlementId } from '../data/settlements';

type BuildingFeedback = 'placed' | 'completed' | 'upgraded';

// 这些经营面板不暂停时间，打开时仍要隔离地图输入。按 UIScene 同层创建顺序倒排。
const MANAGEMENT_PANELS = [
  REGISTRY_KEYS.influencePanel, REGISTRY_KEYS.saveLoadPanel, REGISTRY_KEYS.settingsPanel,
  REGISTRY_KEYS.scoreCardPanel, REGISTRY_KEYS.gradePanel, REGISTRY_KEYS.productionPanel,
  REGISTRY_KEYS.populationPanel, REGISTRY_KEYS.diplomacyPanel, REGISTRY_KEYS.megaProjectPanel,
] as const;

/**
 * GameScene：主舞台。
 *
 * Slice E 责任：
 *   - 从 game.registry 取出 GameStore + BuildMode
 *   - 用 MapRenderer 把 worldMap 画到屏幕上
 *   - 监听 BUILDING_PLACED / BUILDING_COMPLETED / STATE_REPLACED 重画 buildings layer
 *   - pointer move：BuildMode 激活时显示 hover 预览（绿/红）
 *   - pointer down：BuildMode 激活时尝试 placeBuilding；ESC 取消选中
 *   - 驱动 TimeSystem（按 store.speed/paused 推进 day）
 */
export class GameScene extends Phaser.Scene {
  private mapRenderer: MapRenderer | null = null;
  private store: GameStore | null = null;
  private buildMode: BuildMode | null = null;
  private timeSystem: TimeSystem | null = null;
  private advancing = false;
  private buildingsDirty = false;
  private readonly buildingFeedback = new Map<BuildingInstance, BuildingFeedback>();
  private offBuildModeChange: (() => void) | null = null;
  // v0.9 Pillar 2.4：建筑升级 popover（点击已建建筑时弹出）
  private buildingPopover: BuildingPopover | null = null;
  // 相机状态快照（每帧比对：相机一动就关 popover，避免屏幕固定弹窗错位）
  private lastCamZoom = -1;
  private lastCamScrollX = Number.NaN;
  private lastCamScrollY = Number.NaN;
  private ambientElapsed = 250;
  // pointermove last-frame cache（DeepSeek Medium：避免同格重绘 hover 预览）
  private lastHoverGridX = Number.NaN;
  private lastHoverGridY = Number.NaN;
  private previewVisible = false;
  private roadStart: RoadCell | null = null;
  private selectedLogisticsHub = false;
  private roadChangedListener = (): void => {
    this.mapRenderer?.rerenderRoads();
    this.markForecastDirty();
    this.buildingPopover?.hide();
    this.refreshRoadCoverage();
  };

  private refreshRoadCoverage(): void {
    if (!this.store || !this.mapRenderer) return;
    const cells: RoadCell[] = [];
    const selected = this.buildMode?.getSelected()?.id;
    if (this.buildMode?.isRoad() || this.selectedLogisticsHub || selected === 'bld_granary' || selected === 'bld_market') {
      const { distances } = this.store.getRoadNetwork();
      const { width } = this.store.getWorldMap().getDimensions();
      for (let i = 0; i < distances.length; i++) {
        if ((distances[i] ?? Infinity) <= 30) cells.push({ x: i % width, y: Math.floor(i / width) });
      }
      if (!this.store.getBuildings().some(b => b.status === 'working' && ['bld_granary', 'bld_market', 'bld_palace'].includes(b.defId))) {
        cells.push(getSettlementAnchor(this.store.getWorldMap().toRaw()));
      }
    }
    this.mapRenderer.setLogisticsCoverage?.(cells);
  }
  // v0.9 hotfix#4：handleResize debounce + 安全网（同 UIScene 思路）。
  // maximize 时 Phaser RESIZE mode 会发若干次 resize 事件，每次同步 recenter() 会重画
  // viewport mask graphic；中间帧若给 0×0 / 极小尺寸，mask 形状变成 0×0 让整个地图层不可见。
  private resizeDebounce: number | null = null;
  private resizeSafetyNet: number | null = null;

  // v1.0 #5：中键拖动平移地图状态
  private isPanning = false;
  private lastPanX = 0;
  private lastPanY = 0;

  // v2：左键拖动平移地图（空闲态）。用阈值区分"点击选建筑/关 popover"与"拖动平移"。
  private isLeftPanning = false;
  private leftPanStartX = 0;
  private leftPanStartY = 0;
  private leftPanDragging = false;
  private lastLeftPanX = 0;
  private lastLeftPanY = 0;

  // Slice I：建筑落地额外触发 fade+scale 脉冲（与 BUILDING_PLACED 一起接线，建造瞬间给玩家反馈）
  private placedListener = (b: GameStateEventMap['state:buildingPlaced']): void => {
    this.buildingsChanged(b, 'placed');
  };
  private blueprintBatchListener = (): void => {
    if (!this.advancing) this.flushBuildingChanges();
  };
  private relocatedListener = ({ instance }: GameStateEventMap['state:buildingRelocated']): void => {
    this.placedListener(instance);
  };

  // 一帧可结算多笔出入库；汇总后按最终库存刷新徽章。
  private forecastDirty = true;
  private forgeProduction: readonly BuildingProductionDetail[] = [];
  private markForecastDirty = (): void => {
    this.forecastDirty = true;
    this.invalidateHoverCache();
  };
  // Slice H：建造完成额外触发金边脉冲（先重画再 pulse 顺序很重要——pulse 画在最上层）
  private completedListener = (b: GameStateEventMap['state:buildingCompleted']): void => {
    this.buildingsChanged(b, 'completed');
  };
  // c1002-25（c920-13 遗留首批）：朝令停滞 toast 反馈（此前 DECREE_STALLED 仅 PolicyTreePanel
  // 刷新面板、玩家无主动提示＝真缺口）。error toast 自带 sfx_warn 音（Toast.ts:24-25）；
  // 与资源不足路径显式 playSfx 的双源叠播已由 AudioManager 同帧去重根治（c1011-01，50ms 窗），
  // 该双源缺陷的活体标记就此移除。
  private decreeStalledListener = (payload: GameStateEventMap['state:decreeStalled']): void => {
    const toast = registryGet(this.registry, REGISTRY_KEYS.toast);
    if (!toast) return;
    const def = payload?.decreeId ? this.store?.getDecrees().find(d => d.id === payload.decreeId) : null;
    toast.show(def ? `「${def.name}」资源不足，推进停滞` : '朝令资源不足，推进停滞', 'error');
  };

  // STATE_REPLACED：除了重画 buildings 还要把 BuildMode 重置（DeepSeek Medium #5）
  private readonly settlementViews = new Map<SettlementId, MapCameraView>();
  private replacedListener = (): void => {
    this.endingShown = Boolean(this.store?.getStoryFlags()?.ending);
    this.timeSystem?.resetForLoad();
    this.settlementViews.clear();
    this.replaceMap();
  };
  private settlementSwitchedListener = ({ from, to }: GameStateEventMap['state:settlementSwitched']): void => {
    const view = this.mapRenderer?.captureCameraView?.();
    if (view) this.settlementViews.set(from, view);
    this.replaceMap();
    const target = this.settlementViews.get(to);
    if (target) this.mapRenderer?.restoreCameraView?.(target);
  };

  private replaceMap(): void {
    if (!this.store) return;
    this.buildingFeedback.clear();
    this.buildingsDirty = false;
    this.buildMode?.cancel();
    this.buildingPopover?.hide();
    this.clearPreview();
    this.roadStart = null;
    this.selectedLogisticsHub = false;
    this.isPanning = false;
    this.isLeftPanning = false;
    this.leftPanDragging = false;
    this.forecastDirty = true;
    // 读档重建 WorldMapAccessor；地形热区、选址校验和底图须来自同一份地图。
    this.mapRenderer?.destroy();
    this.createMapRenderer(this.store);
  }
  private settlementUnlockedListener = ({ id }: GameStateEventMap['state:settlementUnlocked']): void => {
    const name = this.store?.getSettlements().find(settlement => settlement.id === id)?.name ?? '新邑';
    registryGet(this.registry, REGISTRY_KEYS.toast)?.show(`新邑开辟：${name}，可在顶栏切换`, 'info');
  };
  // v0.9：面板折叠 → 重算视口（同时 hover preview cache 失效）
  // 折叠/展开不改变画布尺寸，下一帧按新视口恢复玩家的焦点。
  private panelCollapsedListener = (): void => {
    this.mapRenderer?.requestRefit();
    this.invalidateHoverCache();
  };
  // v0.9：建筑升级完成 → 重画 + 金边脉冲
  private upgradedListener = (payload: GameStateEventMap['state:buildingUpgraded']): void => {
    const b = 'instance' in payload ? payload.instance : payload;
    this.buildingsChanged(b, 'upgraded');
  };
  // 拆除 → 重画建筑层（建筑已移除，无需脉冲）
  private removedListener = ({ instance, receipt }: GameStateEventMap['state:buildingRemoved']): void => {
    // 移除会改变数组索引，取消待移建目标，避免移错相邻建筑。
    if (this.buildMode?.isRelocating()) this.buildMode.cancel();
    this.buildingsChanged();
    const name = getBuildingDef(instance.defId)?.name ?? '建筑';
    const message = [instance.status === 'blueprint' ? `已撤除${name}蓝图` : `已拆除${name}`];
    if (Object.keys(receipt.received).length) message.push(`本邑入仓 ${materialList(receipt.received)}`);
    if (Object.keys(receipt.overflow).length) message.push(`满仓未收 ${materialList(receipt.overflow)}`);
    registryGet(this.registry, REGISTRY_KEYS.toast)?.show(message.join(' · '), 'info');
  };

  // Phase2：序章统一 → 暂停游戏 + UI → 播建朝跳变旁白 → 推进第一章 → 恢复
  private storyUnifiedListener = (): void => {
    const store = this.store;
    if (!store) return;
    this.scene.pause();
    // 只在确实暂停了 UIScene 时才在结束后 resume（避免 resume 一个未暂停的场景）
    const uiWasActive = this.scene.isActive('UIScene');
    if (uiWasActive) this.scene.pause('UIScene');
    const data: TransitionData = {
      lines: DYNASTY_TRANSITION_NARRATION,
      imageKey: 'evt_art_unification', // c923-08 接线（承 c922-113 §4.1）：序章→第一章“天下一统”跳变配图。键在册 artManifest:71、BootScene 已把该纹理装进来；缺图时 TransitionScene 静默回退纯文字。刻意不动 BootScene 的 EVENT_ART URL 重拼面（属 P1-4，禁合批）。
      onDone: () => {
        store.advanceStoryChapter(1);
        this.scene.resume();
        if (uiWasActive) this.scene.resume('UIScene');
      },
    };
    this.scene.launch('TransitionScene', data);
  };

  private endingShown = false;
  // Phase2：终章三结局兑现 → 暂停 + 全屏结局旁白（占位；结局后 resume 留在世界，重开流程 Phase4）
  private storyEndingListener = (payload: GameStateEventMap['state:storyEnding']): void => {
    if (this.endingShown) return; // 防重入（结局只放一次）
    const ending = payload.ending as EndingId;
    if (!ending || !ENDING_NARRATION[ending]) return;
    this.endingShown = true;
    this.scene.pause();
    const uiWasActive = this.scene.isActive('UIScene');
    if (uiWasActive) this.scene.pause('UIScene');
    const data: TransitionData = {
      lines: ENDING_NARRATION[ending],
      imageKey: `evt_art_ending_${ending}`, // 公/家/或 三结局插画；缺图 TransitionScene 静默回退纯文字
      onDone: () => {
        this.scene.resume();
        if (uiWasActive) this.scene.resume('UIScene');
      },
    };
    this.scene.launch('TransitionScene', data);
  };
  // A-3/A-4：季节色调切换（散布层 tint + 农田色 + 雪花）
  private seasonTintListener = (payload: GameStateEventMap['state:seasonTick']): void => {
    this.mapRenderer?.setSeasonTint(payload.season, false);
    this.buildingsChanged();
  };
  private managementPanel() {
    for (const key of MANAGEMENT_PANELS) {
      const panel = registryGet(this.registry, key);
      if (panel?.isVisible()) return panel;
    }
    return null;
  }

  // 软暂停事件需先完成选择。国策树和商路有自己的键盘处理器。
  private modalOwnsInput(): boolean {
    return !!(this.store?.hasPauseHolders() || registryGet(this.registry, REGISTRY_KEYS.treePanelOpen)
      || registryGet(this.registry, REGISTRY_KEYS.tradeRoutePanel)?.isVisible());
  }

  private mapInputBlocked(): boolean {
    return this.modalOwnsInput() || !!this.managementPanel();
  }

  private cancelMapGesture(): void {
    this.roadStart = null;
    this.isPanning = this.isLeftPanning = this.leftPanDragging = false;
    if (this.previewVisible) this.clearPreview();
  }

  private undoRoadKey = (event: KeyboardEvent): void => {
    if ((!event.ctrlKey && !event.metaKey) || event.repeat || event.shiftKey || event.altKey) return;
    if (!this.buildMode?.isRoad() || this.roadStart || this.isPanning || this.mapInputBlocked()) return;
    event.preventDefault();
    registryGet(this.registry, REGISTRY_KEYS.buildPanel)?.undoRoad();
  };

  private escHandler = (event?: KeyboardEvent): void => {
    if (event?.repeat) return;
    const codex = registryGet(this.registry, REGISTRY_KEYS.codexPanel);
    if (codex?.isVisible()) {
      codex.closeFromKeyboard();
      return;
    }
    if (this.modalOwnsInput()) return;
    const panel = this.managementPanel();
    if (panel) {
      this.cancelMapGesture();
      panel.toggle();
      return;
    }
    this.buildMode?.cancel();
    this.buildingPopover?.hide();
  };
  private pickBuilding = (): void => {
    const pointer = this.input.activePointer;
    if (!pointer || !this.store || this.mapInputBlocked() || this.isPointerOverPanel(pointer)) return;
    pointer.updateWorldPoint(this.cameras.main);
    const grid = this.mapRenderer?.screenToGrid(pointer.worldX, pointer.worldY);
    const instance = grid && this.findBuildingAt(grid.x, grid.y);
    const def = instance && getBuildingDef(instance.defId);
    if (def && this.store.isBuildingUnlocked(def)) {
      this.buildingPopover?.hide();
      this.buildMode?.select(def);
    }
  };
  // A-9：速度快捷键
  private spaceHandler = (event?: KeyboardEvent): void => {
    if (!this.store || event?.repeat || this.store.hasPauseHolders()) return;
    this.store.setPaused(!this.store.isPaused());
  };
  // c930-02: 模态软暂停持有中（pauseHolders>0）时数字键不得串扰速度档（s927-07 遗留 2）
  private speedKeyHandler1 = (): void => { if (this.store?.hasPauseHolders()) return; this.store?.setPaused(false); this.store?.setSpeed(1); };
  private speedKeyHandler2 = (): void => { if (this.store?.hasPauseHolders()) return; this.store?.setPaused(false); this.store?.setSpeed(2); };
  private speedKeyHandler3 = (): void => { if (this.store?.hasPauseHolders()) return; this.store?.setPaused(false); this.store?.setSpeed(3); };

  constructor() {
    super({ key: 'GameScene' });
  }

  create(data?: ResumeNotice): void {
    // 关键修复(2026-06-02)：Phaser 不自动调 scene.shutdown()——必须手动绑 SHUTDOWN 事件，
    // 否则 scene 重启/停止后 store 监听 + scale 'resize' 监听全部残留泄漏。
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);
    // K-2（c930-07）：启动期校验 modifier target 标签全集非空（防新增 target 漏翻译；不挡启动）
    const unlabeled = findUnlabeledTargets();
    if (unlabeled.length > 0) {
      console.error(`[GameScene] unlabeled modifier targets: ${unlabeled.join(', ')}`);
    }
    const store = registryGet(this.registry, REGISTRY_KEYS.store);
    const buildMode = registryGet(this.registry, REGISTRY_KEYS.buildMode);
    if (!store || !buildMode) {
      console.error('[GameScene] missing store or buildMode in registry');
      this.add.text(16, 16, '初始化失败：找不到 GameStore', {
        ...FONTS.title,
        color: '#B71C1C',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      return;
    }
    this.store = store;
    this.endingShown = Boolean(store.getStoryFlags()?.ending);
    this.buildMode = buildMode;

    this.createMapRenderer(store);

    this.timeSystem = new TimeSystem(store);

    // v0.9 Pillar 2.4：升级 popover 在 toast 之后挂；popover 失败时 toast.show 反馈
    const toastForPopover = registryGet(this.registry, REGISTRY_KEYS.toast) ?? null;
    this.buildingPopover = new BuildingPopover(this, store, toastForPopover, buildMode, () => {
      this.selectedLogisticsHub = false;
      this.refreshRoadCoverage();
    });

    store.on(STATE_EVENTS.BUILDING_PLACED, this.placedListener);
    store.on(STATE_EVENTS.ROAD_CHANGED, this.roadChangedListener);
    store.on(STATE_EVENTS.BLUEPRINT_PLACED, this.placedListener);
    store.on(STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, this.blueprintBatchListener);
    store.on(STATE_EVENTS.BUILDING_RELOCATED, this.relocatedListener);
    store.on(STATE_EVENTS.RESOURCES_CHANGED, this.markForecastDirty);
    store.on(STATE_EVENTS.DAY_TICK, this.markForecastDirty);
    store.on(STATE_EVENTS.BUILDING_COMPLETED, this.completedListener);
    store.on(STATE_EVENTS.BUILDING_REMOVED, this.removedListener);
    store.on(STATE_EVENTS.STATE_REPLACED, this.replacedListener);
    store.on(STATE_EVENTS.SETTLEMENT_SWITCHED, this.settlementSwitchedListener);
    store.on(STATE_EVENTS.SETTLEMENT_UNLOCKED, this.settlementUnlockedListener);
    // v0.9：面板折叠态变化 → 重算视口 + 居中
    store.on(STATE_EVENTS.PANEL_COLLAPSED_CHANGED, this.panelCollapsedListener);
    // v0.9：建筑升级完成 → 走完成脉冲（与 BUILDING_COMPLETED 同款金边）
    store.on(STATE_EVENTS.BUILDING_UPGRADED, this.upgradedListener);
    // Phase2：序章统一 → 建朝跳变过场 → 推进第一章
    store.on(STATE_EVENTS.STORY_UNIFIED, this.storyUnifiedListener);
    // Phase2：终章 → 三结局画面
    store.on(STATE_EVENTS.STORY_ENDING, this.storyEndingListener);
    // A-3：季节色调切换
    store.on(STATE_EVENTS.SEASON_TICK, this.seasonTintListener);
    // c1002-25：朝令停滞 toast 反馈
    store.on(STATE_EVENTS.DECREE_STALLED, this.decreeStalledListener);

    // BuildMode 取消时清掉 hover 预览
    this.offBuildModeChange = buildMode.onChange(() => {
      this.roadStart = null;
      this.selectedLogisticsHub = false;
      this.clearPreview();
      this.refreshRoadCoverage();
      this.buildingPopover?.hide();
      this.isLeftPanning = false;
      this.leftPanDragging = false;
    });

    // pointer 路由
    this.input.on('pointermove', this.handlePointerMove, this);
    this.input.on('pointerdown', this.handlePointerDown, this);
    // v1.0 #5：松开任何键都退出 panning（避免拖出窗口卡 panning 态）
    this.input.on('pointerup', this.handlePointerUp, this);
    this.input.on('pointerupoutside', this.handlePointerUpOutside, this);
    // v1.0 #5：滚轮缩放（命中地图区，不抢面板/HUD）
    this.input.on('wheel', this.handleWheel, this);

    // ESC 取消建造模式（Slice E High #2：保存引用以便 shutdown 解绑）
    this.input.keyboard?.on('keydown-ESC', this.escHandler);
    this.input.keyboard?.on('keydown-Q', this.pickBuilding);
    this.input.keyboard?.on('keydown-Z', this.undoRoadKey);

    // A-9：速度快捷键（空格=暂停切换，1/2/3=速度档）
    this.input.keyboard?.on('keydown-SPACE', this.spaceHandler);
    this.input.keyboard?.on('keydown-ONE', this.speedKeyHandler1);
    this.input.keyboard?.on('keydown-TWO', this.speedKeyHandler2);
    this.input.keyboard?.on('keydown-THREE', this.speedKeyHandler3);

    // 启动 UIScene（HUD + BuildPanel）
    if (!this.scene.isActive('UIScene')) this.scene.launch('UIScene', {
      usedBackup: data?.usedBackup, offlineSummary: data?.offlineSummary,
    });

    // 监听 ScaleManager resize；Slice E 仅 resize 相机
    this.scale.on('resize', this.handleResize, this);

    // 注：seedStartingResources 已在 main.ts 启动时一次性下发，避免 STATE_REPLACED 加载
    // 一份资源恰好为零的合法存档时被错误地再次注入（Kimi cross-critique 提报的 High）
  }

  private createMapRenderer(store: GameStore): void {
    this.mapRenderer = new MapRenderer(this, store.getWorldMap());
    // v0.9：注入折叠态 source，让 MapRenderer 视口考虑面板折叠
    this.mapRenderer.setPanelLayoutSource({
      isLeftCollapsed: () => store.getPanelCollapsed('left'),
      // 2026-06-19：右侧朝堂面板已退休（改为全屏国策树），右侧恒按"已折叠"算，地图多占右边空间。
      isRightCollapsed: () => true,
      extraTopInset: () => store.getMode() === 'story' ? UI.storybarHeight : 0,
    });
    // v1.0 #5：注册到 registry，让 UIScene 的 ZoomControl 能拿到引用
    registrySet(this.registry, REGISTRY_KEYS.mapRenderer, this.mapRenderer);
    // A-3：初始季节色调
    const initSeason = dayToCalendar(store.getCurrentDay()).season;
    this.mapRenderer.setSeasonTint(initSeason, false);
    this.rerenderBuildings();
  }

  override update(_time: number, delta: number): void {
    // 视口尺寸稳定后按手动焦点或开局默认视野重新布局。
    // 尺寸不变时为 O(1) no-op，不影响用户缩放/拖动。
    this.mapRenderer?.ensureFittedToViewport();
    this.advancing = true;
    try {
      this.timeSystem?.update(delta);
    } finally {
      this.advancing = false;
      this.flushBuildingChanges();
    }
    if (this.forecastDirty && this.store && this.mapRenderer) {
      this.forecastDirty = false;
      const buildings = this.store.getBuildings();
      const forecast = this.store.getProductionForecast().buildingDetails;
      this.mapRenderer.setProductionDetails(buildings, forecast);
      // Missing history after loading is unknown. The forecast still drives
      // the supply labels, while the furnace waits for the first real output.
      this.forgeProduction = this.store.getLastTownProduction?.()?.buildingDetails ?? [];
      this.mapRenderer.setForgeProduction?.(buildings, this.forgeProduction);
    }
    if (this.store) this.mapRenderer?.updateTraffic?.(delta, this.store.isPaused());
    // 相机一动（缩放/平移/重新 fit）就关掉建筑详情弹窗：屏幕固定的弹窗跟随相机换算易错位，
    // 关掉最干净（再点建筑重开）。点击本身不移动相机，故开窗当帧不会被误关。
    const cam = this.cameras.main;
    if (cam) {
      this.ambientElapsed += Math.max(0, delta);
      if (this.ambientElapsed >= 250 && this.store && this.mapRenderer) {
        this.ambientElapsed = 0;
        const buildings = this.store.getBuildings();
        registryGet(this.registry, REGISTRY_KEYS.audioManager)?.setAmbientMix?.(computeAmbientMix(
          this.mapRenderer.viewportCenterTile(), cam.zoom, buildings, this.store.getWorldMap().toRaw(), this.forgeProduction,
        ));
      }
      if (this.lastCamZoom !== cam.zoom || this.lastCamScrollX !== cam.scrollX || this.lastCamScrollY !== cam.scrollY) {
        if (this.buildingPopover?.isVisible()) this.buildingPopover.hide();
        this.invalidateHoverCache();
      }
      const pointer = this.input.activePointer;
      const showingTool = pointer && (this.buildMode?.getSelected() || this.buildMode?.getRelocateIndex() != null || this.buildMode?.isRoad() || this.buildMode?.isDemolish());
      // UIScene can capture pointerup over a control after a drag started on
      // the map. Dropping the unfinished stroke must never commit it later.
      if (this.roadStart && pointer?.leftButtonDown?.() === false) this.cancelMapGesture();
      if ((showingTool || this.roadStart || this.isPanning || this.isLeftPanning) && this.mapInputBlocked()) {
        // Phaser 的 activePointer 仍跟随遮罩上的光标，不能只靠事件拦截。
        this.cancelMapGesture();
      } else if (showingTool) {
        pointer.updateWorldPoint(cam);
        if (this.input.manager?.isOver === false || this.isPanning || this.leftPanDragging || this.isPointerOverPanel(pointer)) {
          if (this.previewVisible) this.clearPreview();
        } else {
          this.refreshPreview(pointer);
        }
      }
      this.lastCamZoom = cam.zoom;
      this.lastCamScrollX = cam.scrollX;
      this.lastCamScrollY = cam.scrollY;
    }
  }

  private invalidateHoverCache(): void {
    this.lastHoverGridX = Number.NaN;
    this.lastHoverGridY = Number.NaN;
  }

  /** v1.0 #5：判断 pointer 是否在 HUD/左面板/右面板覆盖区。命中时滚轮归面板/HUD，不缩放地图。 */
  private isPointerOverPanel(pointer: Phaser.Input.Pointer): boolean {
    const store = this.store;
    if (!store) return false;
    const cam = this.cameras.main;
    if (!cam) return false;
    const leftCollapsed = store.getPanelCollapsed('left');
    const leftW = leftCollapsed ? 28 : UI.buildPanelWidth;
    const rightW = 28; // 朝堂面板退休：右侧只留 28px 边距，不再预留整块面板
    const x = pointer.x;
    const y = pointer.y;
    if (y < UI.topbarHeight + UI.toolbarHeight + UI.settlementbarHeight + (this.store?.getMode() === 'story' ? UI.storybarHeight : 0)) return true; // 顶栏 + 主功能工具栏区域不放置/不平移
    if (x < 8 + leftW + 8) return true;
    if (x > cam.width - rightW - 8 - 8) return true;
    return !!registryGet(this.registry, REGISTRY_KEYS.legend)?.coversMapPoint(x, y)
      || !!registryGet(this.registry, REGISTRY_KEYS.zoomControl)?.coversMapPoint(x, y);
  }

  /** v1.0 #5：滚轮 → 缩放地图，锚定鼠标位置（鼠标停哪缩哪）。 */
  private handleWheel = (
    pointer: Phaser.Input.Pointer,
    _go: Phaser.GameObjects.GameObject[],
    _dx: number,
    dy: number,
  ): void => {
    // 触控板纯横滑也会发 wheel，此时 dy=0。
    if (!this.mapRenderer || !Number.isFinite(dy) || dy === 0) return;
    if (this.isPointerOverPanel(pointer)) return;
    if (this.mapInputBlocked()) return;
    const cur = this.mapRenderer.getMapZoom();
    // v2：乘法步进（每档 ×/÷ MAP_ZOOM_STEP_FACTOR）。开局 zoom 很小（fit≈0.1），加法步进会一步越界。
    const target = dy < 0 ? cur * MAP_ZOOM_STEP_FACTOR : cur / MAP_ZOOM_STEP_FACTOR;
    this.mapRenderer.setMapZoom(target, pointer.x, pointer.y);
    this.invalidateHoverCache();
  };

  /** v1.0 #5：松开任何鼠标键 → 退出 panning。
   *  v2：左键空闲态——若本次没有越过拖动阈值（= 点击而非拖动），在松开时执行 popover 显隐。 */
  private handlePointerUp = (pointer: Phaser.Input.Pointer): void => {
    if (this.mapInputBlocked()) {
      this.cancelMapGesture();
      return;
    }
    if (this.roadStart) {
      const start = this.roadStart;
      this.roadStart = null;
      const type = this.buildMode?.getRoadType();
      const grid = this.mapRenderer?.screenToGrid(pointer.worldX, pointer.worldY);
      if (grid && type != null && !this.isPointerOverPanel(pointer) && this.input.manager?.isOver !== false) {
        const result = this.store?.placeRoadBatch(computeOrthogonalRoadPath(start, grid), type);
        if (result && !result.ok) this.toastFailure(result.reason);
      }
      this.clearPreview();
      this.isPanning = false;
      return;
    }
    this.isPanning = false;
    if (this.isLeftPanning) {
      if (!this.leftPanDragging) {
        const renderer = this.mapRenderer;
        const store = this.store;
        const bm = this.buildMode;
        if (renderer && store && bm && !bm.isActive() && !this.isPointerOverPanel(pointer)) {
          const grid = renderer.screenToGrid(pointer.worldX, pointer.worldY);
          if (grid) {
            const inst = this.findBuildingAt(grid.x, grid.y);
            if (inst) {
              // popover 锚到建筑地基中心的屏幕位置（而非鼠标点——点高屋顶会离地基很远导致飘）。
              const def = getBuildingDef(inst.defId);
              const ccx = inst.position.x + ((def?.size.width ?? 1) - 1) / 2;
              const ccy = inst.position.y + ((def?.size.height ?? 1) - 1) / 2;
              const anchor = renderer.gridToScreenPixel(ccx, ccy);
              this.buildingPopover?.show(inst, anchor.x, anchor.y, renderer.getViewportBounds());
              this.selectedLogisticsHub = inst.defId === 'bld_granary' || inst.defId === 'bld_market';
              this.refreshRoadCoverage();
            } else {
              this.buildingPopover?.hide();
              this.selectedLogisticsHub = false;
              this.refreshRoadCoverage();
            }
          }
        }
      }
      this.isLeftPanning = false;
      this.leftPanDragging = false;
    }
  };

  private handlePointerUpOutside = (pointer: Phaser.Input.Pointer): void => {
    this.roadStart = null;
    this.selectedLogisticsHub = false;
    this.clearPreview();
    this.handlePointerUp(pointer);
  };

  private handlePointerMove(pointer: Phaser.Input.Pointer): void {
    const renderer = this.mapRenderer;
    const store = this.store;
    const bm = this.buildMode;
    if (!renderer || !store || !bm) return;
    if (this.mapInputBlocked()) {
      this.cancelMapGesture();
      return;
    }
    // v1.0 #5：中键拖动平移。需要在 build hover 之前，因为 pan 时不该再画 hover preview。
    const middleDown = typeof pointer.middleButtonDown === 'function' && pointer.middleButtonDown();
    if (middleDown) {
      // 仅在地图上按下才开始平移，避免从面板滑入时接管指针。
      if (!this.isPanning) return;
      const dx = pointer.x - this.lastPanX;
      const dy = pointer.y - this.lastPanY;
      this.lastPanX = pointer.x;
      this.lastPanY = pointer.y;
      renderer.panBy(dx, dy);
      this.invalidateHoverCache();
      return;
    }
    if (this.isPanning) this.isPanning = false;
    // v2：左键拖动平移（空闲态）。越过 4px 阈值才算拖动，避免误判点击。
    if (this.isLeftPanning) {
      const leftDown = typeof pointer.leftButtonDown === 'function' && pointer.leftButtonDown();
      if (!leftDown) {
        // 失焦等异常导致没走 pointerup：直接清理
        this.isLeftPanning = false;
        this.leftPanDragging = false;
      } else {
        const totalDx = pointer.x - this.leftPanStartX;
        const totalDy = pointer.y - this.leftPanStartY;
        if (!this.leftPanDragging && Math.hypot(totalDx, totalDy) > 4) this.leftPanDragging = true;
        if (this.leftPanDragging) {
          renderer.panBy(pointer.x - this.lastLeftPanX, pointer.y - this.lastLeftPanY);
          this.invalidateHoverCache();
        }
        this.lastLeftPanX = pointer.x;
        this.lastLeftPanY = pointer.y;
        return;
      }
    }
    if (this.isPointerOverPanel(pointer)) {
      if (this.previewVisible) this.clearPreview();
      return;
    }
    this.refreshPreview(pointer);
  }

  private clearPreview(): void {
    this.mapRenderer?.setRoadPreview?.(null);
    if (this.previewVisible) registryGet(this.registry, REGISTRY_KEYS.buildPanel)?.setRoadPreview(null);
    if (this.previewVisible) this.mapRenderer?.setHoverPreview(null);
    this.previewVisible = false;
    this.invalidateHoverCache();
  }

  private refreshPreview(pointer: Phaser.Input.Pointer): void {
    const renderer = this.mapRenderer;
    const store = this.store;
    const bm = this.buildMode;
    if (!renderer || !store || !bm) return;
    const roadType = bm.getRoadType();
    if (roadType !== null) {
      const grid = renderer.screenToGrid(pointer.worldX, pointer.worldY);
      if (!grid) { this.clearPreview(); return; }
      if (grid.x === this.lastHoverGridX && grid.y === this.lastHoverGridY && this.previewVisible) return;
      const cells = computeOrthogonalRoadPath(this.roadStart ?? grid, grid);
      const result = store.previewRoadBatch(cells, roadType);
      renderer.setRoadPreview({ cells, valid: result.ok });
      registryGet(this.registry, REGISTRY_KEYS.buildPanel)?.setRoadPreview(result);
      this.previewVisible = true;
      this.lastHoverGridX = grid.x;
      this.lastHoverGridY = grid.y;
      return;
    }
    if (bm.isDemolish()) {
      const grid = renderer.screenToGrid(pointer.worldX, pointer.worldY);
      if (grid && grid.x === this.lastHoverGridX && grid.y === this.lastHoverGridY) return;
      const target = grid ? this.findBuildingAt(grid.x, grid.y) : null;
      if (target) {
        renderer.setDemolitionPreview(target);
        this.previewVisible = true;
      } else if (this.previewVisible) {
        this.clearPreview();
      }
      if (grid) {
        this.lastHoverGridX = grid.x;
        this.lastHoverGridY = grid.y;
      }
      return;
    }
    const index = bm.getRelocateIndex();
    if (!bm.getSelected() && index === null) return;
    const grid = renderer.screenToGrid(pointer.worldX, pointer.worldY);
    if (!grid) {
      this.clearPreview();
      return;
    }
    if (grid.x === this.lastHoverGridX && grid.y === this.lastHoverGridY && this.previewVisible) return;
    const buildings = store.getBuildings();
    const source = index === null ? null : buildings[index];
    const def = source ? getBuildingDef(source.defId) : bm.getSelected();
    if (!def) { bm.cancel(); return; }
    const result = index === null
      ? checkBuildAt(store, def, grid.x, grid.y, bm.isBlueprint())
      : store.canRelocateBuilding(index, grid.x, grid.y);
    this.lastHoverGridX = grid.x;
    this.lastHoverGridY = grid.y;
    this.previewVisible = true;
    renderer.setHoverPreview({
      gridX: grid.x, gridY: grid.y, w: def.size.width, h: def.size.height, valid: result.ok,
      defId: def.id, buildings, ignoreIndex: index ?? undefined,
      farmYield: result.ok && def.id === 'bld_farm' ? store.previewFarmYield(grid.x, grid.y) : undefined,
    });
  }

  private handlePointerDown(pointer: Phaser.Input.Pointer): void {
    const renderer = this.mapRenderer;
    const store = this.store;
    const bm = this.buildMode;
    if (!renderer || !store || !bm) return;
    if (this.mapInputBlocked()) return;
    const def = bm.getSelected();
    // 右键统一释义：建造模式下取消选中；空闲态下若 popover 开着也关掉
    if (pointer.rightButtonDown()) {
      if (bm.isActive() || bm.isBlueprint()) bm.cancel();
      else this.buildingPopover?.hide();
      return;
    }
    if (pointer.middleButtonDown?.()) {
      if (this.isPointerOverPanel(pointer)) return;
      this.roadStart = null;
      this.isLeftPanning = this.leftPanDragging = false;
      this.clearPreview();
      this.isPanning = true;
      this.lastPanX = pointer.x;
      this.lastPanY = pointer.y;
      return;
    }
    if (!pointer.leftButtonDown() || this.isPointerOverPanel(pointer)) return;
    if (bm.isRoad()) {
      this.roadStart = renderer.screenToGrid(pointer.worldX, pointer.worldY);
      this.invalidateHoverCache();
      this.refreshPreview(pointer);
      return;
    }
    if (bm.isRelocating()) {
      const grid = renderer.screenToGrid(pointer.worldX, pointer.worldY);
      if (!grid) return;
      const index = bm.getRelocateIndex();
      if (index === null) {
        const instance = this.findBuildingAt(grid.x, grid.y);
        if (instance?.status === 'working' || instance?.status === 'blueprint') {
          bm.enterRelocate(store.getBuildings().indexOf(instance));
        } else {
          registryGet(this.registry, REGISTRY_KEYS.toast)?.show('请先点选已建建筑或蓝图', 'info');
        }
      } else {
        const result = store.relocateBuilding(index, grid.x, grid.y);
        if (result.ok) bm.cancel();
        else this.toastFailure(result.reason);
      }
      return;
    }
    // 2026-06-19：拆除模式左键"按下即拆"——不再依赖 pointerup + 4px 拖动判定（之前"点了拆不掉"的真因）。
    // 点中建筑即拆并 return；点空地则不拦截，落到下面的左键拖动平移（拆除模式仍可拖地图找目标）。
    // 保持拆除模式以便连拆（右键/ESC/再点工具退出）。
    if (bm.isDemolish()) {
      const grid = renderer.screenToGrid(pointer.worldX, pointer.worldY);
      const inst = grid ? this.findBuildingAt(grid.x, grid.y) : null;
      if (inst) {
        store.removeBuilding(inst);
        return; // 拆掉了才结束；点空地继续往下走平移
      }
    }
    if (!def) {
      // v2：空闲态左键按下——开始左键拖动追踪。popover 显隐延到 pointerup（按拖动阈值判定），
      // 这样一次"拖动平移"不会误弹 popover；一次"点击"才在松开时弹/关 popover。
      this.isLeftPanning = true;
      this.leftPanStartX = pointer.x;
      this.leftPanStartY = pointer.y;
      this.lastLeftPanX = pointer.x;
      this.lastLeftPanY = pointer.y;
      this.leftPanDragging = false;
      return;
    }
    const grid = renderer.screenToGrid(pointer.worldX, pointer.worldY);
    if (!grid) return;
    const dim = renderer.getDimensions();
    const result = bm.isBlueprint()
      ? store.placeBlueprint(def, grid.x, grid.y, dim)
      : store.placeBuilding(def, grid.x, grid.y, dim);
    if (result.ok) {
      if ((pointer.event as MouseEvent | undefined)?.shiftKey || bm.isContinuous()) {
        this.invalidateHoverCache();
        this.refreshPreview(pointer);
      } else {
        bm.cancel();
      }
    } else {
      this.toastFailure(result.reason, def.id);
    }
  }

  /** v0.9 Pillar 2.4：grid (gx, gy) 命中的已建建筑（含多 tile occupancy） */
  private findBuildingAt(gx: number, gy: number): BuildingInstance | null {
    if (!this.store) return null;
    for (const b of this.store.getBuildings()) {
      const d = getBuildingDef(b.defId);
      if (!d) continue;
      const x0 = b.position.x;
      const y0 = b.position.y;
      const x1 = x0 + d.size.width - 1;
      const y1 = y0 + d.size.height - 1;
      if (gx >= x0 && gx <= x1 && gy >= y0 && gy <= y1) return b;
    }
    return null;
  }

  private toastFailure(reason: string, buildingId?: string): void {
    const toast = registryGet(this.registry, REGISTRY_KEYS.toast);
    if (!toast) return;
    const msg: Record<string, string> = {
      insufficient_resources: '资源不足，无法建造',
      insufficient_labor: '劳力不足——需要对应阶层的闲置民力',
      out_of_bounds: '超出地图范围',
      overlap: '此处已有建筑或道路',
      unbuildable_terrain: '此地形不可建造',
    };
    const generic = msg[reason] ?? '无法建造此处';
    const siting = reason === 'unbuildable_terrain' && buildingId ? requiredSitingHint(buildingId) : undefined;
    toast.show(siting ? `${generic}\n${siting.replace('\n', '')}` : generic, 'error');
    // P2-3 资源不足反馈（c919-03）：资源/劳力不足时警告音（其余失败保持静默，避免噪声化）。
    if (reason === 'insufficient_resources' || reason === 'insufficient_labor') {
      const audio = registryGet(this.registry, REGISTRY_KEYS.audioManager);
      audio?.playSfx('sfx_warn', 0.5);
    }
  }

  /** 用户直接操作即时重画。同一帧内多栋完工和换季则合并重画，再为仍在本邑的建筑播放反馈。 */
  private buildingsChanged(building?: BuildingInstance, feedback?: BuildingFeedback): void {
    if (this.advancing || this.store?.committingBlueprints) {
      this.buildingsDirty = true;
      if (building?.position && feedback) this.buildingFeedback.set(building, feedback);
      return;
    }
    this.rerenderBuildings();
    if (building?.position && feedback) this.showBuildingFeedback(building, feedback);
  }

  private showBuildingFeedback(building: BuildingInstance, feedback: BuildingFeedback): void {
    if (feedback === 'placed') {
      this.mapRenderer?.pulseBuildingPlacement(building);
      return;
    }
    this.mapRenderer?.pulseBuildingCompleted(building);
    const label = feedback === 'upgraded' ? '营建　升' : `${getBuildingDef(building.defId)?.name ?? '营建'}　成`;
    this.mapRenderer?.floatTextAtTile(building.position.x, building.position.y, label, 0xe0b94a);
  }

  private flushBuildingChanges(): void {
    if (!this.buildingsDirty) return;
    this.buildingsDirty = false;
    this.rerenderBuildings();
    if (!this.buildingFeedback.size) return;
    const visible = new Set(this.store?.getBuildings());
    for (const [building, feedback] of this.buildingFeedback) {
      if (visible.has(building)) this.showBuildingFeedback(building, feedback);
    }
    this.buildingFeedback.clear();
  }

  private rerenderBuildings(): void {
    if (!this.mapRenderer || !this.store) return;
    this.markForecastDirty();
    if (this.buildMode?.isDemolish()) this.invalidateHoverCache();
    this.mapRenderer.rerenderBuildings(this.store.getBuildings());
    this.refreshRoadCoverage();
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    // v0.9 hotfix#4：guard + debounce + 安全网。
    // 直接调 cameras.resize 是稳的（Phaser 内部就是 setter），但 recenter 会重画
    // viewport mask graphic——中间帧 0×0 会把 mask 变 0×0 让地图全部裁掉。
    const rawW = gameSize.width;
    const rawH = gameSize.height;
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) return;
    const w = Math.max(rawW, 320);
    const h = Math.max(rawH, 240);
    this.cameras.resize(w, h);
    // recenter 走 80ms debounce —— rapid resize 期间不反复重画 mask
    if (this.resizeDebounce !== null) window.clearTimeout(this.resizeDebounce);
    this.resizeDebounce = window.setTimeout(() => {
      // 真实画布 resize：重居中 + 重烘焙地貌/散布 RT（清掉切换可能污染的 framebuffer）
      this.mapRenderer?.rebuildAfterResize();
      this.invalidateHoverCache();
      this.resizeDebounce = null;
      // DeepSeek 复审[perf]：debounce 正常触发即已 rebuild 到终态，取消冗余的安全网，
      // 避免一次 resize 重烘焙两遍（80ms + 280ms）。真有更晚的 resize 会再 arm 一次。
      if (this.resizeSafetyNet !== null) { window.clearTimeout(this.resizeSafetyNet); this.resizeSafetyNet = null; }
    }, 80);
    // 280ms 安全网：仅当 debounce 因故未触发时兜底（正常路径会被上面清掉）
    if (this.resizeSafetyNet !== null) window.clearTimeout(this.resizeSafetyNet);
    this.resizeSafetyNet = window.setTimeout(() => {
      this.mapRenderer?.rebuildAfterResize();
      this.invalidateHoverCache();
      this.resizeSafetyNet = null;
    }, 280);
  }

  shutdown(): void {
    this.settlementViews.clear();
    this.buildingFeedback.clear();
    this.buildingsDirty = false;
    if (typeof this.registry?.get === 'function') {
      registryGet(this.registry, REGISTRY_KEYS.audioManager)?.setAmbientMix?.({ ...SILENT_AMBIENT_MIX });
    }
    this.scale.off('resize', this.handleResize, this);
    if (this.resizeDebounce !== null) {
      window.clearTimeout(this.resizeDebounce);
      this.resizeDebounce = null;
    }
    if (this.resizeSafetyNet !== null) {
      window.clearTimeout(this.resizeSafetyNet);
      this.resizeSafetyNet = null;
    }
    this.input.off('pointermove', this.handlePointerMove, this);
    this.input.off('pointerdown', this.handlePointerDown, this);
    // v1.0 #5：解绑 zoom/pan 输入
    this.input.off('pointerup', this.handlePointerUp, this);
    this.input.off('pointerupoutside', this.handlePointerUpOutside, this);
    this.input.off('wheel', this.handleWheel, this);
    this.isPanning = false;
    this.isLeftPanning = false;
    this.leftPanDragging = false;
    // Slice E High #2：解绑 ESC keyboard 监听
    this.input.keyboard?.off('keydown-ESC', this.escHandler);
    this.input.keyboard?.off('keydown-Q', this.pickBuilding);
    this.input.keyboard?.off('keydown-Z', this.undoRoadKey);
    this.input.keyboard?.off('keydown-SPACE', this.spaceHandler);
    this.input.keyboard?.off('keydown-ONE', this.speedKeyHandler1);
    this.input.keyboard?.off('keydown-TWO', this.speedKeyHandler2);
    this.input.keyboard?.off('keydown-THREE', this.speedKeyHandler3);
    if (this.store) {
      this.store.off(STATE_EVENTS.ROAD_CHANGED, this.roadChangedListener);
      this.store.off(STATE_EVENTS.BUILDING_PLACED, this.placedListener);
      this.store.off(STATE_EVENTS.BLUEPRINT_PLACED, this.placedListener);
      this.store.off(STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, this.blueprintBatchListener);
      this.store.off(STATE_EVENTS.BUILDING_RELOCATED, this.relocatedListener);
      this.store.off(STATE_EVENTS.RESOURCES_CHANGED, this.markForecastDirty);
      this.store.off(STATE_EVENTS.DAY_TICK, this.markForecastDirty);
      this.store.off(STATE_EVENTS.BUILDING_COMPLETED, this.completedListener);
      this.store.off(STATE_EVENTS.BUILDING_REMOVED, this.removedListener);
      this.store.off(STATE_EVENTS.STATE_REPLACED, this.replacedListener);
      this.store.off(STATE_EVENTS.SETTLEMENT_SWITCHED, this.settlementSwitchedListener);
      this.store.off(STATE_EVENTS.SETTLEMENT_UNLOCKED, this.settlementUnlockedListener);
      this.store.off(STATE_EVENTS.PANEL_COLLAPSED_CHANGED, this.panelCollapsedListener);
      this.store.off(STATE_EVENTS.BUILDING_UPGRADED, this.upgradedListener);
      this.store.off(STATE_EVENTS.DECREE_STALLED, this.decreeStalledListener);
      this.store.off(STATE_EVENTS.STORY_UNIFIED, this.storyUnifiedListener);
      this.store.off(STATE_EVENTS.STORY_ENDING, this.storyEndingListener);
      this.store.off(STATE_EVENTS.SEASON_TICK, this.seasonTintListener);
    }
    if (this.offBuildModeChange) {
      this.offBuildModeChange();
      this.offBuildModeChange = null;
    }
    this.buildingPopover?.destroy();
    this.buildingPopover = null;
    registrySet(this.registry, REGISTRY_KEYS.mapRenderer, undefined);
    this.mapRenderer?.destroy();
    this.mapRenderer = null;
    this.store = null;
    this.buildMode = null;
    this.selectedLogisticsHub = false;
    this.timeSystem = null;
    this.previewVisible = false;
    this.roadStart = null;
    this.invalidateHoverCache();
  }
}
