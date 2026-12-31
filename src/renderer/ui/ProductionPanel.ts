import Phaser from 'phaser';
import { panelRefresh } from './panelRefresh';
import { COLORS, COLORS_HEX, FONTS } from './palette';
import type { GameStore } from '../state/gameStore';
import { STATE_EVENTS } from '../state/gameStore';
import { bindPanelBackdrop, centeredPanel, drawDecorativePanelFrame } from './panelDecoration';
import { formatRate } from '../state/productionSystem';
import { RESOURCE_LABEL } from './courtFormat';
import type { ResourceId } from '../data/resourceRegistry';
import type { BuildingDef } from '../data/schema';
import { producersFor, supplyChainRatios } from '../state/supplyChain';
import { BUILDINGS } from '../data/buildings';
import { getBuildingDef } from '../data/buildingRegistry';
import { weightedFulfillment } from '../state/classNeeds';
import { POPULATION_CLASSES, type PopulationClass } from '../data/populationClass';
import { SETTLEMENT_DEFS } from '../data/settlements';
import { FarmPlanView } from './FarmPlanView';
import { WarehouseView } from './WarehouseView';

/**
 * 供需速率面板（中央模态）——P1 信息可视化第一件（2026-08-14）。
 *
 * 点 HUD 顶栏任一资源 token 打开。把「每种资源每天进多少、出多少、是盈是亏」一次讲清——
 * 生产面板即主战场（戴森球计划/纪元 1800 供需表启示），玩家从此不用靠猜。
 *
 * 行 = 7 种基础资源（粮/木/石/钱/布/铜/礼）+ 中间品（麻/锡）+ 名望；
 * 「民」不列此表（其出入见人口面板）。
 * 不暂停游戏；点关闭按钮 / 点面板外区关闭。文案半文半白、禁生僻偏字。
 * 销毁：UIScene.shutdown 调 .destroy()。
 */

const PANEL_WIDTH = 620;
const PANEL_HEIGHT = 640;
const VIEWS = ['overview', 'chains', 'deficits', 'farms', 'warehouses'] as const;
const TAB_LABELS = ['总览', '产链配比', '只看净亏', '备粮试算', '各邑仓储'] as const;

/** 面板行序：顶栏七资源 → 中间品 → 名望。 */
const ROW_IDS: ResourceId[] = ['grain', 'wood', 'stone', 'gold', 'cloth', 'bronze', 'rite', 'hemp', 'tin', 'charcoal', 'wine', 'influence'];
const FORECAST_EVENTS = [
  STATE_EVENTS.DAY_TICK, STATE_EVENTS.ROAD_CHANGED, STATE_EVENTS.BUILDING_PLACED, STATE_EVENTS.BUILDING_COMPLETED,
  STATE_EVENTS.BUILDING_UPGRADED, STATE_EVENTS.BUILDING_RELOCATED, STATE_EVENTS.BUILDING_REMOVED,
  STATE_EVENTS.MODIFIER_ADDED, STATE_EVENTS.MODIFIER_REMOVED, STATE_EVENTS.POLICY_ADOPTED,
  STATE_EVENTS.GRADE_CHANGED, STATE_EVENTS.TRADE_ROUTE_CHANGED, STATE_EVENTS.TRADE_ROUTE_DELIVERED, STATE_EVENTS.SETTLEMENT_UNLOCKED,
] as const;

const CLASS_SHORT_NAMES: Record<PopulationClass, string> = {
  farmer: '农', worker: '工', soldier: '兵', scholar: '士',
};

function setTextIf(t: Phaser.GameObjects.Text, next: string): void {
  if (t.text !== next) t.setText(next);
}

function setColorIf(t: Phaser.GameObjects.Text, color: string): void {
  if (t.style?.color !== color) t.setColor(color);
}

function setRowVisible(t: RateRowTexts, visible: boolean): void {
  t.label.setVisible(visible);
  t.stock.setVisible(visible);
  t.produced.setVisible(visible);
  t.consumed.setVisible(visible);
  t.net.setVisible(visible);
  t.runway.setVisible(visible);
}

interface RateRowTexts {
  label: Phaser.GameObjects.Text;
  stock: Phaser.GameObjects.Text;
  produced: Phaser.GameObjects.Text;
  consumed: Phaser.GameObjects.Text;
  net: Phaser.GameObjects.Text;
  runway: Phaser.GameObjects.Text;
}

export class ProductionPanel {
  private readonly scene: Phaser.Scene;
  private readonly store: GameStore;
  private readonly container: Phaser.GameObjects.Container;
  private readonly overlayBg: Phaser.GameObjects.Graphics;
  private readonly overlayZone: Phaser.GameObjects.Zone;
  private readonly bgGfx: Phaser.GameObjects.Graphics;
  private readonly titleText: Phaser.GameObjects.Text;
  private readonly columnHeaders: Phaser.GameObjects.Text[];
  private readonly forecastNote: Phaser.GameObjects.Text;
  private readonly rows = new Map<ResourceId, RateRowTexts>();
  private readonly rowBgs = new Map<ResourceId, Phaser.GameObjects.Graphics>();
  private readonly footerText: Phaser.GameObjects.Text;
  /** P1-4：民足系数行（幸福度→产出折扣显性化，A2 引擎补呈现） */
  private readonly fulfillmentText: Phaser.GameObjects.Text;
  /** 补阙提示行：缺 X → 建哪栋 / 还差什么（最多 3 条） */
  private readonly hintTexts: Phaser.GameObjects.Text[] = [];
  private readonly closeBg: Phaser.GameObjects.Graphics;
  private readonly closeLabel: Phaser.GameObjects.Text;
  private readonly closeZone: Phaser.GameObjects.Zone;
  private readonly suggestedDefs = new Map<number, BuildingDef>();
  private view: typeof VIEWS[number] = 'overview';
  private farmPlan?: FarmPlanView;
  private warehouses?: WarehouseView;
  private rowOrder = ROW_IDS;
  private readonly hintDefs = new Map<number, BuildingDef>();
  private readonly tabs: Phaser.GameObjects.Text[] = [];
  private readonly chainTexts: Phaser.GameObjects.Text[] = [];
  private readonly chainActions: Phaser.GameObjects.Text[] = [];
  private isOpen = false;
  private destroyed = false;
  private lastTableKey = '';
  private lastFastSnap?: {
    town: ReturnType<GameStore['getActiveSettlementId']>;
    view: typeof VIEWS[number];
    rates: ReturnType<GameStore['getDailyRates']>;
    needs: ReturnType<GameStore['getActiveClassNeedsSnapshot']>;
    influenceCap: number;
    baseInf: number;
    gradeLevel: number;
    stockRef: ReturnType<GameStore['getResources']>;
    classesRef: ReturnType<GameStore['getPopulationClasses']>;
    farmer: number;
    worker: number;
    soldier: number;
    scholar: number;
    stocks: number[];
  };

  private readonly schedule = panelRefresh(() => this.isOpen, () => this.refresh());
  private onReplaced = (): void => { this.lastTableKey = ''; this.lastFastSnap = undefined; this.farmPlan?.reset(); this.warehouses?.reset(); if (this.isOpen) this.refresh(); };

  constructor(scene: Phaser.Scene, store: GameStore, private readonly onBuildSuggested?: (def: BuildingDef) => void,
    private readonly onRoutes?: () => void) {
    this.scene = scene;
    this.store = store;
    this.container = scene.add.container(0, 0).setScrollFactor(0).setDepth(2000).setVisible(false);

    // 半透黑遮罩 + 点击外区关闭
    this.overlayBg = scene.add.graphics();
    this.overlayZone = scene.add.zone(0, 0, 1, 1).setOrigin(0, 0).setInteractive();
    bindPanelBackdrop(this.overlayZone, scene.scale, PANEL_WIDTH, PANEL_HEIGHT, () => this.close());
    this.container.add([this.overlayBg, this.overlayZone]);

    this.bgGfx = scene.add.graphics();
    this.container.add(this.bgGfx);

    this.titleText = scene.add.text(0, 0, '国计 · 每日出入', {
      ...FONTS.panelHeading, color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.columnHeaders = ['资源', '库存', '日产', '日耗', '净变', '预计见底'].map(label =>
      scene.add.text(0, 0, label, { ...FONTS.small, color: COLORS_HEX.GOLD } as Phaser.Types.GameObjects.Text.TextStyle),
    );
    this.forecastNote = scene.add.text(0, 0, '见底时间按当前库存和净耗估算；收支一变，天数也会变。', {
      ...FONTS.small, color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add([this.titleText, ...this.columnHeaders, this.forecastNote]);

    for (const id of ROW_IDS) {
      const rowBg = scene.add.graphics();
      const label = scene.add.text(0, 0, RESOURCE_LABEL[id] ?? id, {
        ...FONTS.body, color: '#F5ECD7',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const stock = scene.add.text(0, 0, '', { ...FONTS.body, color: COLORS_HEX.PAPER_DIM });
      const produced = scene.add.text(0, 0, '', {
        ...FONTS.body, color: COLORS_HEX.LACQUER_POSITIVE,
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const consumed = scene.add.text(0, 0, '', {
        ...FONTS.body, color: COLORS_HEX.LACQUER_ALERT,
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const net = scene.add.text(0, 0, '', {
        ...FONTS.body, color: '#F5ECD7', fontStyle: 'bold',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const runway = scene.add.text(0, 0, '', {
        ...FONTS.body, color: '#F5ECD7',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      this.rows.set(id, { label, stock, produced, consumed, net, runway });
      this.rowBgs.set(id, rowBg);
      this.container.add([rowBg, label, stock, produced, consumed, net, runway]);
    }

    this.footerText = scene.add.text(0, 0, '', {
      ...FONTS.small, color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.footerText);

    // P1-4：民足系数行
    this.fulfillmentText = scene.add.text(0, 0, '', {
      ...FONTS.small, color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.fulfillmentText);

    // 补阙提示行（缺什么 → 建什么 → 还差什么）
    for (let i = 0; i < 3; i++) {
      const t = scene.add.text(0, 0, '', {
        ...FONTS.small, color: '#E6DCC3',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      this.hintTexts.push(t);
      t.on('pointerdown', (pointer: Phaser.Input.Pointer, _x: number, _y: number, e?: Phaser.Types.Input.EventData) => {
        e?.stopPropagation();
        if (pointer?.button > 0) return;
        const def = this.hintDefs.get(i);
        if (!this.isOpen || this.view === 'chains' || !def) return;
        this.close();
        this.onBuildSuggested?.(def);
      });
      this.container.add(t);
    }

    // 关闭按钮
    this.closeBg = scene.add.graphics();
    this.closeLabel = scene.add.text(0, 0, '×', {
      ...FONTS.panelHeading, color: '#F5ECD7', fontStyle: 'bold',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0.5);
    this.closeZone = scene.add.zone(0, 0, 28, 28).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    this.closeZone.on('pointerdown', (pointer: Phaser.Input.Pointer, _x: number, _y: number, e: Phaser.Types.Input.EventData) => {
      e.stopPropagation();
      if (pointer?.button > 0) return;
      this.close();
    });
    this.container.add([this.closeBg, this.closeLabel, this.closeZone]);

    for (const [index, label] of TAB_LABELS.entries()) {
      const tab = scene.add.text(0, 0, label, { ...FONTS.body, color: COLORS_HEX.GOLD } as Phaser.Types.GameObjects.Text.TextStyle)
        .setInteractive({ useHandCursor: true });
      tab.on('pointerdown', (pointer: Phaser.Input.Pointer, _x: number, _y: number, e?: Phaser.Types.Input.EventData) => {
        e?.stopPropagation();
        if (pointer?.button > 0) return;
        this.view = VIEWS[index]!;
        this.refresh();
      });
      this.tabs.push(tab);
      this.container.add(tab);
    }
    const chains = supplyChainRatios([], BUILDINGS, []);
    for (const _chain of chains) {
      const text = scene.add.text(0, 0, '', { ...FONTS.small, color: '#F5ECD7' } as Phaser.Types.GameObjects.Text.TextStyle);
      const action = scene.add.text(0, 0, '', { ...FONTS.small, color: '#C9A84C' } as Phaser.Types.GameObjects.Text.TextStyle);
      const index = this.chainActions.length;
      action.on('pointerdown', (pointer: Phaser.Input.Pointer, _x: number, _y: number, e?: Phaser.Types.Input.EventData) => {
        e?.stopPropagation();
        if (pointer?.button > 0) return;
        const def = this.suggestedDefs.get(index);
        if (this.isOpen && this.view === 'chains' && def) { this.close(); this.onBuildSuggested?.(def); }
      });
      this.chainTexts.push(text);
      this.chainActions.push(action);
      this.container.add([text, action]);
    }
    this.layout();

    store.on(STATE_EVENTS.RESOURCES_CHANGED, this.schedule.onResources);
    store.on(STATE_EVENTS.PRODUCTION_TICK, this.schedule.onResources);
    for (const event of FORECAST_EVENTS) store.on(event, this.schedule.afterSettlement);
    store.on(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    store.on(STATE_EVENTS.SETTLEMENT_SWITCHED, this.onReplaced);
  }

  open(): void {
    if (this.destroyed || this.isOpen) return;
    this.isOpen = true;
    this.container.setVisible(true);
    this.layout();
    this.refresh();
  }

  openFarmPlan(): void {
    if (this.destroyed) return;
    this.view = 'farms';
    this.farmPlan?.reset();
    if (this.isOpen) this.refresh();
    else this.open();
  }

  openOverview(): void {
    if (this.destroyed) return;
    this.view = 'overview';
    if (this.isOpen) this.refresh();
    else this.open();
  }

  openWarehouses(): void {
    if (this.destroyed) return;
    this.view = 'warehouses';
    this.warehouses?.reset();
    if (this.isOpen) this.refresh();
    else this.open();
  }

  close(): void {
    if (!this.isOpen) return;
    this.farmPlan?.hide();
    this.farmPlan?.reset();
    this.warehouses?.hide();
    if (this.view === 'warehouses') this.view = 'overview';
    this.isOpen = false;
    this.schedule.cancel();
    this.container.setVisible(false);
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  isVisible(): boolean { return this.isOpen; }

  layout(): void {
    if (this.destroyed) return;
    const sw = this.scene.scale.width;
    const sh = this.scene.scale.height;

    this.overlayBg.clear();
    this.overlayBg.fillStyle(0x000000, 0.55);
    this.overlayBg.fillRect(0, 0, sw, sh);
    this.overlayZone.setPosition(0, 0).setSize(sw, sh);

    const { x, y, w, h } = centeredPanel(this.scene.scale, PANEL_WIDTH, PANEL_HEIGHT);

    this.bgGfx.clear();
    drawDecorativePanelFrame(this.bgGfx, x, y, w, h, 'left');

    this.titleText.setPosition(x + 20, y + 16);
    this.farmPlan?.layout(x + 24, y + 104);
    this.warehouses?.layout(x + 24, y + 94);
    this.tabs.forEach((tab, i) => tab.setPosition(x + 24 + i * 100, y + 56));
    this.chainTexts.forEach((text, i) => text.setPosition(x + 24, y + 94 + i * 76));
    this.chainActions.forEach((text, i) => text.setPosition(x + 24, y + 150 + i * 76));

    const closeSize = 28;
    const closeX = x + w - closeSize - 14;
    const closeY = y + 14;
    this.closeZone.setPosition(closeX, closeY).setSize(closeSize, closeSize);
    this.closeBg.clear();
    this.closeBg.fillStyle(COLORS.CINNABAR, 0.9);
    this.closeBg.fillRect(closeX, closeY, closeSize, closeSize);
    this.closeBg.lineStyle(1, COLORS.GOLD, 1);
    this.closeBg.strokeRect(closeX, closeY, closeSize, closeSize);
    this.closeLabel.setPosition(closeX + closeSize / 2, closeY + closeSize / 2);

    // 标题与对应的数据列共用锚点。
    const colName = x + 24;
    const colStock = x + 102;
    const colProduced = x + 194;
    const colConsumed = x + 288;
    const colNet = x + 382;
    const colRunway = x + 476;
    const columns = [colName, colStock, colProduced, colConsumed, colNet, colRunway];
    this.columnHeaders.forEach((header, index) => header.setPosition(columns[index]!, y + 92));

    let cy = y + 120;
    const rowH = Math.min(32, Math.floor((h - 272) / ROW_IDS.length));
    for (const [index, id] of this.rowOrder.entries()) {
      const bg = this.rowBgs.get(id)!;
      bg.clear();
      if ((index & 1) === 1) {
        bg.fillStyle(COLORS.WOOD, 0.55);
        bg.fillRect(x + 14, cy - 5, w - 28, rowH - 4);
      }
      const t = this.rows.get(id)!;
      t.label.setPosition(colName, cy);
      t.stock.setPosition(colStock, cy);
      t.produced.setPosition(colProduced, cy);
      t.consumed.setPosition(colConsumed, cy);
      t.net.setPosition(colNet, cy);
      t.runway.setPosition(colRunway, cy);
      cy += rowH;
    }

    this.forecastNote.setPosition(x + 24, cy + 4);
    this.fulfillmentText.setPosition(x + 24, cy + 28);
    this.footerText.setPosition(x + 24, cy + 50);
    let hy = cy + 72;
    for (const t of this.hintTexts) {
      t.setPosition(x + 24, hy);
      hy += 22;
    }
  }

  private refresh(): void {
    this.schedule.cancel();
    if (this.destroyed) return;
    const town = this.store.getActiveSettlementId();
    const nextTitle = this.view === 'warehouses' ? '国计 · 各邑仓储' : `国计 · ${SETTLEMENT_DEFS[town].name}每日出入`;
    if (this.titleText.text !== nextTitle) this.titleText.setText(nextTitle);
    const showTable = this.view === 'overview' || this.view === 'deficits';
    const activeTab = VIEWS.indexOf(this.view);
    this.tabs.forEach((tab, i) => {
      const label = TAB_LABELS[i]!;
      const text = i === activeTab ? `▸ ${label}` : label;
      if (tab.text !== text) tab.setText(text);
      const color = i === activeTab ? '#C9A84C' : '#E6DCC3';
      if (tab.style?.color !== color) tab.setColor(color);
    });
    if (this.view !== 'farms') this.farmPlan?.hide();
    if (this.view !== 'warehouses') this.warehouses?.hide();
    if (!showTable) {
      this.lastTableKey = '';
      this.lastFastSnap = undefined;
      this.hintDefs.clear();
      for (const text of [...this.columnHeaders, this.forecastNote, this.fulfillmentText, this.footerText, ...this.hintTexts]) text.setVisible(false);
      this.chainTexts.forEach(t => t.setVisible(this.view === 'chains'));
      this.chainActions.forEach(t => t.setVisible(this.view === 'chains'));
      for (const row of this.rows.values()) setRowVisible(row, false);
      for (const bg of this.rowBgs.values()) bg.setVisible(false);
      if (this.view === 'farms') {
        if (!this.farmPlan) {
          this.farmPlan = new FarmPlanView(this.scene, this.container, this.store, this.onBuildSuggested ? def => {
            if (!this.isOpen || this.view !== 'farms' || this.destroyed) return;
            this.close();
            this.onBuildSuggested?.(def);
          } : undefined);
          this.layout();
        }
        this.farmPlan.show();
      } else if (this.view === 'warehouses') {
        if (!this.warehouses) {
          this.warehouses = new WarehouseView(this.scene, this.container, this.store, this.onRoutes ? () => {
            if (!this.isOpen || this.view !== 'warehouses' || this.destroyed) return;
            this.close();
            this.onRoutes?.();
          } : undefined);
          this.layout();
        }
        this.warehouses.show();
      } else this.refreshChains();
      return;
    }
    const rates = this.store.getDailyRates();
    const stock = this.store.getResources();
    const influenceCap = this.store.getInfluenceCap();
    const nextDay = this.store.getCurrentDay() + 1;
    const classes = this.store.getPopulationClasses();
    const needs = this.store.getActiveClassNeedsSnapshot();
    const baseInf = town === 'capital' ? this.store.getBaseInfluenceGain(nextDay) : 0;
    const gradeLevel = this.store.getGrade();

    const snap = this.lastFastSnap;
    if (
      snap
      && snap.town === town
      && snap.view === this.view
      && snap.rates === rates
      && snap.needs === needs
      && snap.influenceCap === influenceCap
      && snap.baseInf === baseInf
      && snap.gradeLevel === gradeLevel
    ) {
      if (snap.classesRef === classes && snap.stockRef === stock) return;
      if (
        snap.farmer === classes.farmer
        && snap.worker === classes.worker
        && snap.soldier === classes.soldier
        && snap.scholar === classes.scholar
      ) {
        let stockSame = true;
        if (snap.stockRef !== stock) {
          for (let i = 0; i < ROW_IDS.length; i++) {
            if (snap.stocks[i] !== (stock[ROW_IDS[i]!] ?? 0)) { stockSame = false; break; }
          }
        }
        if (stockSame) {
          snap.classesRef = classes;
          snap.stockRef = stock;
          return;
        }
      }
    }

    const stocks = snap ? snap.stocks : new Array<number>(ROW_IDS.length);
    for (let i = 0; i < ROW_IDS.length; i++) stocks[i] = stock[ROW_IDS[i]!] ?? 0;
    this.lastFastSnap = {
      town,
      view: this.view,
      rates,
      needs,
      influenceCap,
      baseInf,
      gradeLevel,
      stockRef: stock,
      classesRef: classes,
      farmer: classes.farmer,
      worker: classes.worker,
      soldier: classes.soldier,
      scholar: classes.scholar,
      stocks,
    };

    const buildings = this.store.getBuildings();
    const factor = weightedFulfillment(classes, needs);
    let tableKey = `${town}|${this.view}|${influenceCap}|${baseInf}|${gradeLevel}|${buildings.length}|${classes.farmer},${classes.worker},${classes.soldier},${classes.scholar}|${factor.toFixed(4)}|`;
    for (let i = 0; i < POPULATION_CLASSES.length; i++) {
      const cls = POPULATION_CLASSES[i]!;
      if (needs[cls].unmet.length) tableKey += `${cls}:${needs[cls].unmet.join(',')};`;
    }
    tableKey += '|';
    for (let i = 0; i < ROW_IDS.length; i++) {
      const id = ROW_IDS[i]!;
      const r = rates[id];
      tableKey += `${Math.round((stock[id] ?? 0) * 10)},${r ? `${Math.round(r.produced * 10)},${Math.round(r.consumed * 10)},${Math.round(r.net * 10)}` : '-'};`;
    }
    if (tableKey === this.lastTableKey) return;
    this.lastTableKey = tableKey;

    for (const text of [...this.columnHeaders, this.forecastNote, this.fulfillmentText, this.footerText, ...this.hintTexts]) text.setVisible(true);
    this.chainTexts.forEach(t => t.setVisible(false));
    this.chainActions.forEach(t => t.setVisible(false));
    this.hintDefs.clear();
    // 先处理更早见底的库存，同一天见底则净耗更大的在前。
    const daysLeft = (id: ResourceId) => Math.ceil(Math.max(0, stock[id] ?? 0) / -rates[id]!.net);
    const deficitIds = ROW_IDS.filter(id => id !== 'influence' && (rates[id]?.net ?? 0) < -1e-9)
      .sort((a, b) => daysLeft(a) - daysLeft(b) || rates[a]!.net - rates[b]!.net);
    const order = this.view === 'deficits' ? deficitIds : ROW_IDS;
    if (this.rowOrder.length !== order.length || this.rowOrder.some((id, i) => order[i] !== id)) {
      this.rowOrder = order;
      this.layout();
    }
    setTextIf(this.forecastNote, this.view === 'deficits' && !deficitIds.length ? '本邑暂无净亏。切回总览可查看各项盈余。'
      : '按本地库存和净耗估算。先补最早见底的资源，同日先补净耗较多的。');

    const visibleSet = this.view === 'deficits' ? new Set(order) : null;
    for (const id of ROW_IDS) {
      const t = this.rows.get(id)!;
      const visible = visibleSet ? visibleSet.has(id) : true;
      setRowVisible(t, visible);
      this.rowBgs.get(id)!.setVisible(visible);
      if (!visible) continue;
      setTextIf(t.label, RESOURCE_LABEL[id] ?? id);
      setTextIf(t.stock, formatRate(stock[id] ?? 0));
      const loss = -(rates[id]?.net ?? 0);
      if (id !== 'influence' && loss > 1e-9) {
        const days = daysLeft(id);
        setTextIf(t.runway, days <= 0 ? '已见底' : (days > 9999 ? '超过 9999 日' : `约 ${days} 日`));
        setColorIf(t.runway, COLORS_HEX.LACQUER_ALERT);
      } else {
        setTextIf(t.runway, '—');
        setColorIf(t.runway, COLORS_HEX.LACQUER_MUTED);
      }
      if (id === 'influence') {
        // 名望：随国格日产（grade+1/日，有上限），无日耗（花在宣传/斡旋/修史）
        const capRoom = Math.max(0, influenceCap - (stock.influence ?? 0));
        const base = town === 'capital' ? this.store.getBaseInfluenceGain(nextDay) : 0;
        const produced = Math.min(base + (rates.influence?.produced ?? 0), capRoom);
        setTextIf(t.produced, '+' + formatRate(produced));
        setTextIf(t.consumed, '—');
        setTextIf(t.net, formatRate(produced));
        setColorIf(t.net, COLORS_HEX.LACQUER_POSITIVE);
        continue;
      }
      const row = rates[id];
      if (!row) {
        // 产耗双零：整行标灰，明示"这条链现在没动静"
        setTextIf(t.produced, '0');
        setTextIf(t.consumed, '0');
        setTextIf(t.net, '0');
        setColorIf(t.produced, COLORS_HEX.LACQUER_MUTED);
        setColorIf(t.consumed, COLORS_HEX.LACQUER_MUTED);
        setColorIf(t.net, COLORS_HEX.LACQUER_MUTED);
        continue;
      }
      setTextIf(t.produced, '+' + formatRate(row.produced));
      setTextIf(t.consumed, '-' + formatRate(row.consumed));
      const netText = (row.net > 0 ? '+' : '') + formatRate(row.net);
      setTextIf(t.net, netText);
      // 净变配色：盈=石绿、亏=朱砂、平=灰（守 11 色板）
      setColorIf(t.net, row.net > 1e-9 ? COLORS_HEX.LACQUER_POSITIVE : (row.net < -1e-9 ? COLORS_HEX.LACQUER_ALERT : COLORS_HEX.LACQUER_MUTED));
      setColorIf(t.produced, COLORS_HEX.LACQUER_POSITIVE);
      setColorIf(t.consumed, COLORS_HEX.LACQUER_ALERT);
    }

    // 页脚：净亏资源点名（供"下一步"直觉）+ 民数说明
    const deficits = deficitIds.slice(0, 4).map(id => RESOURCE_LABEL[id]);
    // P1-4：民足系数（阶层需求满足度 → 产出折扣，显性化）
    if (factor >= 0.999) {
      setTextIf(this.fulfillmentText, '民足：十成力，各安其业，产出无损。');
      setColorIf(this.fulfillmentText, COLORS_HEX.LACQUER_POSITIVE);
    } else {
      const gapParts: string[] = [];
      for (const cls of POPULATION_CLASSES) {
        const gaps = needs[cls].unmet;
        if (classes[cls] && gaps.length) gapParts.push(CLASS_SHORT_NAMES[cls] + '缺' + gaps.join('·'));
      }
      const pct = Math.min(99.9, Math.round(factor * 1000) / 10);
      const gapText = gapParts.slice(0, 2).join('、') + (gapParts.length > 2 ? '等' : '');
      setTextIf(this.fulfillmentText, `本邑民足 ${pct}%（按人数计）　${gapText}`);
      setColorIf(this.fulfillmentText, COLORS_HEX.LACQUER_ALERT);
    }

    const deficitLine = deficits.length > 0
      ? '眼下入不敷出：' + deficits.join('、') + (deficitIds.length > 4 ? `等 ${deficitIds.length} 项` : '') + '。'
      : '诸资源出入相抵，或有盈余，国计安稳。';
    setTextIf(this.footerText, deficitLine + '（「民」之增减见人口面板）');
    setColorIf(this.footerText, deficits.length > 0 ? COLORS_HEX.LACQUER_ALERT : COLORS_HEX.LACQUER_POSITIVE);

    // 补阙：给出最急三项的可建产家，并允许直接进入选址。
    for (let i = 0; i < this.hintTexts.length; i++) {
      const t = this.hintTexts[i]!;
      t.disableInteractive();
      setColorIf(t, COLORS_HEX.PAPER_DIM);
      const id = deficitIds[i];
      if (!id) { setTextIf(t, ''); continue; }
      const { text, suggested } = this.buildHintLine(id);
      setTextIf(t, text);
      if (suggested && this.onBuildSuggested) {
        t.setInteractive({ useHandCursor: true }).setColor(COLORS_HEX.GOLD);
        this.hintDefs.set(i, suggested);
      }
    }
  }

  private refreshChains(): void {
    const chains = supplyChainRatios(this.store.getBuildings(), BUILDINGS, this.store.getProductionForecast().buildingDetails, def => this.store.getBuildingUnlockInfo(def).state === 'buildable');
    chains.forEach((chain, index) => {
      const parts = chain.inputs.map(input => `${RESOURCE_LABEL[input.resource]} ${input.upstreamCount}栋 日产${formatRate(input.produced)} / 日需${formatRate(input.demand)}（总需${formatRate(input.totalDemand)}）`);
      this.chainTexts[index]?.setText(`${chain.name} ${chain.downstreamCount}栋 · 供货${Math.round(chain.currentSupplyRatio * 100)}% / 日产配比${Math.round(chain.satisfaction * 100)}%\n${parts.join('\n')}`);
      const input = chain.inputs.find(i => {
        const def = i.suggested ? getBuildingDef(i.suggested.defId) : undefined;
        return def && this.store.getBuildingUnlockInfo(def).state === 'buildable';
      }) ?? chain.inputs.find(i => i.suggested);
      const suggested = input?.suggested;
      const action = this.chainActions[index]!;
      action.disableInteractive();
      this.suggestedDefs.delete(index);
      if (!suggested) { action.setText('供需相抵，无须补建。'); return; }
      const def = getBuildingDef(suggested.defId);
      const unlock = def ? this.store.getBuildingUnlockInfo(def) : undefined;
      const canBuild = unlock?.state === 'buildable' && !!this.onBuildSuggested;
      const advice = chain.inputs.flatMap(i => i.suggested ? [`${i.suggested.name}${i.suggested.count}栋`] : []).join('、');
      action.setText(`补建${advice}（基础日产估算）${canBuild ? ` · 选建${suggested.name}` : unlock?.reason ?? ''}`);
      if (canBuild && def) {
        action.setInteractive({ useHandCursor: true });
        this.suggestedDefs.set(index, def);
      }
    });
  }

  /**
   * 因果链一行：『补布：桑园可建、织官需晋「邦国」』。
   * 只列 buildable（可建）与 grade_locked（还差国格）的产家；
   * 前置未满的产家按项目惯例不剧透（留白给探索）。
   */
  private buildHintLine(resource: ResourceId): { text: string; suggested?: BuildingDef } {
    const label = RESOURCE_LABEL[resource] ?? resource;
    const producers = producersFor(resource, BUILDINGS);
    const parts: string[] = [];
    let suggested: BuildingDef | undefined;
    for (const p of producers.slice(0, 3)) {
      const def = getBuildingDef(p.defId);
      if (!def) continue;
      const info = this.store.getBuildingUnlockInfo(def);
      if (info.state === 'buildable') {
        suggested ??= def;
        parts.push(p.name + '可建');
      }
      else if (info.state === 'grade_locked') parts.push(p.name + info.reason);
    }
    const tail = parts.length > 0 ? parts.join('、') : '可与邻邦通商，或以事件补之';
    if (suggested && this.onBuildSuggested) {
      return { text: `补${label}：${suggested.name}可建　› 选址`, suggested };
    }
    return { text: '补' + label + '：' + tail };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.schedule.cancel();
    this.store.off(STATE_EVENTS.RESOURCES_CHANGED, this.schedule.onResources);
    this.store.off(STATE_EVENTS.PRODUCTION_TICK, this.schedule.onResources);
    for (const event of FORECAST_EVENTS) this.store.off(event, this.schedule.afterSettlement);
    this.store.off(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    this.store.off(STATE_EVENTS.SETTLEMENT_SWITCHED, this.onReplaced);
    this.container.destroy(true);
  }
}
