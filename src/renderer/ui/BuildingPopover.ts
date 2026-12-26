import Phaser from 'phaser';
import type { BuildingInstance, BuildingDef } from '../data/schema';
import type { ResourceId } from '../data/resourceRegistry';
import { getBuildingDef } from '../data/buildingRegistry';
import { RESOURCE_LABEL as RES_LABEL } from './courtFormat';
import { GameStore, STATE_EVENTS } from '../state/gameStore';
import { computeAdjacencyMul } from '../state/productionSystem';
import { ROAD_STATUS_LABELS } from '../state/roadNetwork';
import { isAdvancedHousing, isHousing } from '../state/housingEvolution';
import { COLORS, COLORS_HEX, FONTS } from './palette';
import { drawDecorativePanelFrame } from './panelDecoration';
import { REGISTRY_KEYS, registryGet } from './registry';
import type { BuildMode } from '../state/buildMode';
import type { Toast } from './Toast';
import { bindPanelClick } from './panelClick';
import { describeCopperOutput, describeTinTransport, suppliesCapitalWithTin } from './copperSupplyStatus';
import { resourceCapFor } from '../state/domains/resourceDomain';
import type { Rect } from '../render/cameraMath';

/**
 * v0.9 Pillar 2.4：建筑升级 popover。
 *
 * 玩家点击地图上一栋已建建筑 → 弹出小卡片：
 *   - 标题：建筑名 + 当前 Tier
 *   - 描述：descPlain（一两行）
 *   - 升级行：若 def.upgradesTo 存在 → 「升级到 <名字>」按钮 + 资源/前置摘要
 *     - 资源够 + 前置满足 → 金边按钮，点击触发 store.upgradeBuilding
 *     - 资源不足或前置缺 → 灰按钮 + 下面给一行红字解释
 *   - 关闭：右上角 × 或 ESC 或点 popover 外
 *
 * 不重复 BuildPanel 的样式：用同一份 panelDecoration（双线 + 铜角 + 不画铆钉）。
 * 资源不够时按钮变灰但仍可点（点击给 toast，不闪烁）；前置未满足时按钮直接禁用。
 */


const POPOVER_PAD = 14;
const TITLE_H = 26;
const DESC_LINE_H = 18;
const BUTTON_H = 36;
const ROW_GAP = 8;
// The viewport bottom includes the floating zoom and pause controls.
const MAP_FOOTER_CLEARANCE = 68;
// GameScene sorts roofs by projected foot position and badges at 20000.
// The separate UIScene still draws its HUD and modal panels above this scene.
const DEPTH = 21000;


/** v1.0 #4：阶段名 fallback——若 def.tierName 缺，回退到「茅屋/瓦房/殿宇」三档 */
const TIER_FALLBACK: Record<number, string> = { 1: '茅屋', 2: '瓦房', 3: '殿宇' };
function tierStageName(def: BuildingDef): string {
  return def.tierName ?? TIER_FALLBACK[def.tier] ?? `T${def.tier}`;
}

export class BuildingPopover {
  private scene: Phaser.Scene;
  private store: GameStore;
  private toast: Toast | null;

  private container: Phaser.GameObjects.Container | null = null;
  private bg: Phaser.GameObjects.Graphics | null = null;
  private titleText: Phaser.GameObjects.Text | null = null;
  private descText: Phaser.GameObjects.Text | null = null;
  private hintText: Phaser.GameObjects.Text | null = null;
  private upgradeBtnZone: Phaser.GameObjects.Zone | null = null;
  private upgradeBtnGfx: Phaser.GameObjects.Graphics | null = null;
  private upgradeBtnLabel: Phaser.GameObjects.Text | null = null;
  private closeZone: Phaser.GameObjects.Zone | null = null;
  private closeText: Phaser.GameObjects.Text | null = null;

  private width = 280;
  private screenBounds: { x: number; y: number; height: number } | null = null;
  private currentInstance: BuildingInstance | null = null;
  private outsideClickHandler: ((p: Phaser.Input.Pointer) => void) | null = null;
  private escHandler: (() => void) | null = null;
  private upgradedListener: (...args: unknown[]) => void;
  private adjacencyTexts: Phaser.GameObjects.Text[] = [];
  private copperRows: Phaser.GameObjects.Text[] = [];
  private copperRefreshPending = false;
  private lastTinDeliveryDay: number | undefined;

  private readonly refreshCopperSoon = (): void => {
    if (!this.copperRows.length || this.copperRefreshPending) return;
    this.copperRefreshPending = true;
    queueMicrotask(() => {
      if (!this.copperRefreshPending) return;
      this.copperRefreshPending = false;
      this.refreshCopper();
    });
  };
  private readonly recordTinDelivery = (...args: unknown[]): void => {
    const delivery = args[0] as { to: string; cargo: { tin?: number } } | undefined;
    if (delivery?.to === 'capital' && (delivery.cargo.tin ?? 0) > 0) this.lastTinDeliveryDay = this.store.getCurrentDay();
    this.refreshCopperSoon();
  };
  private readonly resetTinDelivery = (): void => {
    this.lastTinDeliveryDay = undefined;
    if (this.copperRows.length) this.hide();
  };
  private readonly copperUpdates = [STATE_EVENTS.PRODUCTION_TICK, STATE_EVENTS.TRADE_ROUTE_CHANGED,
    STATE_EVENTS.TRADE_ROUTE_RAIDED, STATE_EVENTS.SETTLEMENT_UNLOCKED, STATE_EVENTS.RESOURCES_CHANGED] as const;

  constructor(scene: Phaser.Scene, store: GameStore, toast: Toast | null, private readonly buildMode?: BuildMode, private readonly onHide?: () => void) {
    this.scene = scene;
    this.store = store;
    this.toast = toast;
    this.upgradedListener = (...args: unknown[]): void => {
      const payload = args[0] as { instance?: BuildingInstance } | undefined;
      if (!payload?.instance) return;
      // 当前展示的建筑刚升级完 → 关闭，让玩家看到金边脉冲
      if (this.currentInstance && payload.instance === this.currentInstance) this.hide();
    };
    this.store.on(STATE_EVENTS.BUILDING_UPGRADED, this.upgradedListener);
    this.store.on(STATE_EVENTS.TRADE_ROUTE_DELIVERED, this.recordTinDelivery);
    this.store.on(STATE_EVENTS.STATE_REPLACED, this.resetTinDelivery);
    // 不再监听 RESOURCES_CHANGED 重绘：产出每 tick 变 → 每 tick hide+show 造成弹窗漂移+闪烁。
    // 弹窗改为开启时画一次快照；升级能否点在点击时由 upgradeBuilding 重新校验，不影响功能。
  }

  /** 是否正在显示（GameScene handlePointerDown 用来防误关） */
  isVisible(): boolean {
    return this.container !== null;
  }

  show(instance: BuildingInstance, anchorScreenX: number, anchorScreenY: number, viewport?: Rect): void {
    this.hide();
    const def = getBuildingDef(instance.defId);
    if (!def) return;
    this.currentInstance = instance;
    const copper = def.id === 'bld_smithy' && instance.status === 'working' && this.store.getActiveSettlementId() === 'capital';
    const tradePanel = copper ? registryGet(this.scene.registry, REGISTRY_KEYS.tradeRoutePanel) : undefined;
    const copperAction = !!tradePanel && this.store.getSettlements().some(town => town.id === 'mining_town' && town.unlocked);
    const copperHeight = copper ? 154 + (copperAction ? BUTTON_H + ROW_GAP : 0) : 0;
    this.width = Math.min(copper ? 384 : isHousing(def.id) ? 360 : 280, this.scene.scale.width - 16);

    // Use the actual text texture height. Phaser wraps at different positions
    // for mixed numbers and Chinese, especially in the narrower house cards.
    const description = copper ? '基础配方　锡 1 → 铜 3\n临采石场产铜提高 25%' : def.descPlain;
    this.descText = this.scene.add.text(POPOVER_PAD, POPOVER_PAD + TITLE_H + ROW_GAP, description, {
      ...FONTS.body,
      color: COLORS_HEX.PAPER,
      wordWrap: { width: this.width - POPOVER_PAD * 2, useAdvancedWrap: !copper },
    } as Phaser.Types.GameObjects.Text.TextStyle);
    const descHeight = Math.max(copper ? 2 * DESC_LINE_H : DESC_LINE_H, this.descText.height);
    // v1.0 #3：算当前激活的相邻加成（依次扫描 def.output 每种资源）
    const activeAdj = instance.status === 'blueprint' ? [] : this.computeActiveAdjacency(instance, def);
    const index = this.store.getBuildings().indexOf(instance);
    const housing = index >= 0 && instance.status === 'working' && isHousing(def.id)
      ? this.store.evaluateHousingUpgrade(index) : null;
    const housingTarget = housing?.targetId ? getBuildingDef(housing.targetId) : undefined;
    const housingRows = housingTarget && housing
      ? housing.requirements.map(row => ({ ...row, label: row.key === 'elegance' ? `局部${row.label}` : row.label }))
      : housing ? [{ label: `局部清雅　${this.store.getBuildingElegance(index)}`, met: true }] : [];
    const housingHeight = housingRows.length * DESC_LINE_H + (housing ? ROW_GAP : 0)
      + (housingTarget ? BUTTON_H + ROW_GAP : 0);
    const supply = instance.status === 'working' ? this.store.getProductionForecast().buildingDetails[index] : undefined;
    const supplyHint = !copper && supply && def.consumes ? (supply.inputSupplyRatio < 1
      ? `原料短缺：缺${RES_LABEL[supply.limitingResource!] ?? '料'}，供货 ${Math.round(supply.inputSupplyRatio * 100)}%`
      : '原料供货 100%') : '';
    const logistics = instance.status === 'working' ? this.store.getRoadNetwork().buildings[index] : undefined;
    const logisticsHint = logistics ? `物流：${ROAD_STATUS_LABELS[logistics.roadStatus]} · ${Math.round(logistics.logisticsFactor * 100)}%${logistics.distance === null ? '' : ` · 路距${logistics.distance.toFixed(1)}`}` : '';
    const actionCount = instance.status === 'blueprint' ? 2 : instance.status === 'working' && this.buildMode ? 1 : 0;
    const adjacencyRowH = activeAdj.length > 0 ? DESC_LINE_H * activeAdj.length + ROW_GAP : 0;
    // c1012-01 案a：数组化（旧标量归一兼容＝迁移例）
    const upgradeToList: string[] | undefined =
      def.upgradesTo == null ? undefined : Array.isArray(def.upgradesTo) ? def.upgradesTo : [def.upgradesTo];
    const buildingUpgradeId = upgradeToList?.find(id => !isAdvancedHousing(id));
    const buildingUpgrade = buildingUpgradeId ? getBuildingDef(buildingUpgradeId) : undefined;
    const hasUpgrade = instance.status !== 'blueprint' && !!buildingUpgrade;
    const upgradeRowH = hasUpgrade ? BUTTON_H + ROW_GAP : 0;
    const hintH = hasUpgrade ? DESC_LINE_H : 0;
    const totalH =
      POPOVER_PAD * 2 + TITLE_H + ROW_GAP + descHeight + adjacencyRowH + ROW_GAP + upgradeRowH + hintH + actionCount * (BUTTON_H + ROW_GAP) + (supplyHint ? DESC_LINE_H + ROW_GAP : 0) + (logisticsHint ? DESC_LINE_H + ROW_GAP : 0) + housingHeight + copperHeight;

    // 锚到点击位置上方；越界则贴边
    const { px, py } = this.computePos(anchorScreenX, anchorScreenY, totalH, copper, viewport);

    const camera = this.scene.cameras?.main;
    const zoom = camera?.zoom || 1;
    // Use the same world transform for artwork and all child hit zones. A
    // container's scroll factor alone cannot change the hit test on a Zone.
    const cameraX = camera?.x ?? 0;
    const cameraY = camera?.y ?? 0;
    const cameraW = camera?.width ?? this.scene.scale.width;
    const cameraH = camera?.height ?? this.scene.scale.height;
    const originX = cameraW * (camera?.originX ?? 0.5);
    const originY = cameraH * (camera?.originY ?? 0.5);
    const localX = (px - cameraX - originX) / zoom + originX + (camera?.scrollX ?? 0);
    const localY = (py - cameraY - originY) / zoom + originY + (camera?.scrollY ?? 0);
    this.screenBounds = { x: px, y: py, height: totalH };
    this.container = this.scene.add.container(localX, localY).setDepth(DEPTH).setScale(1 / zoom);

    // 背景框（双线 + 铜角，不画铆钉——popover 不挂边，铆钉无意义）
    this.bg = this.scene.add.graphics();
    drawDecorativePanelFrame(this.bg, 0, 0, this.width, totalH, 'right');
    this.container.add(this.bg);
    if (copper) {
      const backdrop = this.scene.add.zone(0, 0, this.width, totalH).setOrigin(0, 0).setInteractive();
      const stop = (_p: unknown, _x: unknown, _y: unknown, event?: Phaser.Types.Input.EventData) => event?.stopPropagation();
      backdrop.on('pointerdown', stop).on('pointerup', stop);
      this.container.add(backdrop);
    }

    // 标题
    const stage = tierStageName(def);
    this.titleText = this.scene.add
      .text(POPOVER_PAD, POPOVER_PAD, `${stage === def.name ? def.name : `${def.name} · ${stage}`}（T${def.tier}）`, {
        ...FONTS.panelHeading,
        color: COLORS_HEX.GOLD,
      } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.titleText);

    // 关闭按钮（右上角 ×）
    const closeX = this.width - POPOVER_PAD - 4;
    const closeY = POPOVER_PAD - 2;
    this.closeText = this.scene.add
      .text(closeX, closeY, '×', {
        ...FONTS.panelHeading,
        color: COLORS_HEX.GOLD,
        fontSize: '20px',
      } as Phaser.Types.GameObjects.Text.TextStyle)
      .setOrigin(1, 0);
    this.container.add(this.closeText);
    this.closeZone = this.scene.add.zone(closeX - 18, closeY, 22, 22).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    this.closeZone.on('pointerdown', (_p: unknown, _x: unknown, _y: unknown, event?: Phaser.Types.Input.EventData) => { event?.stopPropagation(); this.hide(); });
    this.container.add(this.closeZone);

    // 描述
    let cy = POPOVER_PAD + TITLE_H + ROW_GAP;
    this.container.add(this.descText);
    cy += descHeight + ROW_GAP;

    // v1.0 #3：相邻加成（已激活）—— 金色一行 emoji + 古风短句 + 百分比
    this.adjacencyTexts = [];
    if (activeAdj.length > 0) {
      for (const adj of activeAdj) {
        const pct = Math.round((adj.mul - 1) * 100);
        const label = `✦ ${adj.description}　+${pct}% ${RES_LABEL[adj.resource]}`;
        const t = this.scene.add.text(POPOVER_PAD, cy, label, {
          ...FONTS.smallDim,
          color: COLORS_HEX.GOLD,
          fontSize: '14px',
        } as Phaser.Types.GameObjects.Text.TextStyle);
        this.container.add(t);
        this.adjacencyTexts.push(t);
        cy += DESC_LINE_H;
      }
      cy += ROW_GAP;
    }

    if (logisticsHint) {
      this.container.add(this.scene.add.text(POPOVER_PAD, cy, logisticsHint, {
        ...FONTS.body, fontSize: '14px', color: logistics!.logisticsFactor < 1 ? COLORS_HEX.CINNABAR : COLORS_HEX.PAPER_DIM,
      }));
      cy += DESC_LINE_H + ROW_GAP;
    }
    if (supplyHint) {
      this.container.add(this.scene.add.text(POPOVER_PAD, cy, supplyHint, {
        ...FONTS.body, fontSize: '14px', color: supply!.inputSupplyRatio < 1 ? COLORS_HEX.CINNABAR : COLORS_HEX.PAPER_DIM,
      }));
      cy += DESC_LINE_H + ROW_GAP;
    }
    if (copper) {
      this.drawCopperSupply(cy);
      cy += 154;
      if (copperAction) {
        this.drawAction('查看粮锡商路', cy, () => {
          this.hide();
          tradePanel?.openMiningSupply();
        }, true, true);
        cy += BUTTON_H + ROW_GAP;
      }
    }
    if (housing) {
      for (const row of housingRows) {
        const mark = !housingTarget ? '' : row.met ? '✓ ' : '缺 · ';
        this.container.add(this.scene.add.text(POPOVER_PAD, cy, mark + row.label, {
          ...FONTS.smallDim, fontSize: '14px', color: row.met ? COLORS_HEX.PAPER_DIM : COLORS_HEX.LACQUER_ALERT,
        }));
        cy += DESC_LINE_H;
      }
      cy += ROW_GAP;
      if (housingTarget) {
        this.drawAction(`晋升${housingTarget.name}`, cy, () => {
          const result = this.store.upgradeHousing(this.store.getBuildings().indexOf(instance));
          const toast = this.toast ?? registryGet(this.scene.registry, REGISTRY_KEYS.toast);
          if (result.ok) {
            toast?.show(`开始改建${housingTarget.name}，${housingTarget.upgradeTime} 日后完工`, 'info');
            this.hide();
          } else {
            const current = this.store.evaluateHousingUpgrade(this.store.getBuildings().indexOf(instance));
            const missing = current.requirements.filter(row => !row.met).map(row => row.label);
            toast?.show(`暂不能晋升：${missing.join('、') || '住宅状态已改变'}`, 'error');
          }
        }, housing.eligible);
        cy += BUTTON_H + ROW_GAP;
      }
    }
    if (instance.status === 'blueprint') {
      this.drawAction('动工', cy, () => {
        const result = this.store.commitBlueprint(this.store.getBuildings().indexOf(instance));
        if (result.ok) this.hide();
        else (this.toast ?? registryGet(this.scene.registry, REGISTRY_KEYS.toast))?.show(result.reason === 'insufficient_labor' ? '闲置劳力不足' : result.reason === 'insufficient_resources' ? '资源不足，暂不能动工' : '此处暂不能动工', 'error');
      });
      cy += BUTTON_H + ROW_GAP;
      this.drawAction('撤除蓝图', cy, () => { this.store.removeBuilding(instance); this.hide(); });
    } else if (instance.status === 'working' && this.buildMode) {
      this.drawAction(this.store.getMode() === 'sandbox' || this.store.getCurrentDay() <= 50 ? '移建 · 当前免费' : '移建 · 耗原造价15%', cy, () => {
        this.buildMode!.enterRelocate(this.store.getBuildings().indexOf(instance));
        this.hide();
      });
      cy += BUTTON_H + ROW_GAP;
    }

    // 升级行（如有 upgradesTo）
    if (hasUpgrade) this.drawUpgradeRow(def, buildingUpgrade, cy);

    // 点 popover 之外 → 关闭。延一帧绑定，避免 show 调用所在的同一次 pointerdown 把自己关掉
    const shownContainer = this.container;
    this.scene.time.delayedCall(0, () => {
      if (this.container === shownContainer) this.bindOutsideClick();
    });

    // ESC 关
    this.escHandler = (): void => this.hide();
    this.scene.input.keyboard?.on('keydown-ESC', this.escHandler);
  }

  private drawCopperSupply(y: number): void {
    if (!this.container) return;
    const section = this.scene.add.graphics();
    section.fillStyle(COLORS.WOOD, 0.94).fillRect(POPOVER_PAD, y, this.width - POPOVER_PAD * 2, 146);
    section.lineStyle(1, COLORS.GOLD_DIM).strokeRect(POPOVER_PAD, y, this.width - POPOVER_PAD * 2, 146);
    this.container.add(section);
    this.copperRows = [10, 35, 58, 81, 121].map((offset, index) => this.scene.add.text(POPOVER_PAD + 12, y + offset, '', {
      ...(index === 0 ? FONTS.panelHeading : FONTS.body),
      color: COLORS_HEX.PAPER,
      fontSize: index === 0 ? '16px' : '14px',
      wordWrap: { width: this.width - 2 * POPOVER_PAD - 24 },
    }));
    this.container.add(this.copperRows);
    for (const event of this.copperUpdates) this.store.on(event, this.refreshCopperSoon);
    this.refreshCopper();
  }

  private refreshCopper(): void {
    if (!this.currentInstance || !this.copperRows.length) return;
    const index = this.store.getBuildings().indexOf(this.currentInstance);
    if (index < 0 || this.store.getActiveSettlementId() !== 'capital' || this.currentInstance.status !== 'working') {
      this.hide();
      return;
    }
    const forecast = this.store.getProductionForecast().buildingDetails[index];
    const last = this.store.getLastTownProduction()?.buildingDetails[index];
    const day = this.store.getCurrentDay();
    const output = describeCopperOutput(last, forecast, this.lastTinDeliveryDay === day);
    const towns = this.store.getSettlements();
    const mine = towns.find(town => town.id === 'mining_town' && town.unlocked);
    const amount = (n: number) => Math.floor(n * 100) / 100;
    const tin = this.store.getResources().tin ?? 0;
    const stocks = `王都库存 ${amount(tin)}　·　矿邑可调 ${mine ? Math.floor(mine.localStockpile.tin ?? 0) : '未开辟'}`;
    const routes = this.store.getTradeRoutes();
    const inbound = describeTinTransport(routes, day, !!mine, resourceCapFor('tin', this.store.getBuildings()) - tin);
    const net = this.store.getLastCapitalBronzeDelta();
    const hint = last && net !== undefined && (last.actualOutput.bronze ?? 0) > 0
      ? `本坊毛产铜 ${amount(last.actualOutput.bronze!)}　·　王都铜库存净变 ${net > 0 ? '+' : ''}${amount(net)}`
      : routes.some(suppliesCapitalWithTin) ? '预计仅供参考，交付以实际入仓为准' : '本邑可在丘陵或近石料处建锡矿';
    const lines = [output.title, output.description, stocks, inbound, hint];
    for (const [i, row] of this.copperRows.entries()) {
      if (row.text !== lines[i]) row.setText(lines[i]!);
      if (i === 0) row.setColor(output.warning ? COLORS_HEX.LACQUER_ALERT : COLORS_HEX.GOLD);
    }
  }

  /** 计算 popover 左上角屏幕坐标：默认锚点上方居中，越界则翻到下方/贴边。 */
  private computePos(anchorScreenX: number, anchorScreenY: number, totalH: number, side = false, viewport?: Rect): { px: number; py: number } {
    const sw = this.scene.scale.width;
    const sh = this.scene.scale.height;
    const gapToEdge = 8;
    const fitWidth = viewport && viewport.w >= this.width + 2 * gapToEdge ? viewport : undefined;
    const fitHeight = viewport && viewport.h >= totalH + 2 * gapToEdge ? viewport : undefined;
    const minX = (fitWidth?.x ?? 0) + gapToEdge;
    const maxX = (fitWidth ? fitWidth.x + fitWidth.w : sw) - this.width - gapToEdge;
    const minY = fitHeight ? fitHeight.y + gapToEdge : 128;
    const footer = fitHeight && fitHeight.h >= totalH + 2 * gapToEdge + MAP_FOOTER_CLEARANCE
      ? MAP_FOOTER_CLEARANCE : 0;
    const maxY = (fitHeight ? fitHeight.y + fitHeight.h : sh) - totalH - gapToEdge - footer;
    const settle = (px: number, py: number): { px: number; py: number } => {
      px = Math.min(Math.max(minX, px), maxX);
      py = Math.max(Math.min(minY, maxY), Math.min(py, maxY));
      const overlaps = (rect: Rect | null | undefined, x: number, y: number): boolean =>
        !!rect && x < rect.x + rect.w && x + this.width > rect.x &&
          y < rect.y + rect.h && y + totalH > rect.y;
      const legend = viewport ? registryGet(this.scene.registry, REGISTRY_KEYS.legend)?.getMapBounds() : null;
      if (legend && overlaps(legend, px, py)) {
        const beside = legend.x + legend.w + gapToEdge;
        const above = legend.y - totalH - gapToEdge;
        if (beside <= maxX) px = beside;
        else if (above >= minY) py = above;
      }
      const toast = viewport ? registryGet(this.scene.registry, REGISTRY_KEYS.toast)?.getScreenBounds() : null;
      if (toast && overlaps(toast, px, py)) {
        const below = toast.y + toast.h + gapToEdge;
        if (below <= maxY && !overlaps(legend, px, below)) py = below;
      }
      return { px, py };
    };
    if (side) {
      const zoom = this.scene.cameras?.main?.zoom ?? 1;
      const gap = Math.max(72, Math.ceil(82 * zoom));
      const right = anchorScreenX + gap;
      const left = anchorScreenX - gap - this.width;
      const px = right <= maxX ? right : left;
      if (px >= minX) return settle(px, anchorScreenY - totalH * 0.65);
    }
    const px = anchorScreenX - this.width / 2;
    const above = anchorScreenY - totalH - 12;
    return settle(px, above < minY ? anchorScreenY + 16 : above);
  }

  /**
   * v1.0 #3：扫描本建筑的所有 output 资源，列出当前有 partner 命中的相邻加成。
   * 同一资源只取最高那条（与 productionSystem 同 max-mul 语义）。
   */
  private computeActiveAdjacency(
    instance: BuildingInstance,
    def: BuildingDef,
  ): Array<{ resource: ResourceId; mul: number; description: string; partnerName: string }> {
    if (!def.adjacencyBonus || def.adjacencyBonus.length === 0) return [];
    const buildings = this.store.getBuildings();
    const out: Array<{ resource: ResourceId; mul: number; description: string; partnerName: string }> = [];
    const seen = new Set<ResourceId>();
    for (const o of def.output) {
      if (seen.has(o.resource)) continue;
      seen.add(o.resource);
      const adj = computeAdjacencyMul(instance, def, o.resource, buildings, getBuildingDef);
      if (adj.mul > 1 && adj.activeRule) {
        const partnerDef = getBuildingDef(adj.activeRule.partnerDefId);
        out.push({
          resource: o.resource,
          mul: adj.mul,
          description: adj.activeRule.description,
          partnerName: partnerDef?.name ?? adj.activeRule.partnerDefId,
        });
      }
    }
    return out;
  }

  private drawUpgradeRow(fromDef: BuildingDef, toDef: BuildingDef, cy: number): void {
    if (!this.container) return;
    const cost = toDef.upgradeCost ?? toDef.cost;
    const resources = this.store.getConstructionResources();
    const adopted = this.store.getAdoptedPolicyIds();
    const builtIds = new Set(
      this.store.getBuildings().filter(b => b.status === 'working').map(b => b.defId),
    );

    // 前置缺失
    const completedDecrees = new Set(this.store.getCompletedDecreeIds());
    const missing: string[] = [];
    for (const req of toDef.upgradeRequires) {
      if (req.startsWith('pol_')) {
        if (!adopted.has(req)) missing.push(req);
      } else if (req.startsWith('decree_')) {
        if (!completedDecrees.has(req)) missing.push(req);
      } else if (!builtIds.has(req) && req !== fromDef.id) {
        missing.push(req);
      }
    }
    const prereqOk = missing.length === 0;

    // 资源足够
    let resOk = true;
    const lacking: string[] = [];
    for (const id of Object.keys(cost) as ResourceId[]) {
      const need = cost[id] ?? 0;
      if (need <= 0) continue;
      const have = resources[id] ?? 0;
      if (have < need) {
        resOk = false;
        lacking.push(`${RES_LABEL[id]}${have}/${need}`);
      }
    }

    const ok = prereqOk && resOk;

    // 按钮
    const btnX = POPOVER_PAD;
    const btnW = this.width - POPOVER_PAD * 2;
    this.upgradeBtnGfx = this.scene.add.graphics();
    this.drawButtonBg(this.upgradeBtnGfx, btnX, cy, btnW, BUTTON_H, ok);
    this.container.add(this.upgradeBtnGfx);

    const costStr = formatCost(cost);
    const label = `升级到 ${toDef.name}　${costStr}　${toDef.upgradeTime ?? 0}日`;
    this.upgradeBtnLabel = this.scene.add
      .text(btnX + btnW / 2, cy + BUTTON_H / 2, label, {
        ...FONTS.body,
        color: ok ? COLORS_HEX.GOLD : COLORS_HEX.ASH,
        fontSize: '14px',
      } as Phaser.Types.GameObjects.Text.TextStyle)
      .setOrigin(0.5, 0.5);
    this.container.add(this.upgradeBtnLabel);

    this.upgradeBtnZone = this.scene.add.zone(btnX, cy, btnW, BUTTON_H).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    this.upgradeBtnZone.on('pointerdown', (_p: unknown, _x: unknown, _y: unknown, event?: Phaser.Types.Input.EventData) => { event?.stopPropagation(); this.attemptUpgrade(prereqOk, missing, resOk, lacking); });
    this.container.add(this.upgradeBtnZone);

    // 提示行
    cy += BUTTON_H + ROW_GAP;
    let hint = '';
    if (!prereqOk) {
      hint = `缺：${missing.map(m => translatePrereq(m)).join('、')}`;
    } else if (!resOk) {
      hint = `资源不足：${lacking.join('、')}`;
    } else {
      hint = `点击升级，${toDef.upgradeTime ?? 0} 日后变形态`;
    }
    this.hintText = this.scene.add.text(POPOVER_PAD, cy, hint, {
      ...FONTS.smallDim,
      color: ok ? COLORS_HEX.PAPER_DIM : COLORS_HEX.CINNABAR,
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.hintText);
  }

  private drawAction(label: string, cy: number, command: () => void, enabled = true, onRelease = false): void {
    if (!this.container) return;
    const width = this.width - POPOVER_PAD * 2;
    const gfx = this.scene.add.graphics();
    this.drawButtonBg(gfx, POPOVER_PAD, cy, width, BUTTON_H, enabled);
    const text = this.scene.add.text(POPOVER_PAD + width / 2, cy + BUTTON_H / 2, label, {
      ...FONTS.body, fontSize: '14px', color: enabled ? COLORS_HEX.GOLD : COLORS_HEX.ASH,
    }).setOrigin(0.5, 0.5);
    const zone = this.scene.add.zone(POPOVER_PAD, cy, width, BUTTON_H).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    if (onRelease) bindPanelClick(zone, command);
    else zone.on('pointerdown', (_p: unknown, _x: unknown, _y: unknown, event?: Phaser.Types.Input.EventData) => { event?.stopPropagation(); command(); });
    this.container.add([gfx, text, zone]);
  }

  private drawButtonBg(g: Phaser.GameObjects.Graphics, x: number, y: number, w: number, h: number, enabled: boolean): void {
    g.clear();
    g.fillStyle(enabled ? COLORS.WOOD_LIGHT : COLORS.WOOD, 1);
    g.fillRect(x, y, w, h);
    g.lineStyle(1.5, enabled ? COLORS.GOLD : COLORS.GOLD_DIM, 1);
    g.strokeRect(x, y, w, h);
  }

  private attemptUpgrade(prereqOk: boolean, missing: string[], resOk: boolean, lacking: string[]): void {
    if (!this.currentInstance) return;
    if (!prereqOk) {
      (this.toast ?? registryGet(this.scene.registry, REGISTRY_KEYS.toast))?.show(`需先${missing.map(m => translatePrereq(m)).join('、')}`, 'error');
      return;
    }
    if (!resOk) {
      (this.toast ?? registryGet(this.scene.registry, REGISTRY_KEYS.toast))?.show(`资源不足：${lacking.join('、')}`, 'error');
      return;
    }
    const result = this.store.upgradeBuilding(this.currentInstance.position.x, this.currentInstance.position.y);
    if (result.ok) {
      const rawTo = getBuildingDef(this.currentInstance.defId)?.upgradesTo;
      const toDefId = rawTo == null ? undefined : Array.isArray(rawTo) ? rawTo[0] : rawTo;
      const toDef = toDefId ? getBuildingDef(toDefId) : null;
      (this.toast ?? registryGet(this.scene.registry, REGISTRY_KEYS.toast))?.show(`已开工升级 → ${toDef?.name ?? '更高阶'}`, 'info');
      this.hide();
    } else {
      (this.toast ?? registryGet(this.scene.registry, REGISTRY_KEYS.toast))?.show(this.upgradeFailureMsg(result.reason, result.missing), 'error');
    }
  }

  private upgradeFailureMsg(reason: string, missing?: string[]): string {
    const map: Record<string, string> = {
      unknown_building: '建筑未找到',
      already_upgrading: '已在升级中',
      not_working: '建筑未运转',
      unknown_def: '建筑数据缺失',
      no_upgrade_path: '此建筑无更高阶',
      unknown_target_def: '升级目标缺失',
      prerequisites_unmet: missing?.length ? `缺：${missing.map(translatePrereq).join('、')}` : '前置未满足',
      insufficient_resources: '资源不足',
      unbuildable_terrain: '此处地形不合，水碓须临河，锡矿须近山石',
    };
    return map[reason] ?? `升级失败：${reason}`;
  }


  private bindOutsideClick(): void {
    if (!this.container) return;
    this.outsideClickHandler = (p: Phaser.Input.Pointer): void => {
      if (!this.container) return;
      const local = { x: p.x - this.screenBounds!.x, y: p.y - this.screenBounds!.y };
      const w = this.width;
      // 高度从 bg 的 fillRect 推回——简单用 currentInstance.def 的 desc 估值再算一次
      // 直接用 100..600 范围内的 quick check：popover 高度 < 280 大概率
      const inside = local.x >= 0 && local.x <= w && local.y >= 0 && local.y <= this.screenBounds!.height;
      if (!inside) this.hide();
    };
    this.scene.input.on('pointerdown', this.outsideClickHandler);
  }

  hide(): void {
    if (this.copperRows.length) {
      for (const event of this.copperUpdates) this.store.off(event, this.refreshCopperSoon);
      this.copperRows = [];
      this.copperRefreshPending = false;
    }
    this.onHide?.();
    if (this.outsideClickHandler) {
      this.scene.input.off('pointerdown', this.outsideClickHandler);
      this.outsideClickHandler = null;
    }
    if (this.escHandler) {
      this.scene.input.keyboard?.off('keydown-ESC', this.escHandler);
      this.escHandler = null;
    }
    this.container?.destroy(true);
    this.container = null;
    this.screenBounds = null;
    this.bg = null;
    this.titleText = null;
    this.descText = null;
    this.hintText = null;
    this.upgradeBtnZone = null;
    this.upgradeBtnGfx = null;
    this.upgradeBtnLabel = null;
    this.closeZone = null;
    this.closeText = null;
    this.adjacencyTexts = [];
    this.currentInstance = null;
  }

  destroy(): void {
    this.hide();
    this.store.off(STATE_EVENTS.BUILDING_UPGRADED, this.upgradedListener);
    this.store.off(STATE_EVENTS.TRADE_ROUTE_DELIVERED, this.recordTinDelivery);
    this.store.off(STATE_EVENTS.STATE_REPLACED, this.resetTinDelivery);
  }
}

function formatCost(cost: Partial<Record<ResourceId, number>>): string {
  const parts: string[] = [];
  for (const id of Object.keys(cost) as ResourceId[]) {
    const v = cost[id] ?? 0;
    if (v > 0) parts.push(`${RES_LABEL[id]}${v}`);
  }
  return parts.length > 0 ? `耗 ${parts.join(' ')}` : '免费';
}

function translatePrereq(req: string): string {
  if (req.startsWith('pol_')) {
    const policyMap: Record<string, string> = {
      pol_market: '通市',
      pol_silkworm: '育蚕',
      pol_metallurgy: '采铜',
      pol_iron_smelt: '冶铁',
      pol_imperial: '王制',
      pol_school: '兴学',
      pol_water_works: '水利',
      pol_lookout: '烽燧守望',
      pol_post_road: '驿道',
      pol_conscript: '征兵',
      pol_diplomacy: '邦交',
    };
    return `采纳「${policyMap[req] ?? req.replace('pol_', '')}」`;
  }
  if (req.startsWith('decree_')) {
    return `颁「${req.replace('decree_', '')}」`;
  }
  // 建筑前置：尝试 lookup name
  const def = getBuildingDef(req);
  return def ? `先建「${def.name}」` : req;
}
