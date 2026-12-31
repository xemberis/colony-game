import { requiredSitingHint } from './buildingSitingCopy';
import { MASK_FILL_WHITE } from '../../shared/visualConstants';
import Phaser from 'phaser';
import { COLORS, COLORS_HEX, FONTS, UI } from './palette';
import { REGISTRY_KEYS, registryGet } from './registry';
import { RESOURCE_LABEL, formatCost as materialList } from './courtFormat';
import { GameStore, STATE_EVENTS } from '../state/gameStore';
import { formatRate } from '../state/productionSystem';
import type { BuildMode } from '../state/buildMode';
import { STONE_ROAD_COST, type RoadBatchPreview } from '../state/roadPlacement';
import { BUILDINGS } from '../data/buildings';
import { RESOURCE_IDS, type ResourceId } from '../data/resourceRegistry';
import type { BuildingDef } from '../data/schema';
import { drawDecorativePanelFrame } from './panelDecoration';
import { bindPanelClick } from './panelClick';
import { PANEL_COLLAPSED_WIDTH } from '../render/MapRenderer';

/**
 * BuildPanel：左侧建造列表。
 *
 * Slice E 简化设计：纯按钮列表（中文名 + 资源消耗 + tier 标记）。
 * 按钮颜色随"资源是否足够"变化：金=可建，灰=资源不足。
 * 点击按钮 → BuildMode.select(def)；再次点同一个 → cancel。
 *
 * 注：tier 2/3 的 upgradeRequires (国策/前置建筑)校验留到 Slice F——
 * Slice E 暂时所有建筑都列出来，让玩家可以选；点击后 placeBuilding
 * 时会被 canPlace 内部的资源/边界拒掉。
 */

interface ButtonRow {
  def: BuildingDef;
  materialEntries: ReadonlyArray<readonly [ResourceId, number]>;
  materialsValid: boolean;
  laborCost: number;
  formattedCost: string;
  inViewport: boolean;
  cancelPress: () => void;
  appearance?: 'locked' | 'selected' | 'available' | 'short';
  unlockInfo?: ReturnType<GameStore['getBuildingUnlockInfo']>;
  thumbAlpha?: number;
  bg: Phaser.GameObjects.Graphics;
  nameLabel: Phaser.GameObjects.Text;
  costLabel: Phaser.GameObjects.Text;
  zone: Phaser.GameObjects.Zone;
  thumb: Phaser.GameObjects.Image | null; // 建筑缩略图（缺贴图时 null）
}

function canAffordEntries(
  resources: Readonly<Partial<Record<ResourceId, number>>>,
  entries: ReadonlyArray<readonly [ResourceId, number]>,
  valid: boolean,
): boolean {
  if (!valid) return false;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if ((resources[entry[0]] ?? 0) < entry[1]) return false;
  }
  return true;
}

const TOOLTIP_WIDTH = 280;
const TOOLTIP_PADDING = 12;
const TOOLTIP_GAP_FROM_PANEL = 8;

// Player-facing summary of terrainOutput rules; never used to decide placement.
const SITING_BONUS_HINTS: Readonly<Record<string, string>> = {
  bld_woodcutter: '选址加成：占地含林地，\n或覆盖、紧邻有存量的林木点。',
  bld_quarry: '选址加成：占地含丘陵，\n或覆盖、紧邻有存量的石脉。',
};

export class BuildPanel {
  private readonly scene: Phaser.Scene;
  private readonly store: GameStore;
  private readonly buildMode: BuildMode;
  private container: Phaser.GameObjects.Container;
  private bgGfx: Phaser.GameObjects.Graphics;
  private titleText: Phaser.GameObjects.Text;
  private rows: ButtonRow[] = [];
  private visibleRows: ButtonRow[] = [];
  private unlockRev = 0;
  private cachedUnlockRev = -1;
  private cachedUnlockGrade = -1;
  private cachedUnlockPolicies?: ReadonlySet<string>;
  private cachedUnlockDecrees?: ReadonlySet<string>;
  private cachedUnlockBuildingsLen = -1;
  private lastAffordResources: Readonly<Partial<Record<ResourceId, number>>> | null = null;
  private lastAffordSelected: BuildingDef | null = null;
  private lastAffordBlueprint = false;
  private lastAffordLabor = -1;
  private offBuildModeChange: () => void;

  // v0.9 折叠/展开（用户原话「如果非要重合，加折叠展开按钮」）
  // 折叠态下面板缩成 28px 竖条 + 中央 toggle 按钮 + 竖向"建\n造"标题
  private collapseBg: Phaser.GameObjects.Graphics;
  private collapseLabel: Phaser.GameObjects.Text;
  private collapseZone: Phaser.GameObjects.Zone;
  private rowsFadeTween: Phaser.Tweens.Tween | null = null;
  // 拆除工具 toggle（Anno 式：激活后点建筑即拆，不用先点开建筑）
  private demolishGfx!: Phaser.GameObjects.Graphics;
  private demolishLabel!: Phaser.GameObjects.Text;
  private demolishZone!: Phaser.GameObjects.Zone;
  private demolishRect: { x: number; y: number; w: number; h: number } | null = null;

  private extraTools: Array<{ kind: 'blueprint' | 'relocate' | 'commit' | 'dirt' | 'stone' | 'erase'; label: Phaser.GameObjects.Text; zone: Phaser.GameObjects.Zone }> = [];
  private shortcutText!: Phaser.GameObjects.Text;
  private roadUndoLabel: Phaser.GameObjects.Text;
  private roadUndoZone: Phaser.GameObjects.Zone;
  private roadLayout = false;
  private roadPreview: RoadBatchPreview | null = null;

  // v0.9 滚动（用户原话「建造和朝堂还有超出页面范围的，可以如果太多了可以上下滑动」）
  // 用一个 GeometryMask 矩形把 row 区域裁出来，row 的 y 加上 -rowsScrollY 即得到滚动效果。
  // wheel 命中区域 = rowsAreaRect；超出范围 clamp，避免把 row 滚到看不见。
  private rowsMaskGfx: Phaser.GameObjects.Graphics | null = null;
  private rowsMask: Phaser.Display.Masks.GeometryMask | null = null;
  private rowsAreaRect: { x: number; y: number; w: number; h: number } | null = null;
  private rowsScrollY = 0;
  /** 滚动条提示（窄金色条，仅 contentH > visibleH 时显示） */
  private scrollbarGfx: Phaser.GameObjects.Graphics | null = null;

  // J-1 修缺陷 #7：建筑无说明 → 鼠标悬停时显示 tooltip
  // 写在独立 container 而不是 panel container，避免被裁剪/盖住
  private tooltipContainer: Phaser.GameObjects.Container;
  private tooltipBg: Phaser.GameObjects.Graphics;
  private tooltipNameText: Phaser.GameObjects.Text;
  private tooltipDescText: Phaser.GameObjects.Text;
  private tooltipFlavorText: Phaser.GameObjects.Text;
  private hoveredDef: BuildingDef | null = null;
  private hoveredBatch: Phaser.GameObjects.Zone | null = null;
  private cancelBatchPress?: () => void;
  private batchPreviewQueued = false;

  private onResources = (): void => {
    if (this.store.committingBlueprints) return;
    this.refreshAffordance();
    if (this.hoveredBatch && !this.batchPreviewQueued) {
      // Several inventory updates can land in one production tick.
      this.batchPreviewQueued = true;
      queueMicrotask(() => {
        this.batchPreviewQueued = false;
        if (this.hoveredBatch) this.showBatchPreview(this.hoveredBatch);
      });
    }
    if (this.hoveredDef === null) return;
    const row = this.rows.find(({ def }) => def === this.hoveredDef);
    if (row) this.showTooltip(row.def, row.zone);
  };
  // 分阶段：建成建筑 / 采纳国策可能解锁新建筑 → 重排显示（layout 末尾会调 refreshAffordance）。
  private onUnlock = (): void => {
    this.unlockRev++;
    this.lastAffordResources = null;
    if (!this.store.committingBlueprints) this.layout();
  };
  private onReplaced = (): void => {
    this.unlockRev++;
    this.lastAffordResources = null;
    this.hideBatchPreview();
    if (this.hoveredDef) this.hideTooltip(this.hoveredDef);
    // 读档可能换了折叠态，重排
    this.layout();
  };
  private onPanelCollapsed = (...args: unknown[]): void => {
    const payload = args[0] as { side: 'left' | 'right'; collapsed: boolean } | undefined;
    if (!payload || payload.side !== 'left') return;
    // 折叠时立刻隐藏 row（视觉上面板瞬间收窄），展开时 row 用 alpha 淡入
    if (!payload.collapsed) this.beginExpandFade();
    this.layout();
  };

  constructor(scene: Phaser.Scene, store: GameStore, buildMode: BuildMode) {
    this.scene = scene;
    this.store = store;
    this.buildMode = buildMode;
    this.container = scene.add.container(0, 0).setScrollFactor(0).setDepth(1000);

    this.bgGfx = scene.add.graphics();
    this.container.add(this.bgGfx);

    this.titleText = scene.add.text(0, 0, '建造', {
      ...FONTS.panelHeading,
      color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.titleText);

    // v0.9：折叠/展开 toggle 按钮（左面板：◀ 折叠/▶ 展开）
    this.collapseBg = scene.add.graphics();
    this.collapseLabel = scene.add.text(0, 0, '◀', {
      ...FONTS.body,
      color: '#F5ECD7',
      fontStyle: 'bold',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0.5);
    this.collapseZone = scene.add.zone(0, 0, 22, 22).setOrigin(0, 0)
      .setInteractive({ useHandCursor: true });
    this.collapseZone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (pointer?.button > 0) return;
      const cur = this.store.getPanelCollapsed('left');
      this.store.setPanelCollapsed('left', !cur);
    });
    this.container.add([this.collapseBg, this.collapseLabel, this.collapseZone]);

    // 拆除工具 toggle 按钮（标题下、列表上方一行）
    this.demolishGfx = scene.add.graphics();
    this.demolishLabel = scene.add.text(0, 0, '拆除工具', {
      ...FONTS.body,
      color: COLORS_HEX.LACQUER_ALERT,
      fontSize: '14px',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0.5);
    this.demolishZone = scene.add.zone(0, 0, 10, 10).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    this.demolishZone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (pointer?.button > 0) return;
      if (this.buildMode.isDemolish()) this.buildMode.cancel();
      else this.buildMode.enterDemolish();
    });
    this.container.add([this.demolishGfx, this.demolishLabel, this.demolishZone]);

    for (const kind of ['blueprint', 'relocate', 'commit', 'dirt', 'stone', 'erase'] as const) {
      const label = scene.add.text(0, 0, '', { ...FONTS.body, fontSize: '14px', color: COLORS_HEX.GOLD });
      const zone = scene.add.zone(0, 0, 10, 26).setOrigin(0, 0).setInteractive({ useHandCursor: true });
      if (kind === 'commit') {
        this.cancelBatchPress = bindPanelClick(zone, () => {
          if (this.store.hasPauseHolders() || !this.store.getBuildings().some(b => b.status === 'blueprint')) return;
          const result = this.store.commitAllBlueprints();
          registryGet(this.scene.registry, REGISTRY_KEYS.toast)?.show?.(`已动工${result.committed}处，暂缓${result.skipped}处`, 'info');
        });
        zone.on('pointerover', () => this.showBatchPreview(zone));
        zone.on('pointerout', () => this.hideBatchPreview());
      } else zone.on('pointerdown', (pointer: Phaser.Input.Pointer, _x: unknown, _y: unknown, event?: Phaser.Types.Input.EventData) => {
        if (pointer?.button > 0) return;
        event?.stopPropagation();
        if (kind === 'blueprint') this.buildMode.setBlueprint(!this.buildMode.isBlueprint());
        else if (kind === 'relocate') {
          if (this.buildMode.isRelocating()) this.buildMode.cancel();
          else this.buildMode.enterRelocate();
        } else if (kind === 'dirt' || kind === 'stone' || kind === 'erase') {
          const type = kind === 'dirt' ? 1 : kind === 'stone' ? 2 : 0;
          if (this.buildMode.getRoadType() === type) this.buildMode.cancel();
          else if (type === 0) this.buildMode.enterEraseRoad();
          else this.buildMode.enterRoad(type);
        }
      });
      this.container.add([label, zone]);
      this.extraTools.push({ kind, label, zone });
    }
    this.shortcutText = scene.add.text(0, 0, 'Q 取样 · Shift 连建\n右键 / ESC 退出', {
      ...FONTS.small, fontSize: '14px', color: COLORS_HEX.PAPER_DIM,
    });
    this.container.add(this.shortcutText);
    this.roadUndoLabel = scene.add.text(0, 0, '', { ...FONTS.body, fontSize: '14px', color: COLORS_HEX.GOLD });
    this.roadUndoZone = scene.add.zone(0, 0, UI.buildPanelWidth - 16, 26).setOrigin(0, 0);
    bindPanelClick(this.roadUndoZone, () => this.undoRoad());
    this.container.add([this.roadUndoLabel, this.roadUndoZone]);

    // v0.9 滚动：创建 row 区域的 GeometryMask（layout 时刷新矩形位置/大小）
    this.rowsMaskGfx = scene.add.graphics().setVisible(false);
    this.rowsMask = this.rowsMaskGfx.createGeometryMask();
    this.scrollbarGfx = scene.add.graphics();
    this.container.add(this.scrollbarGfx);

    // J-1 缺陷 #7：tooltip container（独立 depth=1100 显示在 panel 之上、模态之下）
    this.tooltipContainer = scene.add.container(0, 0).setScrollFactor(0).setDepth(1100);
    this.tooltipContainer.setVisible(false);
    this.tooltipBg = scene.add.graphics();
    this.tooltipNameText = scene.add.text(0, 0, '', {
      ...FONTS.body,
      color: '#C9A84C',
      fontStyle: 'bold',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.tooltipDescText = scene.add.text(0, 0, '', {
      ...FONTS.small,
      color: '#F5ECD7',
      wordWrap: { width: TOOLTIP_WIDTH - TOOLTIP_PADDING * 2 },
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.tooltipFlavorText = scene.add.text(0, 0, '', {
      ...FONTS.small,
      color: '#E6DCC3',
      fontStyle: 'italic',
      wordWrap: { width: TOOLTIP_WIDTH - TOOLTIP_PADDING * 2 },
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.tooltipContainer.add([
      this.tooltipBg,
      this.tooltipNameText,
      this.tooltipDescText,
      this.tooltipFlavorText,
    ]);

    this.buildRows();
    this.layout();

    store.on(STATE_EVENTS.RESOURCES_CHANGED, this.onResources);
    store.on(STATE_EVENTS.BUILDING_COMPLETED, this.onUnlock);
    store.on(STATE_EVENTS.POLICY_ADOPTED, this.onUnlock);
    store.on(STATE_EVENTS.BUILDING_REMOVED, this.onUnlock);
    store.on(STATE_EVENTS.GRADE_CHANGED, this.onUnlock);
    store.on(STATE_EVENTS.BLUEPRINT_PLACED, this.onUnlock);
    store.on(STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, this.onUnlock);
    store.on(STATE_EVENTS.BUILDING_PLACED, this.onUnlock);
    store.on(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    store.on(STATE_EVENTS.SETTLEMENT_SWITCHED, this.onReplaced);
    store.on(STATE_EVENTS.PANEL_COLLAPSED_CHANGED, this.onPanelCollapsed);
    store.on(STATE_EVENTS.ROAD_CHANGED, this.refreshRoadUndo);
    store.on(STATE_EVENTS.DAY_TICK, this.refreshRoadUndo);
    this.offBuildModeChange = buildMode.onChange(() => {
      this.roadPreview = null;
      if (this.roadLayout !== this.buildMode.isRoad()) { this.layout(); return; }
      this.refreshAffordance();
      this.refreshDemolishToggle();
      this.refreshExtraTools();
    });

    // v0.9 滚动：监听 wheel；命中 row 区域才滚（不影响其他面板）
    scene.input.on('wheel', this.onWheel, this);
  }

  private onWheel = (
    pointer: Phaser.Input.Pointer,
    _go: Phaser.GameObjects.GameObject[],
    _dx: number,
    dy: number,
  ): void => {
    if (!this.rowsAreaRect) return;
    if (this.store.getPanelCollapsed('left')) return;
    const r = this.rowsAreaRect;
    if (pointer.x < r.x || pointer.x > r.x + r.w) return;
    if (pointer.y < r.y || pointer.y > r.y + r.h) return;
    // 与 layout 的可见性口径一致（含 grade_locked 灰显行），否则滚动高度算少、灰行滚不到底。
    const unlock = this.store.getBuildingUnlockSnapshot?.() ?? ((def: BuildingDef) => this.store.getBuildingUnlockInfo(def));
    const visibleCount = this.rows.filter(row => unlock(row.def).state !== 'prereq_locked').length;
    const contentH = visibleCount * 48; // rowH + rowGap，按可见行数算
    const maxScroll = Math.max(0, contentH - r.h);
    if (maxScroll <= 0) return;
    const next = Math.max(0, Math.min(maxScroll, this.rowsScrollY + dy * 0.5));
    if (next === this.rowsScrollY) return;
    this.rowsScrollY = next;
    this.layout();
  };

  private beginExpandFade(): void {
    if (this.rowsFadeTween) { this.rowsFadeTween.stop(); this.rowsFadeTween = null; }
    // 立刻把 row alpha 拉低，layout 后再 tween 到 1（layout 会把 alpha 设回 1，这里覆盖一次）
    for (const r of this.rows) {
      r.bg.setAlpha(0);
      r.nameLabel.setAlpha(0);
      r.costLabel.setAlpha(0);
      r.thumb?.setAlpha(0);
      r.thumbAlpha = undefined;
    }
    this.rowsFadeTween = this.scene.tweens.add({
      targets: this.rows.flatMap(r => (r.thumb ? [r.bg, r.nameLabel, r.costLabel, r.thumb] : [r.bg, r.nameLabel, r.costLabel])),
      alpha: 1,
      duration: 180,
      ease: 'Cubic.easeOut',
      onComplete: () => {
        this.rowsFadeTween = null;
        // The fade raises every thumbnail to opacity 1. Restore dimmed rows.
        for (const r of this.rows) r.thumbAlpha = undefined;
        this.refreshAffordance(true);
      },
    });
  }

  private buildRows(): void {
    for (const def of BUILDINGS) {
      const bg = this.scene.add.graphics();
      const stage = def.tierName ?? `T${def.tier}`;
      const nameLabel = this.scene.add.text(0, 0, `${def.name} · ${stage}`, {
        ...FONTS.body,
        color: '#F5ECD7',
        fontStyle: 'bold',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const formattedCost = this.formatCost(def);
      const costLabel = this.scene.add.text(0, 0, formattedCost, {
        ...FONTS.small,
        color: '#E6DCC3',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const zone = this.scene.add.zone(0, 0, UI.buildPanelWidth - 16, 44).setOrigin(0, 0).setInteractive({ useHandCursor: true });
      const cancelPress = bindPanelClick(zone, () => this.onRowClick(def));
      // J-1 缺陷 #7：hover 进入显示 tooltip，pointerout 隐藏
      zone.on('pointerover', () => this.showTooltip(def, zone));
      zone.on('pointerout', () => {
        cancelPress();
        this.hideTooltip(def);
      });
      // 建筑缩略图（纪元式图标）：有贴图才建；缺图则 null（行只显文字）
      let thumb: Phaser.GameObjects.Image | null = null;
      if (this.scene.textures.exists(def.assetKey)) {
        thumb = this.scene.add.image(0, 0, def.assetKey).setOrigin(0, 0.5);
        this.container.add(thumb);
        if (this.rowsMask) thumb.setMask(this.rowsMask);
      }
      this.container.add([bg, nameLabel, costLabel, zone]);
      // v0.9 滚动：把 row 的渲染层（bg + 两个 text）挂到 mask；zone 不可见无需 mask
      if (this.rowsMask) {
        bg.setMask(this.rowsMask);
        nameLabel.setMask(this.rowsMask);
        costLabel.setMask(this.rowsMask);
      }
      const materialEntries: [ResourceId, number][] = [];
      let materialsValid = true;
      for (const id of RESOURCE_IDS) {
        if (id === 'people') continue;
        const required = def.cost[id] ?? 0;
        if (!Number.isFinite(required) || required < 0) {
          materialsValid = false;
        } else if (required > 0) {
          materialEntries.push([id, required]);
        }
      }
      this.rows.push({
        def,
        materialEntries,
        materialsValid,
        laborCost: def.cost.people ?? 0,
        formattedCost,
        inViewport: false,
        cancelPress,
        bg,
        nameLabel,
        costLabel,
        zone,
        thumb,
      });
    }
  }

  private showTooltip(def: BuildingDef, zone: Phaser.GameObjects.Zone): void {
    this.hideBatchPreview();
    this.hoveredDef = def;
    // 内容
    const stageLabel = def.tierName ? `${def.tierName}（T${def.tier}）` : `T${def.tier}`;
    this.tooltipNameText.setText(`${def.name}　·　${stageLabel}　·　${def.category}`);
    const lines: string[] = [];
    lines.push(def.descPlain);
    const siting = SITING_BONUS_HINTS[def.id] ?? requiredSitingHint(def.id);
    if (siting) lines.push(siting);
    lines.push('');
    lines.push(`造价：${this.formatCost(def)}`);
    const unlock = this.store.getBuildingUnlockInfo(def);
    if (unlock.state === 'grade_locked') {
      const parents = BUILDINGS.filter(b => b.upgradesTo?.includes(def.id)).map(b => b.name);
      const via = parents.length > 0 ? `（也可在地图点已建${parents.join('或')}提前升级）` : '';
      lines.push(`${unlock.reason}${via}`);
    } else if (unlock.state === 'buildable') {
      const gaps: string[] = [];
      const local: BuildingDef['cost'] = {};
      const treasury: BuildingDef['cost'] = {};
      for (const id of RESOURCE_IDS) {
        if (id === 'people' || !def.cost[id]) continue;
        const split = this.store.getConstructionSplit(id, def.cost[id]);
        if (split.local) local[id] = split.local;
        if (split.treasury) treasury[id] = split.treasury;
        if (split.missing > 0) gaps.push(`${RESOURCE_LABEL[id]} ${split.missing.toLocaleString('zh-CN', { maximumSignificantDigits: 6 })}`);
      }
      if (this.store.getActiveSettlementId() !== 'capital') {
        if (Object.keys(local).length) lines.push(`本邑先供 ${materialList(local)}`);
        if (Object.keys(treasury).length) lines.push(`王都可补 ${materialList(treasury)}`);
      }
      const idleShortfall = (def.cost.people ?? 0) - this.store.getIdleLabor();
      if (idleShortfall > 0) gaps.push(`闲置劳力 ${idleShortfall}`);
      if (gaps.length > 0) lines.push(`还缺：${gaps.join('、')}`);
    }
    if (def.upgradeRequires.length > 0) {
      lines.push(`需先：${def.upgradeRequires.join('、')}`);
    }
    if (def.constructionTime > 0) {
      lines.push(`工期：${def.constructionTime} 日`);
    }
    if (def.output.length > 0) {
      const labelMap = RESOURCE_LABEL;
      const out = def.output.map((o) => `${labelMap[o.resource] ?? o.resource}+${o.perDay}/日`).join('、');
      lines.push(`产出：${out}`);
    }
    if (def.upkeep && Object.keys(def.upkeep).length > 0) {
      const labelMap = RESOURCE_LABEL;
      const up = Object.entries(def.upkeep)
        .filter(([, v]) => v && v > 0)
        .map(([k, v]) => `${labelMap[k as keyof typeof labelMap] ?? k}${v}/日`).join('、');
      if (up) lines.push(`维护：${up}`);
    }
    const ingredients = RESOURCE_IDS.flatMap(id => {
      const amount = def.consumes?.[id] ?? 0;
      return amount > 0 ? [`${RESOURCE_LABEL[id]}${amount}/日`] : [];
    });
    if (ingredients.length > 0) lines.push(`原料：${ingredients.join('、')}`);
    const forecast = this.forecastBuildingRates(def);
    if (forecast.length > 0) {
      lines.push('加建一座后的日净（粗算）：', forecast.join('、'), '只加基础产耗，不算新增加成或人口变化。');
    }
    this.tooltipDescText.setText(lines.join('\n'));
    this.tooltipFlavorText.setText(def.description ? `「${def.description}」` : '');
    this.positionTooltip(zone);
  }

  private showBatchPreview(zone: Phaser.GameObjects.Zone): void {
    if (this.store.getPanelCollapsed('left')) return;
    const plan = this.store.previewBlueprintBatch();
    if (!plan.committed && !plan.skipped) return this.hideBatchPreview();
    this.hoveredDef = null;
    this.hoveredBatch = zone;
    this.tooltipNameText.setText(`可动工 ${plan.committed} 处 · 暂缓 ${plan.skipped} 处`);
    const lines = ['按本邑放置顺序，跳过暂不能建的蓝图。'];
    const describe = (cost: BuildingDef['cost']) => RESOURCE_IDS.flatMap(id => {
      const amount = cost[id] ?? 0;
      return amount > 0 ? [`${RESOURCE_LABEL[id]}${amount.toLocaleString('zh-CN', { maximumSignificantDigits: 6 })}`] : [];
    });
    const local = describe(plan.local);
    const treasury = describe(plan.treasury);
    if (local.length) lines.push(`本邑出料 ${local.join(' · ')}`);
    if (treasury.length) lines.push(`王都出料 ${treasury.join(' · ')}`);
    if (plan.labor) lines.push(`占用闲置劳力 ${plan.labor} 人`);
    if (plan.locked) lines.push(`${plan.locked} 处尚未解锁`);
    if (plan.invalid) lines.push(`${plan.invalid} 处需检查选址或蓝图`);
    if (plan.shortfall) {
      const missing = describe(plan.shortfall.materials);
      if (plan.shortfall.labor) missing.push(`闲置劳力 ${plan.shortfall.labor} 人`);
      lines.push(`再建一处${plan.shortfall.name}还缺 ${missing.join(' · ')}`);
    }
    this.tooltipDescText.setText(lines.join('\n'));
    this.tooltipFlavorText.setText(plan.committed ? '左键动工，暂缓的蓝图会保留。' : '暂不扣料，所有蓝图都将保留。');
    this.positionTooltip(zone);
  }

  private hideBatchPreview(): void {
    this.cancelBatchPress?.();
    if (!this.hoveredBatch) return;
    this.hoveredBatch = null;
    this.tooltipContainer.setVisible(false);
  }

  private positionTooltip(zone: Phaser.GameObjects.Zone): void {
    // 位置：右贴 panel，纵向跟随 hovered row
    const panelRight = 8 + UI.buildPanelWidth;
    const tipX = panelRight + TOOLTIP_GAP_FROM_PANEL;

    const padInner = TOOLTIP_PADDING;
    const nameH = this.tooltipNameText.height;
    const descH = this.tooltipDescText.height;
    const flavorH = this.tooltipFlavorText.height;
    const blockH = padInner + nameH + 6 + descH + (flavorH > 0 ? 8 + flavorH : 0) + padInner;

    // 纵向：尝试与 row 顶对齐；超过窗口底则上挪
    let tipY = zone.y;
    const sceneH = this.scene.scale.height;
    if (tipY + blockH > sceneH - 8) {
      tipY = Math.max(8, sceneH - 8 - blockH);
    }
    if (tipY < 8) tipY = 8;

    // 画 tooltip 背景（木色 + 金边）
    this.tooltipBg.clear();
    this.tooltipBg.fillStyle(COLORS.WOOD, 0.95);
    this.tooltipBg.fillRect(tipX, tipY, TOOLTIP_WIDTH, blockH);
    this.tooltipBg.lineStyle(2, COLORS.GOLD_DIM, 1);
    this.tooltipBg.strokeRect(tipX, tipY, TOOLTIP_WIDTH, blockH);
    this.tooltipBg.lineStyle(1, COLORS.GOLD, 0.6);
    this.tooltipBg.strokeRect(tipX + 3, tipY + 3, TOOLTIP_WIDTH - 6, blockH - 6);

    this.tooltipNameText.setPosition(tipX + padInner, tipY + padInner);
    this.tooltipDescText.setPosition(tipX + padInner, tipY + padInner + nameH + 6);
    this.tooltipFlavorText.setPosition(
      tipX + padInner,
      tipY + padInner + nameH + 6 + descH + 8,
    );

    this.tooltipContainer.setVisible(true);
  }

  private forecastBuildingRates(def: BuildingDef): string[] {
    // 只在查看建筑时快照；这不是模拟放置，不会消耗库存、分配劳力或推进时间。
    const rates = this.store.getDailyRates();
    const signed = (amount: number): string => {
      const text = formatRate(amount);
      return amount > 0 && text !== '0' ? '+' + text : text;
    };
    return RESOURCE_IDS.flatMap(id => {
      if (id === 'people') return [];
      const out = def.output.reduce((sum, item) => item.resource === id ? sum + item.perDay : sum, 0);
      const delta = out - (def.upkeep[id] ?? 0) - (def.consumes?.[id] ?? 0);
      if (delta === 0) return [];
      const before = rates[id]?.net ?? 0;
      return [`${RESOURCE_LABEL[id]} ${signed(before)}→${signed(before + delta)}`];
    });
  }

  private hideTooltip(def: BuildingDef): void {
    if (this.hoveredDef === def) {
      this.hoveredDef = null;
      this.tooltipContainer.setVisible(false);
    }
  }

  private formatCost(def: BuildingDef): string {
    const parts: string[] = [];
    const labelMap = RESOURCE_LABEL;
    for (const [k, v] of Object.entries(def.cost)) {
      if (k === 'people') continue; // 民不消耗，下面单独显示"占劳"
      if (v && v > 0) parts.push(`${labelMap[k as keyof typeof labelMap] ?? k}${v}`);
    }
    const laborN = def.cost.people ?? 0;
    if (laborN > 0) parts.push(`占劳${laborN}`); // 占用劳力（借用，非消耗）
    return parts.length > 0 ? parts.join(' · ') : '免费';
  }

  layout(): void {
    // 窗口缩放时若 tooltip 正在显示，先隐藏（位置可能失效，下次 hover 会重算）
    if (this.tooltipContainer.visible) {
      this.tooltipContainer.setVisible(false);
      this.hoveredDef = null;
    }

    const collapsed = this.store.getPanelCollapsed('left');
    const w = collapsed ? PANEL_COLLAPSED_WIDTH : UI.buildPanelWidth;
    const top = UI.topbarHeight + UI.toolbarHeight + UI.settlementbarHeight + (this.store.getMode() === 'story' ? UI.storybarHeight : 0) + 8; // 2026-06-19：让出主功能工具栏一行
    const x = 8;
    const h = this.scene.scale.height - top - 8;

    this.bgGfx.clear();
    // 折叠态用更简化的边框（双线无角铜，宽度太窄塞不下铆钉链）；展开态保持完整装饰
    if (collapsed) {
      this.bgGfx.fillStyle(COLORS.WOOD, 0.95);
      this.bgGfx.fillRect(x, top, w, h);
      this.bgGfx.lineStyle(2, COLORS.GOLD_DIM, 1);
      this.bgGfx.strokeRect(x, top, w, h);
      this.bgGfx.lineStyle(1, COLORS.GOLD, 0.6);
      this.bgGfx.strokeRect(x + 2, top + 2, w - 4, h - 4);
    } else {
      drawDecorativePanelFrame(this.bgGfx, x, top, w, h, 'right');
    }

    // 标题：展开 = 横排「建造」左上角；折叠 = 居中竖排（'建\n造'）
    if (collapsed) {
      this.titleText.setText('建\n造');
      this.titleText.setOrigin(0.5, 0);
      this.titleText.setPosition(x + w / 2, top + 36);
      this.titleText.setLineSpacing(2);
    } else {
      this.titleText.setText('建造');
      this.titleText.setOrigin(0, 0);
      this.titleText.setPosition(x + 12, top + 10);
      this.titleText.setLineSpacing(0);
    }

    // 折叠/展开按钮位置：
    //   展开态 → 顶部右上角（不挡 row）
    //   折叠态 → 顶部居中（28px 窄条里只能居中）
    const btnSize = 22;
    const btnX = collapsed
      ? x + Math.floor((w - btnSize) / 2)
      : x + w - btnSize - 8;
    const btnY = top + 8;
    this.collapseZone.setPosition(btnX, btnY).setSize(btnSize, btnSize);
    this.collapseBg.clear();
    this.collapseBg.fillStyle(COLORS.GOLD_DIM, 0.85);
    this.collapseBg.fillRect(btnX, btnY, btnSize, btnSize);
    this.collapseBg.lineStyle(1, COLORS.GOLD, 1);
    this.collapseBg.strokeRect(btnX, btnY, btnSize, btnSize);
    this.collapseLabel.setText(collapsed ? '▶' : '◀');
    this.collapseLabel.setPosition(btnX + btnSize / 2, btnY + btnSize / 2);

    // 拆除工具按钮（展开态：标题下方一行；折叠态隐藏）
    const DEMOLISH_H = 26;
    if (collapsed) {
      this.demolishGfx.setVisible(false);
      this.demolishLabel.setVisible(false);
      this.demolishZone.setVisible(false);
      this.demolishRect = null;
    } else {
      const dy = top + 40;
      const dx = x + 8;
      const dw = w - 16;
      this.demolishRect = { x: dx, y: dy, w: dw, h: DEMOLISH_H };
      this.demolishZone.setPosition(dx, dy).setSize(dw, DEMOLISH_H).setVisible(true);
      this.demolishLabel.setPosition(dx + dw / 2, dy + DEMOLISH_H / 2).setVisible(true);
      this.demolishGfx.setVisible(true);
      this.refreshDemolishToggle();
    }

    // v0.9 滚动：定义 row 可视区域（标题+工具按钮下方到面板底部 - 8 边距）
    this.extraTools.forEach((tool, i) => {
      const road = i >= 3;
      const tx = road ? x + 8 + (i - 3) * (w - 16) / 3 : x + 8;
      const ty = top + 70 + Math.min(i, 3) * 28;
      tool.label.setPosition(tx + 4, ty + 2).setVisible(!collapsed);
      tool.zone.setPosition(tx, ty).setSize(road ? (w - 16) / 3 : w - 16, 26).setVisible(!collapsed);
    });
    this.roadLayout = this.buildMode.isRoad();
    const roadSpace = this.roadLayout ? 28 : 0;
    this.roadUndoLabel.setPosition(x + 12, top + 186).setVisible(!collapsed && this.roadLayout);
    this.roadUndoZone.setPosition(x + 8, top + 184).setVisible(!collapsed && this.roadLayout);
    this.shortcutText.setPosition(x + 12, top + 186 + roadSpace).setVisible(!collapsed);
    this.refreshExtraTools();
    const rowsAreaTop = top + 228 + roadSpace;
    const rowsAreaBottom = top + h - 8;
    const rowsAreaH = Math.max(0, rowsAreaBottom - rowsAreaTop);
    this.rowsAreaRect = collapsed ? null : { x: x + 8, y: rowsAreaTop, w: w - 16, h: rowsAreaH };

    // 重画 mask 矩形
    if (this.rowsMaskGfx && !collapsed) {
      this.rowsMaskGfx.clear();
      this.rowsMaskGfx.fillStyle(MASK_FILL_WHITE, 1);
      this.rowsMaskGfx.fillRect(x + 8, rowsAreaTop, w - 16, rowsAreaH);
    } else if (this.rowsMaskGfx) {
      this.rowsMaskGfx.clear();
    }

    // clamp scroll：内容比可视区短就归零，避免折叠/缩放导致 row 被滚到看不见
    const rowH = 44;
    const rowGap = 4;
    // 显示"可建 + 仅差国格(灰显提示)"，只隐藏前置未满足的（prereq_locked）。
    const unlock = this.store.getBuildingUnlockSnapshot();
    const availability = new Map(this.rows.map(({ def }) => [def, unlock(def)] as const));
    const visibleRowCount = this.rows.filter(row => availability.get(row.def)!.state !== 'prereq_locked').length;
    const contentH = visibleRowCount * (rowH + rowGap); // 按已解锁行数算，隐藏行不占滚动高度
    const maxScroll = Math.max(0, contentH - rowsAreaH);
    if (this.rowsScrollY > maxScroll) this.rowsScrollY = maxScroll;
    if (this.rowsScrollY < 0) this.rowsScrollY = 0;

    // 行：折叠时全部隐藏，展开时按 rowsScrollY 偏移
    this.lastAffordResources = null;
    this.visibleRows.length = 0;
    let cursorY = rowsAreaTop - this.rowsScrollY;
    for (const row of this.rows) {
      const info = availability.get(row.def)!;
      row.unlockInfo = info;
      // 分阶段：前置未满足的建筑隐藏且不占位；"仅差国格"的会灰显（见 refreshAffordance）。
      if (collapsed || info.state === 'prereq_locked') {
        row.cancelPress();
        row.inViewport = false;
        row.bg.setVisible(false);
        row.nameLabel.setVisible(false);
        row.costLabel.setVisible(false);
        row.zone.setVisible(false);
        row.thumb?.setVisible(false);
      } else {
        // Completely hidden rows have no drawable background or hit area.
        // The mask and clipped hit box still handle partially visible rows.
        row.inViewport = cursorY + rowH > rowsAreaTop && cursorY < rowsAreaBottom;
        if (row.inViewport) this.visibleRows.push(row);
        const ICON = 34;
        const textX = row.thumb ? x + 12 + ICON + 6 : x + 16;
        if (row.thumb) {
          const nw = (row.thumb.width as number) || ICON;
          const nh = (row.thumb.height as number) || ICON;
          row.thumb.setScale(ICON / Math.max(nw, nh)); // 等比缩进 ICON 见方
          row.thumb.setPosition(x + 12, cursorY + rowH / 2).setVisible(row.inViewport);
        }
        row.bg.setVisible(row.inViewport);
        row.nameLabel.setVisible(row.inViewport);
        row.costLabel.setVisible(row.inViewport);
        // Graphics masks do not clip input: trim each zone to the rows viewport.
        const hitTop = Math.max(cursorY, rowsAreaTop);
        const hitBottom = Math.min(cursorY + rowH, rowsAreaBottom);
        const hitHeight = Math.max(0, hitBottom - hitTop);
        if (!row.inViewport || row.zone.x !== x + 8 || row.zone.y !== hitTop || row.zone.width !== w - 16 || row.zone.height !== hitHeight) {
          row.cancelPress();
        }
        row.zone.setPosition(x + 8, hitTop).setSize(w - 16, hitHeight);
        row.nameLabel.setPosition(textX, cursorY + 6);
        row.costLabel.setPosition(textX, cursorY + 24);
        row.zone.setVisible(row.inViewport);
        cursorY += rowH + rowGap;
      }
    }

    // 滚动条提示：右侧 4px 金色条，仅 contentH > visibleH 时显示
    if (this.scrollbarGfx) {
      this.scrollbarGfx.clear();
      if (!collapsed && maxScroll > 0) {
        const sbW = 4;
        const sbX = x + w - sbW - 4;
        const trackY = rowsAreaTop;
        const trackH = rowsAreaH;
        const thumbH = Math.max(24, Math.floor(trackH * (rowsAreaH / contentH)));
        const thumbY = trackY + Math.floor((this.rowsScrollY / maxScroll) * (trackH - thumbH));
        this.scrollbarGfx.fillStyle(COLORS.WOOD, 0.5);
        this.scrollbarGfx.fillRect(sbX, trackY, sbW, trackH);
        this.scrollbarGfx.fillStyle(COLORS.GOLD, 0.85);
        this.scrollbarGfx.fillRect(sbX, thumbY, sbW, thumbH);
      }
    }

    if (!collapsed) {
      this.cachedUnlockRev = this.unlockRev;
      this.cachedUnlockGrade = this.store.getGrade();
      this.cachedUnlockPolicies = this.store.getAdoptedPolicyIds();
      this.cachedUnlockDecrees = this.store.getCompletedDecreeIdSet();
      this.cachedUnlockBuildingsLen = this.store.getBuildings().length;
      this.refreshAffordance(true, availability);
    }
  }

  private onRowClick(def: BuildingDef): void {
    // 仅差国格的建筑不可选建，点了给提示（别让玩家以为没反应）。
    const info = this.store.getBuildingUnlockInfo(def);
    if (info.state === 'grade_locked') {
      const parents = BUILDINGS.filter(b => b.upgradesTo?.includes(def.id)).map(b => b.name);
      const via = parents.length > 0 ? `，或点已建${parents.join('或')}升级` : '';
      registryGet(this.scene.registry, REGISTRY_KEYS.toast)
        ?.show?.(`${def.name}：${info.reason}方可直建${via}`, 'info');
      return;
    }
    if (this.buildMode.getSelected() === def) {
      this.buildMode.cancel();
    } else {
      this.buildMode.select(def);
    }
  }

  /** 刷新拆除工具按钮视觉（激活=朱砂底，否则木底）。位置在 layout 里设。 */
  private refreshDemolishToggle(): void {
    if (!this.demolishRect) return;
    const r = this.demolishRect;
    const active = this.buildMode.isDemolish();
    this.demolishGfx.clear();
    this.demolishGfx.fillStyle(active ? COLORS.CINNABAR : COLORS.WOOD, active ? 0.9 : 0.85);
    this.demolishGfx.fillRect(r.x, r.y, r.w, r.h);
    this.demolishGfx.lineStyle(1.5, COLORS.CINNABAR, 1);
    this.demolishGfx.strokeRect(r.x, r.y, r.w, r.h);
    this.demolishLabel
      .setText(active ? '拆除中·认准高亮地块（ESC退）' : '拆除工具')
      .setColor(active ? '#F5ECD7' : COLORS_HEX.LACQUER_ALERT);
  }

  private refreshRoadUndo = (): void => {
    if (!this.roadLayout || this.store.getPanelCollapsed('left')) return;
    const undo = this.store.getRoadUndo();
    const kind = undo?.type === 2 ? '驰道' : undo?.type === 1 ? '里巷' : '拆路';
    const refund = undo?.stoneCost ? ` · 退${undo.stoneCost}石` : '';
    const label = undo ? `撤回${kind}${undo.changed}格${refund} · Ctrl+Z` : '空格可暂停 · 当日可撤回上一笔';
    if (this.roadUndoLabel.text === label) return;
    this.roadUndoLabel.setText(label).setColor(undo ? COLORS_HEX.GOLD : COLORS_HEX.PAPER_DIM);
    if (undo) this.roadUndoZone.setInteractive({ useHandCursor: true });
    else this.roadUndoZone.disableInteractive();
  };

  undoRoad(): void {
    if (!this.buildMode.isRoad() || this.store.hasPauseHolders()) return;
    const result = this.store.undoRoadBatch();
    const toast = registryGet(this.scene.registry, REGISTRY_KEYS.toast);
    if (result.ok) {
      const refund = result.refunded ? ` · 已按原出资退还${result.refunded}石` : '';
      toast?.show(`已撤回${result.changed}格道路${refund}`, 'info');
      return;
    }
    const reason = {
      expired: '本邑今日暂无可撤回的道路操作',
      storage: '原出资仓库空间不足，腾出石料仓位后可重试',
      blocked: '原路段已被占用，未撤回或退款',
    };
    toast?.show(reason[result.reason], 'error');
  }

  setRoadPreview(quote: RoadBatchPreview | null): void {
    this.roadPreview = quote;
    const hint = this.buildMode.isRoad() ? this.roadHint(quote) : 'Q 取样 · Shift 连建\n右键 / ESC 退出';
    if (this.shortcutText.text !== hint) this.shortcutText.setText(hint);
  }

  private roadHint(quote: RoadBatchPreview | null): string {
    if (!quote) return `从地图中央或仓廪、市集接路\n拖拽铺路 · 驰道每格耗石${STONE_ROAD_COST}`;
    if (!('stoneCost' in quote)) {
      const issue = { out_of_bounds: '超出地图', unbuildable_terrain: '地形不可铺路', overlap: '路段被建筑或蓝图占用', invalid_road: '道路类型无效' };
      return `${issue[quote.reason]}\n整段不施工 · 不扣石料`;
    }
    if (!quote.changed) return '没有需要调整的路格\n不扣石料 · 保留上次撤回';
    if (!quote.stoneCost) return this.buildMode.getRoadType() === 0
      ? `拆路 ${quote.changed} 格 · 不退石料\n当日可撤回本次拆路`
      : `里巷 ${quote.changed} 格 · 无需石料\n原有驰道保留`;
    const amount = (v: number) => v > 0 && v < .01 ? '<0.01' : String(+v.toFixed(2));
    const gap = quote.missing ? ` · 缺${amount(quote.missing)}` : '';
    const source = this.store.getActiveSettlementId() === 'capital'
      ? `王都${amount(quote.treasury)}` : `本邑${amount(quote.local)} · 王都${amount(quote.treasury)}`;
    return `驰道${quote.changed}格 · 耗石${quote.stoneCost}${gap}\n${source}${quote.missing ? ' · 暂缓' : ''}`;
  }

  private refreshExtraTools(): void {
    this.setRoadPreview(this.roadPreview);
    this.refreshRoadUndo();
    for (const tool of this.extraTools) {
      if (tool.kind === 'dirt' || tool.kind === 'stone' || tool.kind === 'erase') {
        const type = tool.kind === 'dirt' ? 1 : tool.kind === 'stone' ? 2 : 0;
        const active = this.buildMode.getRoadType() === type;
        tool.label.setText(`${active ? '◆' : '◇'}${type === 1 ? '里巷' : type === 2 ? '驰道' : '拆路'}`);
        tool.label.setColor(active ? COLORS_HEX.GOLD : COLORS_HEX.PAPER);
        continue;
      }
      const count = tool.kind === 'commit' ? this.store.getBuildings().reduce((n, b) => n + Number(b.status === 'blueprint'), 0) : 0;
      const active = tool.kind === 'blueprint' ? this.buildMode.isBlueprint()
        : tool.kind === 'relocate' ? this.buildMode.isRelocating() : false;
      tool.label.setText(tool.kind === 'blueprint' ? `${active ? '◆' : '◇'} 蓝图 · 不耗物料`
        : tool.kind === 'relocate' ? `${active ? '◆' : '◇'} 移建 · ${this.buildMode.getRelocateIndex() === null ? '先点建筑' : '点新址'}`
        : count ? `全部蓝图动工 · 本邑 ${count} 处` : '本邑暂无蓝图');
      const enabled = tool.kind !== 'commit' || count > 0;
      if (tool.kind === 'commit') {
        if (!enabled || this.store.getPanelCollapsed('left')) this.hideBatchPreview();
        else if (this.hoveredBatch) this.showBatchPreview(tool.zone);
      }
      tool.label.setColor(!enabled ? COLORS_HEX.ASH : active ? COLORS_HEX.GOLD : COLORS_HEX.PAPER);
      if (enabled) tool.zone.setInteractive({ useHandCursor: true });
      else tool.zone.disableInteractive();
    }
  }

  private refreshAffordance(reposition = false, availability?: ReadonlyMap<BuildingDef, ReturnType<GameStore['getBuildingUnlockInfo']>>): void {
    if (this.store.getPanelCollapsed('left')) return;
    const resources = this.store.getConstructionResources();
    const selected = this.buildMode.getSelected();
    const blueprint = this.buildMode.isBlueprint();
    const labor = this.store.getIdleLabor();

    let unlock: ((def: BuildingDef) => ReturnType<GameStore['getBuildingUnlockInfo']>) | null = null;
    if (availability) {
      unlock = (def: BuildingDef) => availability.get(def)!;
    } else {
      const storeUntampered =
        this.store.getBuildingUnlockInfo === GameStore.prototype.getBuildingUnlockInfo
        && this.store.getBuildingUnlockSnapshot === GameStore.prototype.getBuildingUnlockSnapshot;
      const grade = storeUntampered ? this.store.getGrade() : -1;
      const policies = storeUntampered ? this.store.getAdoptedPolicyIds() : undefined;
      const decrees = storeUntampered ? this.store.getCompletedDecreeIdSet() : undefined;
      const buildingsLen = storeUntampered ? this.store.getBuildings().length : -1;
      const cacheHit =
        storeUntampered
        && this.cachedUnlockRev === this.unlockRev
        && this.cachedUnlockGrade === grade
        && this.cachedUnlockPolicies === policies
        && this.cachedUnlockDecrees === decrees
        && this.cachedUnlockBuildingsLen === buildingsLen;
      if (!cacheHit) {
        unlock = this.store.getBuildingUnlockSnapshot();
        if (storeUntampered) {
          this.cachedUnlockRev = this.unlockRev;
          this.cachedUnlockGrade = grade;
          this.cachedUnlockPolicies = policies;
          this.cachedUnlockDecrees = decrees;
          this.cachedUnlockBuildingsLen = buildingsLen;
        }
      }
    }

    if (
      !reposition
      && !availability
      && unlock === null
      && this.lastAffordResources === resources
      && this.lastAffordSelected === selected
      && this.lastAffordBlueprint === blueprint
      && this.lastAffordLabor === labor
    ) {
      return;
    }

    const rows = this.visibleRows;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (!row.inViewport) continue;
      const info = unlock ? (row.unlockInfo = unlock(row.def)) : row.unlockInfo!;
      // 前置未满足：已在 layout 隐藏，跳过。
      if (info.state === 'prereq_locked') continue;
      // 仅差国格：灰显 + 显示"需晋X"，不可建（让玩家明白国策已生效、还差国格）。
      if (info.state === 'grade_locked') {
        if (row.costLabel.text !== info.reason) row.costLabel.setText(info.reason);
        if (row.appearance !== 'locked') {
          if (row.nameLabel.style?.color !== COLORS_HEX.LACQUER_MUTED) row.nameLabel.setColor(COLORS_HEX.LACQUER_MUTED);
          if (row.costLabel.style?.color !== '#C9A84C') row.costLabel.setColor('#C9A84C');
          row.appearance = 'locked';
        } else if (!reposition) continue;
        row.bg.clear();
        row.bg.fillStyle(COLORS.ASH, 0.4);
        row.bg.fillRect(row.zone.x, row.zone.y, row.zone.width, row.zone.height);
        row.bg.lineStyle(1, COLORS.GOLD_DIM, 0.5);
        row.bg.strokeRect(row.zone.x, row.zone.y, row.zone.width, row.zone.height);
        if (row.thumb && row.thumbAlpha !== 0.3) {
          row.thumb.setAlpha(0.3);
          row.thumbAlpha = 0.3;
        }
        continue;
      }
      // 占用制：可建 = 材料(除民)够 且 闲置劳力 ≥ 该建筑占用数。
      const affordable = blueprint || (labor >= row.laborCost && canAffordEntries(resources, row.materialEntries, row.materialsValid));
      const isSelected = selected === row.def;
      const appearance = isSelected ? 'selected' : affordable ? 'available' : 'short';
      // Phaser re-rasterizes a label even when setColor receives the same value.
      // Scrolling only needs new geometry, not new text textures.
      if (row.appearance !== appearance) {
        const nameColor = isSelected ? '#1A1410' : (affordable ? '#F5ECD7' : '#E6DCC3');
        const costColor = isSelected ? '#1A1410' : (affordable ? '#E6DCC3' : COLORS_HEX.LACQUER_MUTED);
        if (row.nameLabel.style?.color !== nameColor) row.nameLabel.setColor(nameColor);
        if (row.costLabel.style?.color !== costColor) row.costLabel.setColor(costColor);
        if (row.appearance === 'locked' && row.costLabel.text !== row.formattedCost) row.costLabel.setText(row.formattedCost);
        row.appearance = appearance;
      } else if (!reposition) continue;
      row.bg.clear();
      const fill = isSelected ? COLORS.GOLD : (affordable ? 0x3a2e23 : COLORS.ASH);
      const alpha = isSelected ? 0.95 : (affordable ? 0.85 : 0.5);
      row.bg.fillStyle(fill, alpha);
      row.bg.fillRect(row.zone.x, row.zone.y, row.zone.width, row.zone.height);
      row.bg.lineStyle(1, isSelected ? COLORS.GOLD : COLORS.GOLD_DIM, 1);
      row.bg.strokeRect(row.zone.x, row.zone.y, row.zone.width, row.zone.height);
      if (row.thumb) {
        const nextAlpha = isSelected || affordable ? 1 : 0.45;
        if (row.thumbAlpha !== nextAlpha) {
          row.thumb.setAlpha(nextAlpha); // 买不起的图标变暗
          row.thumbAlpha = nextAlpha;
        }
      }
    }
    this.lastAffordResources = Object.isFrozen(resources) ? resources : null;
    this.lastAffordSelected = selected;
    this.lastAffordBlueprint = blueprint;
    this.lastAffordLabor = labor;
  }

  destroy(): void {
    this.hideBatchPreview();
    this.store.off(STATE_EVENTS.RESOURCES_CHANGED, this.onResources);
    this.store.off(STATE_EVENTS.BUILDING_COMPLETED, this.onUnlock);
    this.store.off(STATE_EVENTS.POLICY_ADOPTED, this.onUnlock);
    this.store.off(STATE_EVENTS.BUILDING_REMOVED, this.onUnlock);
    this.store.off(STATE_EVENTS.GRADE_CHANGED, this.onUnlock);
    this.store.off(STATE_EVENTS.BLUEPRINT_PLACED, this.onUnlock);
    this.store.off(STATE_EVENTS.BLUEPRINT_BATCH_FINISHED, this.onUnlock);
    this.store.off(STATE_EVENTS.BUILDING_PLACED, this.onUnlock);
    this.store.off(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    this.store.off(STATE_EVENTS.SETTLEMENT_SWITCHED, this.onReplaced);
    this.store.off(STATE_EVENTS.PANEL_COLLAPSED_CHANGED, this.onPanelCollapsed);
    this.store.off(STATE_EVENTS.ROAD_CHANGED, this.refreshRoadUndo);
    this.store.off(STATE_EVENTS.DAY_TICK, this.refreshRoadUndo);
    this.scene.input.off('wheel', this.onWheel, this);
    if (this.rowsFadeTween) { this.rowsFadeTween.stop(); this.rowsFadeTween = null; }
    if (this.rowsMask) {
      this.rowsMask.destroy();
      this.rowsMask = null;
    }
    this.rowsMaskGfx?.destroy();
    this.rowsMaskGfx = null;
    this.offBuildModeChange();
    this.container.destroy(true);
    this.tooltipContainer.destroy(true);
  }
}
