import type Phaser from 'phaser';
import { GameStore, STATE_EVENTS } from '../state/gameStore';
import { RESOURCE_IDS, RESOURCE_LABEL, type ResourceBag, type ResourceId } from '../data/resourceRegistry';
import { SETTLEMENT_DEFS, type SettlementId } from '../data/settlements';
import { TRADE_TRANSPORT_CONFIG, routeQueue, unloadShortfall,
  type TradeRoute, type TradeRouteDraft, type TradeRouteFilter, type TradeRouteRemovalPreview } from '../state/tradeRouteSystem';
import { COLORS, FONTS } from './palette';
import { REGISTRY_KEYS, registryGet } from './registry';
import { suppliesCapitalWithTin } from './copperSupplyStatus';
import { bindPanelClick } from './panelClick';

type Cargo = { resource: ResourceId; amount: number }[];
interface RouteDraftSelection {
  draft: TradeRouteDraft;
  selected: [ResourceId, ResourceId];
}
interface PanelLabel {
  text: Phaser.GameObjects.Text;
  color: string;
  used: boolean;
  action?: () => void;
  pressed?: string;
  target: string;
}
const GOODS: ResourceId[] = RESOURCE_IDS.filter(id => id !== 'people' && id !== 'influence');
const manifest = (cargo: Cargo): string => cargo.length ? cargo.map(c => `${RESOURCE_LABEL[c.resource]}${c.amount}`).join('、') : '空载';
const total = (cargo: Cargo): number => cargo.reduce((sum, c) => sum + c.amount, 0);
const cargoText = (bag: ResourceBag): string => Object.entries(bag)
  .map(([id, amount]) => `${RESOURCE_LABEL[id as ResourceId]}${amount}`).join('、') || '无';
const PLAN_ERRORS: Readonly<Record<string, string>> = {
  settlement_locked: '请先开辟两端的城邑。',
  canal_requires_water_or_wood: '不经江南的水运须先备足 70 木，可改用驿车。',
  insufficient_labor: '闲置劳力不足，可暂停其他商路后重试。',
  insufficient_resources: '王都的建路木材或钱不足。',
  refund_capacity: '退回货物和建路费前，请先腾出仓位。',
  route_missing: '原商路已撤，请取消改道后重新建路。',
};

/** Local logistics: manifests are loaded at departure, never a shared warehouse. */
export class TradeRoutePanel {
  private readonly container: Phaser.GameObjects.Container;
  private readonly content: Phaser.GameObjects.Container;
  private readonly backdrop: Phaser.GameObjects.Graphics;
  private readonly backdropZone: Phaser.GameObjects.Zone;
  private readonly cancelBackdropPress: () => void;
  private readonly background: Phaser.GameObjects.Graphics;
  private readonly panelZone: Phaser.GameObjects.Zone;
  private readonly routeIllustration: Phaser.GameObjects.Graphics;
  private routeStops?: { mine: Phaser.GameObjects.Image; capital: Phaser.GameObjects.Image };
  private readonly labels = new Map<string, PanelLabel>();
  private actionTarget = '';
  private removal: TradeRouteRemovalPreview | null = null;
  private visible = false;
  private destroyed = false;
  private page = 0;
  private filter: TradeRouteFilter = 'all';
  private fromId: SettlementId = 'capital';
  private toId: SettlementId = 'mining_town';
  private mode: 'caravan' | 'canal' = 'caravan';
  private outboundCargo: Cargo = [{ resource: 'grain', amount: 20 }];
  private returnCargo: Cargo = [{ resource: 'tin', amount: 10 }];
  private selectedResource: [ResourceId, ResourceId] = ['grain', 'tin'];
  private editingName = '自定商路';
  private readonly initialDraft = this.draft();
  private pendingCreation?: RouteDraftSelection;
  private editingRouteId: string | null = null;
  private suspendedEditor?: RouteDraftSelection & { rerouteId: string | null; pendingCreation?: RouteDraftSelection };
  private focusRouteId: string | null = null;
  private panelHeight = 650;
  private refreshPending = false;
  private onRefresh = (): void => {
    if (!this.visible || this.destroyed || this.refreshPending) return;
    // A day can emit several updates per route. Rebuild the panel once, after
    // all deltas settle, unless the triggering button already redrew it.
    this.refreshPending = true;
    queueMicrotask(() => { if (this.refreshPending) this.layout(); });
  };
  private onStateReplaced = (): void => {
    // An id such as route-1 can denote a different route in another save.
    this.editingRouteId = null;
    this.focusRouteId = null;
    this.pendingCreation = undefined;
    this.suspendedEditor = undefined;
    this.loadDraft(this.initialDraft);
    this.removal = null;
    this.filter = 'all';
    for (const item of this.labels.values()) item.pressed = undefined;
    this.page = 0;
    this.onRefresh();
  };
  private onEscape = (event?: KeyboardEvent): void => {
    if (!this.visible || event?.repeat || this.store.hasPauseHolders()) return;
    event?.stopPropagation();
    if (this.removal) {
      this.removal = null;
      this.layout();
      return;
    }
    this.hide();
  };
  private readonly events = [STATE_EVENTS.TRADE_ROUTE_CHANGED, STATE_EVENTS.TRADE_ROUTE_DELIVERED,
    STATE_EVENTS.TRADE_ROUTE_RAIDED, STATE_EVENTS.DAY_TICK, STATE_EVENTS.RESOURCES_CHANGED,
    STATE_EVENTS.SETTLEMENT_UNLOCKED] as const;

  constructor(private readonly scene: Phaser.Scene, private readonly store: GameStore) {
    this.container = scene.add.container(0, 0).setDepth(2100).setScrollFactor(0).setVisible(false);
    this.backdrop = scene.add.graphics();
    this.backdropZone = scene.add.zone(0, 0, 1, 1).setOrigin(0, 0).setInteractive();
    this.cancelBackdropPress = bindPanelClick(this.backdropZone, () => this.hide());
    this.content = scene.add.container(0, 0);
    this.background = scene.add.graphics();
    this.panelZone = scene.add.zone(0, 0, 900, this.panelHeight).setOrigin(0, 0).setInteractive();
    this.routeIllustration = scene.add.graphics();
    this.content.add([this.background, this.panelZone, this.routeIllustration]);
    this.container.add([this.backdrop, this.backdropZone, this.content]);
    for (const event of this.events) store.on(event, this.onRefresh);
    store.on(STATE_EVENTS.STATE_REPLACED, this.onStateReplaced);
    scene.input.keyboard?.on('keydown-ESC', this.onEscape);
  }

  toggle(): void { if (this.visible) this.hide(); else this.show(); }
  show(): void { if (this.destroyed) return; this.visible = true; this.container.setVisible(true); this.layout(); }
  open(): void { this.show(); }
  openGrainSupply(): void {
    if (this.destroyed) return;
    this.setGrainSupply();
    this.show();
  }
  openMiningSupply(): void {
    if (this.destroyed) return;
    this.removal = null;
    this.suspendedEditor ??= {
      ...this.snapshotDraft(),
      rerouteId: this.editingRouteId,
      pendingCreation: this.pendingCreation,
    };
    // The shortcut starts a separate visit. A hidden reroute editor must
    // never supply the id for confirmations in the tin supply view.
    this.finishReroute();
    const routes = this.store.getTradeRoutes();
    const preferred = routes.find(route => route.fromId === 'mining_town' && route.toId === 'capital' && suppliesCapitalWithTin(route))
      ?? routes.find(suppliesCapitalWithTin);
    if (preferred) {
      this.filter = 'all';
      this.focusRouteId = preferred.id;
    } else {
      this.setPreset(true);
      this.filter = 'all';
      this.page = 0;
    }
    this.show();
  }
  hide(): void {
    this.cancelBackdropPress();
    this.visible = false;
    this.refreshPending = false;
    this.removal = null;
    this.restoreSuspendedEditor();
    for (const item of this.labels.values()) item.pressed = undefined;
    this.container.setVisible(false);
  }
  isVisible(): boolean { return this.visible; }

  layout(): void {
    this.refreshPending = false;
    if (!this.visible || this.destroyed) return;
    const width = Math.max(1, this.scene.scale.width);
    const height = Math.max(1, this.scene.scale.height);
    const scale = Math.max(0.01, Math.min(1, (width - 16) / 900, (height - 16) / 500));
    this.backdrop.clear().fillStyle(0x000000, 0.45).fillRect(0, 0, width, height);
    this.backdropZone.setSize(width, height);
    this.panelHeight = Math.min(780, Math.max(500, (height - 16) / Math.max(0.01, scale)));
    this.content.setPosition((width - 900 * scale) / 2, (height - this.panelHeight * scale) / 2).setScale(scale);
    this.background.clear().fillStyle(COLORS.WOOD, 0.98).fillRect(0, 0, 900, this.panelHeight);
    this.background.lineStyle(2, COLORS.GOLD).strokeRect(0, 0, 900, this.panelHeight);
    this.panelZone.setSize(900, this.panelHeight);
    // Reuse text textures and hit areas across days. Remove obsolete positions
    // after a resize or page change so neither handlers nor invisible rows linger.
    for (const item of this.labels.values()) item.used = false;
    this.actionTarget = '';
    this.routeIllustration.clear();
    this.routeStops?.mine.setVisible(false);
    this.routeStops?.capital.setVisible(false);
    if (this.removal) this.renderRemoval(this.removal);
    else this.render();
    for (const [key, item] of this.labels) {
      if (item.used) continue;
      this.labels.delete(key);
      item.text.destroy();
    }
  }

  private placeLabel(x: number, y: number, value: string, color: string, width: number, action?: () => void): void {
    const key = `${x}/${y}/${width}/${!!action}`;
    const target = `${this.actionTarget}/${value}`;
    let item = this.labels.get(key);
    if (!item) {
      const style = width ? { wordWrap: { width } } : { backgroundColor: '#5D4037', padding: { x: 8, y: 5 } };
      const text = this.scene.add.text(x, y, value, { ...FONTS.small, color, ...style } as Phaser.Types.GameObjects.Text.TextStyle);
      const label: PanelLabel = { text, color, target, used: true, action };
      this.labels.set(key, label);
      this.content.add(text);
      if (action) {
        text.setInteractive({ useHandCursor: true }).on('pointerdown', () => { label.pressed = label.target; });
        text.on('pointerup', (pointer?: Phaser.Input.Pointer) => {
          if (!this.visible || this.destroyed || this.labels.get(key) !== label) return;
          if (pointer && label.pressed !== label.target) return;
          label.pressed = undefined;
          label.action?.();
          this.layout();
        });
      }
      return;
    }
    item.used = true;
    if (item.target !== target) item.pressed = undefined;
    item.target = target;
    item.action = action;
    if (item.text.text !== value) item.text.setText(value);
    if (item.color !== color) {
      item.color = color;
      item.text.setColor(color);
    }
  }

  private text(x: number, y: number, value: string, color = '#F5ECD7', width = 850): void {
    this.placeLabel(x, y, value, color, width);
  }

  private button(x: number, y: number, value: string, action: () => void, enabled = true): void {
    this.placeLabel(x, y, value, enabled ? '#F5ECD7' : '#C9B99D', 0, enabled ? action : undefined);
  }

  private feedback(ok: boolean, success: string, failure = '操作未成：检查出发仓货物、建路资源、闲置劳力或军力'): void {
    registryGet(this.scene.registry, REGISTRY_KEYS.toast)?.show(ok ? success : failure, ok ? 'info' : 'error', 3500);
  }

  private renderMiningIllustration(
    top: number, availableHeight: number, draft: TradeRouteDraft, route: TradeRoute | undefined,
    miningName: string, capitalName: string, day: number, problem: string | null, blockedUnload: boolean,
  ): void {
    const h = Math.min(236, availableHeight);
    if (h < 176) return;
    const y = top + (availableHeight - h) / 2;
    const g = this.routeIllustration;
    g.fillStyle(COLORS.WOOD_LIGHT, 0.32).fillRoundedRect(28, y, 844, h, 8);
    g.lineStyle(1, COLORS.GOLD_DIM, 0.8).strokeRoundedRect(28, y, 844, h, 8);
    for (const x of [52, 668]) {
      g.fillStyle(COLORS.WOOD, 0.64).fillRoundedRect(x, y + 20, 180, h - 40, 6);
    }
    if (!this.routeStops && this.scene.textures?.exists?.('bld_tin_mine') && this.scene.textures?.exists?.('bld_granary')) {
      this.routeStops = {
        mine: this.scene.add.image(0, 0, 'bld_tin_mine'),
        capital: this.scene.add.image(0, 0, 'bld_granary'),
      };
      this.content.add([this.routeStops.mine, this.routeStops.capital]);
    }
    for (const [key, x] of [['mine', 142], ['capital', 758]] as const) {
      const image = this.routeStops?.[key];
      if (image) {
        const zoom = Math.min(144 / image.width, (h - 90) / image.height);
        image.setPosition(x, y + h / 2 - 9).setScale(zoom).setVisible(true);
      }
    }
    this.text(86, y + h - 53, miningName, '#F5ECD7', 138);
    this.text(714, y + h - 53, capitalName, '#F5ECD7', 125);
    const returning = route?.phase === 'return';
    const hasRaid = route?.raidedUntilDay != null && route.raidedUntilDay > day;
    const queue = route ? routeQueue(route) : null;
    const tripDays = route?.tripDays ?? TRADE_TRANSPORT_CONFIG[draft.mode].tripDays;
    const transport = (route?.mode ?? draft.mode) === 'caravan' ? '驿车' : '漕船';
    this.text(260, y + 18, route ? `粮锡补给 · ${returning ? '返程' : '去程'} · ${transport}`
      : `粮锡补给预览 · ${transport} · 单程 ${tripDays} 日`, '#C9A84C', 380);
    const plan = route ?? draft;
    this.text(260, y + 46, `去程 → ${manifest(plan.outboundCargo)}`, '#F5ECD7', 380);
    this.text(260, y + 69, `返程 ← ${manifest(plan.returnCargo)}`, '#E6DCC3', 380);
    const from = 268, to = 630, trackY = y + h - 64;
    g.lineStyle(2, COLORS.GOLD_DIM, 0.8).lineBetween(from, trackY, to, trackY);
    const tip = returning ? from : to;
    const direction = returning ? 1 : -1;
    g.lineStyle(2, COLORS.GOLD, 1).lineBetween(tip, trackY, tip + 9 * direction, trackY - 6)
      .lineBetween(tip, trackY, tip + 9 * direction, trackY + 6);
    if (route) {
      const progress = Math.max(0, Math.min(1, 1 - route.daysRemaining / Math.max(1, tripDays)));
      const marker = from + (to - from) * (returning ? 1 - progress : progress);
      g.lineStyle(3, COLORS.GOLD, 0.9).lineBetween(returning ? to : from, trackY, marker, trackY);
      g.fillStyle(COLORS.WOOD, 1).fillCircle(marker, trackY, 8);
      g.lineStyle(2, COLORS.GOLD, 1).strokeCircle(marker, trackY, 7);
    }
    const status = !route ? problem ? '暂不能发车 · 请核对上方提示' : '待确认 · 创建商路后按实际库存装货'
      : route.paused ? '已暂停'
        : hasRaid ? `遇阻 · 截至第 ${route.raidedUntilDay} 日`
          : queue === 'unloading' ? blockedUnload ? '仓位不足 · 待卸' : '已抵达 · 待卸'
            : queue === 'shortage' ? '待补货' : `预计还需 ${route.daysRemaining} 日`;
    this.text(260, y + h - 42, route ? `${status}　·　${Object.keys(route.inTransit).length ? cargoText(route.inTransit) : '空载'}` : status,
      '#F5ECD7', 380);
  }

  private cycleEndpoint(which: 'fromId' | 'toId'): void {
    const settlements = this.store.getSettlements().filter(s => s.unlocked);
    const index = settlements.findIndex(s => s.id === this[which]);
    this[which] = settlements[(index + 1) % settlements.length]?.id ?? 'capital';
  }

  private draft(): TradeRouteDraft {
    return {
      name: this.editingName, mode: this.mode, fromId: this.fromId, toId: this.toId,
      outboundCargo: this.outboundCargo.map(c => ({ ...c })), returnCargo: this.returnCargo.map(c => ({ ...c })),
    };
  }

  private loadDraft(draft: TradeRouteDraft): void {
    this.fromId = draft.fromId; this.toId = draft.toId; this.mode = draft.mode;
    this.outboundCargo = draft.outboundCargo.map(c => ({ ...c }));
    this.returnCargo = draft.returnCargo.map(c => ({ ...c }));
    this.selectedResource = [draft.outboundCargo[0]?.resource ?? 'grain', draft.returnCargo[0]?.resource ?? 'tin'];
    this.editingName = draft.name;
  }

  private snapshotDraft(): RouteDraftSelection {
    return { draft: this.draft(), selected: [...this.selectedResource] };
  }

  private restoreSuspendedEditor(): void {
    const suspended = this.suspendedEditor;
    if (!suspended) return;
    this.suspendedEditor = undefined;
    const missing = suspended.rerouteId !== null && !this.store.getTradeRoutes().some(route => route.id === suspended.rerouteId);
    const selection = missing ? suspended.pendingCreation : suspended;
    this.editingRouteId = missing ? null : suspended.rerouteId;
    this.pendingCreation = missing ? undefined : suspended.pendingCreation;
    this.loadDraft(selection?.draft ?? this.initialDraft);
    if (selection) this.selectedResource = selection.selected;
  }

  private invalidateSuspendedReroute(routeId: string): void {
    const old = this.suspendedEditor;
    if (old?.rerouteId !== routeId) return;
    const creation = old.pendingCreation ?? this.snapshotDraft();
    this.suspendedEditor = {
      ...creation,
      rerouteId: null,
    };
  }

  private finishReroute(): void {
    this.editingRouteId = null;
    if (this.pendingCreation) {
      this.loadDraft(this.pendingCreation.draft);
      this.selectedResource = this.pendingCreation.selected;
      this.pendingCreation = undefined;
    }
  }

  private setPreset(mining: boolean): void {
    this.fromId = mining ? 'mining_town' : 'jiangnan_town';
    this.toId = 'capital';
    this.mode = mining ? 'caravan' : 'canal';
    this.editingName = mining ? '矿邑粮锡线' : '江南布粮线';
    this.outboundCargo = mining ? [{ resource: 'tin', amount: 20 }, { resource: 'stone', amount: 15 }]
      : [{ resource: 'cloth', amount: 20 }, { resource: 'hemp', amount: 20 }];
    this.returnCargo = mining ? [{ resource: 'grain', amount: 30 }]
      : [{ resource: 'wood', amount: 20 }, { resource: 'stone', amount: 20 }];
    this.selectedResource = [this.outboundCargo[0]!.resource, this.returnCargo[0]!.resource];
  }

  private setGrainSupply(): void {
    const supply = this.store.getCapitalGrainSupply();
    if (this.editingRouteId || this.removal) {
      this.feedback(false, '', '请先完成或取消正在编辑的商路。');
      return;
    }
    if (!supply) {
      this.feedback(false, '', '当前没有可调出的整粮，或王都粮仓已满。');
      return;
    }
    this.fromId = supply.id;
    this.toId = 'capital';
    this.mode = 'caravan';
    this.editingName = `${supply.name}供粮线`;
    this.outboundCargo = [{ resource: 'grain', amount: supply.amount }];
    this.returnCargo = [];
    this.selectedResource = ['grain', 'wood'];
    this.filter = 'all';
    this.page = 0;
  }

  private adjustCargo(direction: 0 | 1, delta: number): void {
    const field = direction === 0 ? 'outboundCargo' : 'returnCargo';
    const resource = this.selectedResource[direction];
    const cargo = this[field];
    const amount = Math.max(0, Math.min(1000, (cargo.find(c => c.resource === resource)?.amount ?? 0) + delta));
    this[field] = [...cargo.filter(c => c.resource !== resource), ...(amount ? [{ resource, amount }] : [])];
  }

  private renderRemoval(review: TradeRouteRemovalPreview): void {
    const towns = this.store.getSettlements();
    const name = (id: SettlementId): string => towns.find(t => t.id === id)?.name ?? SETTLEMENT_DEFS[id].name;
    const latest = this.store.previewTradeRouteRemoval(review.id);
    const changed = JSON.stringify(review) !== JSON.stringify(latest);
    const blocked = Object.keys(review.shortfall).length > 0;
    this.actionTarget = review.id;
    this.text(20, 15, '删除商路 · 核对返仓明细');
    this.text(20, 55, review.name);
    this.text(20, 95, `${name(review.fromId)} ↔ ${name(review.toId)} · ${review.phase === 'outbound' ? '去程' : '返程'}`);
    this.text(20, 145, `本程出发仓 · ${name(review.sourceId)}收回  ${cargoText(review.local)}`);
    this.text(20, 195, `出发仓放不下，改退王都  ${cargoText(review.diverted)}`);
    this.text(20, 245, `建路费退回王都  ${cargoText(review.fee)}（一半取整）`);
    const message = !latest ? '这条商路已不存在。'
      : changed ? '在途货物或仓位已变，请更新明细后再确认。'
      : blocked ? `王都还需腾出  ${cargoText(review.shortfall)}。商路和在途货物保留。`
      : '删除后无法恢复这条商路。若只想暂时停运，可返回选择“暂停”。';
    this.text(20, 310, message, blocked || changed ? '#C9A84C' : '#E6DCC3');
    this.button(20, 400, '取消删除', () => { this.removal = null; });
    if (changed && latest) {
      this.button(180, 400, '更新明细', () => { this.removal = this.store.previewTradeRouteRemoval(review.id); });
    } else {
      this.button(180, 400, '确认删除', () => {
        const ok = this.store.removeTradeRoute(review.id, review);
        this.feedback(ok, '商路已删除，货物和建路费已按明细退回', '未删除，请重新核对货物和仓位。');
        if (ok) {
          this.removal = null;
          this.invalidateSuspendedReroute(review.id);
          if (this.editingRouteId === review.id) this.finishReroute();
        }
      }, !changed && !blocked);
    }
  }

  private render(): void {
    this.text(20, 12, '商路 · 两地往返物流');
    this.button(812, 8, '关闭', () => this.hide());
    this.text(20, 42, '货物出发时装载、到达后入当地仓。普通运输免日费；护航每日粮2/钱1、占兵5；清剿需军力10、兵5、粮5。');
    this.button(20, 70, '预设：王都 ↔ 矿邑', () => this.setPreset(true));
    this.button(245, 70, '预设：王都 ↔ 江南', () => this.setPreset(false));
    const settlements = this.store.getSettlements();
    const name = (id: SettlementId): string => settlements.find(s => s.id === id)?.name ?? SETTLEMENT_DEFS[id].name;
    const supply = this.store.getCapitalGrainSupply();
    if (supply) {
      this.button(470, 70, '预设：调粮至王都', () => this.setGrainSupply(), !this.editingRouteId);
      const source = this.toId === 'capital' && this.outboundCargo.some(c => c.resource === 'grain')
        ? `已有${supply.existing}条供粮线 · 暂停${supply.paused} · 在运粮${supply.incoming}`
        : `${supply.name}存粮 ${supply.available} · 可装 ${supply.amount}`;
      this.text(620, 76, source, '#E6DCC3', 265);
    }
    const config = TRADE_TRANSPORT_CONFIG[this.mode];
    this.button(20, 108, `起点：${name(this.fromId)} ›`, () => this.cycleEndpoint('fromId'));
    this.button(265, 108, `终点：${name(this.toId)} ›`, () => this.cycleEndpoint('toId'));
    this.button(520, 108, this.mode === 'caravan' ? '驿车 ›' : '漕船 ›', () => { this.mode = this.mode === 'caravan' ? 'canal' : 'caravan'; });
    ([0, 1] as const).forEach(direction => {
      const y = 148 + direction * 55;
      const resource = this.selectedResource[direction];
      this.button(20, y, `${direction === 0 ? '去程' : '返程'}货物：${RESOURCE_LABEL[resource]} ›`, () => {
        this.selectedResource[direction] = GOODS[(GOODS.indexOf(resource) + 1) % GOODS.length]!;
      });
      this.button(190, y, '−5', () => this.adjustCargo(direction, -5));
      this.button(235, y, '−1', () => this.adjustCargo(direction, -1));
      this.button(280, y, '+1', () => this.adjustCargo(direction, 1));
      this.button(325, y, '+5', () => this.adjustCargo(direction, 5));
      this.button(370, y, '清空', () => { if (direction === 0) this.outboundCargo = []; else this.returnCargo = []; });
      const cargo = direction === 0 ? this.outboundCargo : this.returnCargo;
      const weight = total(cargo);
      this.text(440, y + 5, `${weight}/${config.capacity} · ${manifest(cargo)}`, weight > config.capacity ? '#C9A84C' : '#F5ECD7', 440);
    });
    const unlocked = (id: string): boolean => settlements.some(s => s.id === id && s.unlocked);
    const grain = this.toId === 'capital' ? this.outboundCargo.find(c => c.resource === 'grain')?.amount ?? 0 : 0;
    const roundTrip = config.tripDays * 2;
    const rate = Math.round(grain / roundTrip * 100) / 100;
    const detail = this.editingRouteId ? ' · 改道先退原路货物和一半建路费'
      : grain && supply && total(this.outboundCargo) <= config.capacity
        ? ` · 满运每${roundTrip}日送粮${grain}，约${rate}/日 · 王都口粮${supply.ration}/日` : '';
    this.text(20, 239, `单程${config.tripDays}日 · 占工${config.labor} · 建路木${config.cost.wood}/钱${config.cost.gold}${detail}`);
    const draft = this.draft();
    const issue = this.fromId === this.toId ? '起点与终点不能相同。'
      : !unlocked(this.fromId) || !unlocked(this.toId) ? PLAN_ERRORS.settlement_locked
      : !this.outboundCargo.length && !this.returnCargo.length ? '请至少为一程添加货物。'
      : total(this.outboundCargo) > config.capacity ? `去程超载 ${total(this.outboundCargo) - config.capacity}，请减少货物。`
      : total(this.returnCargo) > config.capacity ? `返程超载 ${total(this.returnCargo) - config.capacity}，请减少货物。` : null;
    const plan = issue ? null : this.store.previewTradeRoute(draft, this.editingRouteId);
    const problem = issue || (plan && !plan.ok ? PLAN_ERRORS[plan.reason] ?? '请检查货单与路线。' : null);
    const load = plan?.ok && plan.route ? Object.values(plan.route.inTransit).reduce((sum, n) => sum + n, 0) : 0;
    const requested = total(this.outboundCargo);
    const note = load < requested ? '出发仓货物不足，按现有库存装载。'
      : grain ? '循环运粮，未预留本邑用粮。请先核对已有供粮线。'
      : requested ? '已计入建路费用。' : '去程空载。';
    const message = problem ?? `首程可装 ${load}/${requested} · ${note}`;
    this.button(20, 257, this.editingRouteId ? '确认改道' : '创建商路', () => {
      const ok = this.editingRouteId ? this.store.rerouteTradeRoute(this.editingRouteId, draft) : this.store.createTradeRoute(draft);
      this.feedback(ok, this.editingRouteId ? '商路已改道重建' : '商路已建立');
      if (ok && this.editingRouteId) {
        this.invalidateSuspendedReroute(this.editingRouteId);
        this.finishReroute();
      }
    }, !problem);
    if (this.editingRouteId) {
      this.button(145, 257, '取消改道', () => this.finishReroute());
    }
    this.text(this.editingRouteId ? 260 : 165, 263, message, problem || load < requested ? '#C9A84C' : '#E6DCC3');
    const pageSize = Math.max(1, Math.floor((this.panelHeight - 345) / 130));
    if (this.focusRouteId) {
      const index = this.store.getTradeRoutes().findIndex(route => route.id === this.focusRouteId);
      if (index >= 0) this.page = Math.floor(index / pageSize);
      this.focusRouteId = null;
    }
    const { rows, counts, page, pages } = this.store.getTradeRoutePage(this.filter, this.page, pageSize);
    this.page = page;
    const now = this.store.getCurrentDay();
    for (const [index, route] of rows.entries()) {
      this.actionTarget = route.id;
      const y = 302 + index * 130;
      const raided = route.raidedUntilDay !== null && route.raidedUntilDay > now;
      const title = route.name.length > 22 ? Array.from(route.name).slice(0, 21).join('') + '…' : route.name;
      this.text(20, y, `${title} · ${name(route.fromId)} ↔ ${name(route.toId)} · ${route.mode === 'caravan' ? '驿车' : '漕船'} · ${route.escorted ? '已护航' : '无护航'}`);
      const transit = Object.entries(route.inTransit).map(([resource, amount]) => ({ resource: resource as ResourceId, amount: amount ?? 0 }));
      const queue = routeQueue(route);
      const destination = name(route.phase === 'outbound' ? route.toId : route.fromId);
      const needed = queue === 'unloading' ? unloadShortfall(route, settlements) : {};
      const cargo = route.phase === 'outbound' ? route.outboundCargo : route.returnCargo;
      const status = route.paused ? '已暂停' : raided ? `遭劫拦截至第${route.raidedUntilDay}日`
        : queue === 'unloading' ? Object.keys(needed).length ? `${destination}需腾出 ${cargoText(needed)}` : `${destination}有空位，待卸货`
          : queue === 'shortage' ? '等待出发仓货物，缺货也会发车'
          : !cargo.length ? '按计划空载' : '运输中';
      const shipment = queue === 'unloading' ? `待卸：${manifest(transit)}`
        : route.paused || raided ? `载货：${manifest(transit)}`
          : `距${destination}约 ${route.daysRemaining} 日 · 在途：${manifest(transit)}`;
      this.text(20, y + 22, `${status} · ${route.phase === 'outbound' ? '去程' : '返程'} ${shipment}`);
      this.text(20, y + 44, `去程：${manifest(route.outboundCargo)}　返程：${manifest(route.returnCargo)}`);
      this.button(20, y + 73, route.paused ? '恢复' : '暂停', () => this.feedback(this.store.toggleTradeRoutePause(route.id), '商路运行状态已调整'));
      this.button(100, y + 73, route.escorted ? '撤护航' : '派护航', () => this.feedback(this.store.toggleEscort(route.id), '护航状态已调整'));
      this.button(200, y + 73, '军力清剿', () => this.feedback(this.store.clearRaidWithMilitary(route.id), '路障已清除'), raided);
      this.button(320, y + 73, '外交斡旋', () => { const result = this.store.spendDiplomacyInfluence(); this.feedback(result.ok, '名望−15，列国警惕−8；仍需护航防劫', result.reason); });
      this.button(440, y + 73, '改道重建', () => {
        this.pendingCreation ??= this.snapshotDraft();
        this.editingRouteId = route.id;
        this.loadDraft(route);
        this.feedback(true, '已载入原商路；调整端点或货单后确认改道，失败时保留原路。');
      });
      this.button(560, y + 73, '删除', () => {
        this.removal = this.store.previewTradeRouteRemoval(route.id);
        if (!this.removal) this.feedback(false, '', '这条商路已不存在。');
      });
    }
    this.actionTarget = '';
    if (!counts.all) this.text(20, 316, settlements.filter(s => s.unlocked).length < 2 ? '晋升邦国辟矿邑后可立跨邑漕运' : '尚无商路。选择预设或自定货单，建立第一条补给线。');
    else if (!rows.length) this.text(20, 316, '没有符合条件的商路，可选择“全部”查看其他路线。');
    const isMiningSupply = (plan: TradeRouteDraft): boolean => plan.fromId === 'mining_town' && plan.toId === 'capital'
      && plan.outboundCargo.some(cargo => cargo.resource === 'tin' && cargo.amount > 0);
    const illustratedRoute = rows.length === 1 && counts.all === 1 && isMiningSupply(rows[0]!) ? rows[0] : undefined;
    if (illustratedRoute || (!counts.all && !this.editingRouteId && isMiningSupply(draft))) {
      const top = illustratedRoute ? 421 : 346;
      this.renderMiningIllustration(top, this.panelHeight - 53 - top, draft, illustratedRoute,
        name('mining_town'), name('capital'), now, problem,
        !!illustratedRoute && Object.keys(unloadShortfall(illustratedRoute, settlements)).length > 0);
    }
    this.button(20, this.panelHeight - 39, '上一页', () => { this.page--; }, this.page > 0);
    this.text(115, this.panelHeight - 33, `${this.page + 1} / ${pages} 页 · ${counts[this.filter]} 条`);
    this.button(330, this.panelHeight - 39, '下一页', () => { this.page++; }, this.page + 1 < pages);
    const filters = [['all', '全部'], ['paused', '暂停'], ['unloading', '待卸'], ['shortage', '缺货']] as const;
    filters.forEach(([id, title], index) => {
      this.button(430 + index * 115, this.panelHeight - 39,
        `${this.filter === id ? '✓ ' : ''}${title} ${counts[id]}`, () => { this.filter = id; this.page = 0; });
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.hide();
    for (const event of this.events) this.store.off(event, this.onRefresh);
    this.store.off(STATE_EVENTS.STATE_REPLACED, this.onStateReplaced);
    this.scene.input.keyboard?.off('keydown-ESC', this.onEscape);
    this.labels.clear();
    this.container.destroy(true);
  }
}

