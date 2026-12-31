import Phaser from 'phaser';
import { panelRefresh } from './panelRefresh';
import { bindPanelClick } from './panelClick';
import { COLORS, COLORS_HEX, FONTS } from './palette';
import { isValidResourceId, RESOURCE_LABEL } from '../data/resourceRegistry';
import { CONVERSION_REQUIRES, DEFAULT_STARVATION, type PopulationClass } from '../data/populationClass';
import { getBuildingDef } from '../data/buildingRegistry';
import type { GameStore } from '../state/gameStore';
import { STATE_EVENTS } from '../state/gameStore';
import { applyStarvation } from '../state/populationClassSystem';
import { bindPanelBackdrop, centeredPanel, drawDecorativePanelFrame } from './panelDecoration';

/**
 * 人口详情面板（中央模态）——2026-06-17 加。
 *
 * 点 HUD 顶栏「民」token 打开。把顶栏放不下的细节一次讲清：
 *   - 总口 / 居室（当前 / 住房上限）
 *   - 今日趋势：▲ 约 +X（粮足生养）/ ━ 居室已满 / ▼ 仓廪将罄 / ─ 暂无增减
 *   - 农 / 工 / 兵 / 士 四阶层：各自人数 + 在岗 · 闲
 *   - 粮储约够几日（<3 日飘红）/ 居室余量
 *
 * 不暂停游戏；点关闭按钮 / 点面板外区关闭。文案半文半白、禁生僻偏字。
 * 销毁：UIScene.shutdown 调 .destroy()。
 */

const PANEL_WIDTH = 560;
const PANEL_HEIGHT = 496;

interface ConversionActionDef {
  rowIndex: number;
  from: PopulationClass;
  to: PopulationClass;
  label: string;
  srcLabel: string;
}

const CONVERSION_ACTIONS: readonly ConversionActionDef[] = [
  { rowIndex: 1, from: 'farmer', to: 'worker', label: '转工 +1', srcLabel: '农' },
  { rowIndex: 2, from: 'farmer', to: 'soldier', label: '募兵 +1', srcLabel: '农' },
  { rowIndex: 3, from: 'worker', to: 'scholar', label: '举士 +1', srcLabel: '工' },
];

const CLASS_SHORT: Record<PopulationClass, string> = {
  farmer: '农', worker: '工', soldier: '兵', scholar: '士',
};

function shortageWarning(s: ReturnType<GameStore['getPopulationStatus']>): string {
  if (!s.shortageDays) return '王都空仓，若明日口粮不足将开始计缺粮日数';
  const days = s.shortageDays;
  const prefix = `连续缺粮 ${days} 日`;
  const left = DEFAULT_STARVATION.graceDays - days;
  if (left > 1) return `${prefix}　再缺 ${left} 日将减员或损民心`;
  // 按当前人数且下次仍缺粮预演，沿用结算中的最低人口、分段流散和民心规则。
  const { peopleLost, moralePenalty } = applyStarvation(s.classes, days + 1);
  const risk = [peopleLost ? `约流散 ${peopleLost} 人` : '', moralePenalty ? `民心 -${moralePenalty}` : ''];
  return `${prefix}　明日若仍缺粮，${risk.filter(Boolean).join('、')}`;
}
const MISSING_LABELS: Record<string, string> = {
  market: '市集未及', well: '水井未及', culture: '学宫或祖庙未及', elegance: '清雅不足',
};
const HOUSING_EVENTS = [
  STATE_EVENTS.ROAD_CHANGED, STATE_EVENTS.BUILDING_COMPLETED, STATE_EVENTS.BUILDING_RELOCATED,
  STATE_EVENTS.BUILDING_UPGRADED, STATE_EVENTS.BUILDING_REMOVED,
];

const CLASS_ROWS: { key: 'farmer' | 'worker' | 'soldier' | 'scholar'; name: string; verb: string }[] = [
  { key: 'farmer', name: '农 民', verb: '耕作' },
  { key: 'worker', name: '工 匠', verb: '劳作' },
  { key: 'soldier', name: '兵 士', verb: '戍守' },
  { key: 'scholar', name: '士 人', verb: '任职' },
];

export class PopulationPanel {
  private readonly scene: Phaser.Scene;
  private readonly store: GameStore;
  private readonly container: Phaser.GameObjects.Container;
  private readonly overlayBg: Phaser.GameObjects.Graphics;
  private readonly overlayZone: Phaser.GameObjects.Zone;
  private readonly bgGfx: Phaser.GameObjects.Graphics;
  private readonly titleText: Phaser.GameObjects.Text;
  private readonly summaryText: Phaser.GameObjects.Text;
  private readonly trendText: Phaser.GameObjects.Text;
  private readonly tableHeader: Phaser.GameObjects.Text;
  private readonly rowTexts: Phaser.GameObjects.Text[] = [];
  private readonly conversionButtons: { def: ConversionActionDef; button: Phaser.GameObjects.Text; cancel: () => void; enabled: boolean }[] = [];
  private readonly conversionText: Phaser.GameObjects.Text;
  private readonly footerText: Phaser.GameObjects.Text;
  private readonly eleganceText: Phaser.GameObjects.Text;
  private readonly housingText: Phaser.GameObjects.Text;
  private readonly upgradeLabel: Phaser.GameObjects.Text;
  private readonly upgradeZone: Phaser.GameObjects.Zone;
  private readonly planLabel: Phaser.GameObjects.Text;
  private readonly planZone: Phaser.GameObjects.Zone;
  private readonly supplyButton?: Phaser.GameObjects.Text;
  private readonly cancelSupplyPress?: () => void;
  private upgrading = false;
  private eligibleCount = 0;
  private readonly closeBg: Phaser.GameObjects.Graphics;
  private readonly closeLabel: Phaser.GameObjects.Text;
  private readonly closeZone: Phaser.GameObjects.Zone;
  private isOpen = false;
  private destroyed = false;
  private lastRenderKey = '';
  private lastFastSnap?: {
    s: ReturnType<GameStore['getPopulationStatus']>;
    supply: ReturnType<GameStore['getCapitalGrainSupply']>;
    needs: ReturnType<GameStore['getClassNeedsGaps']>;
    queue: ReturnType<GameStore['getConversionQueue']>;
    activeTown: ReturnType<GameStore['getActiveSettlementId']>;
    summary: ReturnType<GameStore['getCityEleganceSummary']>;
    housingInfo: ReturnType<GameStore['getHousingUpgradeSummary']>;
    reqMask: number;
  };

  private readonly schedule = panelRefresh(() => this.isOpen, () => this.refresh());
  private onReplaced = (): void => { this.lastRenderKey = ''; this.lastFastSnap = undefined; if (this.isOpen) this.refresh(); };

  constructor(scene: Phaser.Scene, store: GameStore, private readonly onFarmPlan?: () => void, onGrainSupply?: () => void) {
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

    this.titleText = scene.add.text(0, 0, '国中之民', {
      ...FONTS.panelHeading, color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.summaryText = scene.add.text(0, 0, '', {
      ...FONTS.body, color: '#F5ECD7',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.trendText = scene.add.text(0, 0, '', {
      ...FONTS.body, color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.tableHeader = scene.add.text(0, 0, '阶层　　人数　　在岗 · 闲', {
      ...FONTS.small, color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.conversionText = scene.add.text(0, 0, '', {
      ...FONTS.small, color: COLORS_HEX.GOLD,
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.footerText = scene.add.text(0, 0, '', {
      ...FONTS.body, color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.eleganceText = scene.add.text(0, 0, '', { ...FONTS.body, color: COLORS_HEX.PAPER_DIM });
    this.housingText = scene.add.text(0, 0, '', { ...FONTS.small, color: COLORS_HEX.PAPER_DIM });
    this.upgradeLabel = scene.add.text(0, 0, '', { ...FONTS.body, color: COLORS_HEX.GOLD }).setOrigin(0.5);
    this.upgradeZone = scene.add.zone(0, 0, 240, 36).setOrigin(0.5).setInteractive({ useHandCursor: true });
    this.upgradeZone.on('pointerdown', (_p: unknown, _x: unknown, _y: unknown, event?: Phaser.Types.Input.EventData) => {
      event?.stopPropagation();
      if (this.eligibleCount === 0 || this.upgrading) return;
      this.upgrading = true;
      try {
        this.store.upgradeAllEligibleHousing();
      } finally {
        this.upgrading = false;
        this.refresh();
      }
    });
    this.container.add([this.titleText, this.summaryText, this.trendText, this.tableHeader, this.conversionText, this.footerText,
      this.eleganceText, this.housingText, this.upgradeLabel, this.upgradeZone]);

    for (let i = 0; i < CLASS_ROWS.length; i++) {
      const t = scene.add.text(0, 0, '', {
        ...FONTS.body, color: '#F5ECD7',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      this.rowTexts.push(t);
      this.container.add(t);
    }

    for (const def of CONVERSION_ACTIONS) {
      const button = scene.add.text(0, 0, def.label, {
        ...FONTS.small, color: COLORS_HEX.GOLD, backgroundColor: '#5D4037', padding: { x: 8, y: 3 },
      } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(1, 0.5).setInteractive({ useHandCursor: true });
      const entry = { def, button, cancel: () => {}, enabled: false };
      entry.cancel = bindPanelClick(button, () => {
        if (!this.isOpen || this.destroyed || !entry.enabled) return;
        if (this.store.startConversion(def.from, def.to, 1)) this.refresh();
      });
      this.conversionButtons.push(entry);
      this.container.add(button);
    }

    // 关闭按钮
    this.closeBg = scene.add.graphics();
    this.closeLabel = scene.add.text(0, 0, '×', {
      ...FONTS.panelHeading, color: '#F5ECD7', fontStyle: 'bold',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0.5);
    this.closeZone = scene.add.zone(0, 0, 28, 28).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    this.closeZone.on('pointerdown', (_p: Phaser.Input.Pointer, _x: number, _y: number, e: Phaser.Types.Input.EventData) => {
      e.stopPropagation();
      this.close();
    });
    this.container.add([this.closeBg, this.closeLabel, this.closeZone]);

    this.planLabel = scene.add.text(0, 0, '', { ...FONTS.body, color: COLORS_HEX.GOLD }).setOrigin(0.5);
    this.planZone = scene.add.zone(0, 0, 180, 36).setOrigin(0.5).setInteractive({ useHandCursor: true });
    this.planZone.on('pointerdown', (_p: unknown, _x: unknown, _y: unknown, e?: Phaser.Types.Input.EventData) => {
      e?.stopPropagation();
      if (!this.isOpen || this.destroyed || !this.onFarmPlan || this.store.getActiveSettlementId() !== 'capital') return;
      this.close();
      this.onFarmPlan();
    });
    this.container.add([this.planLabel, this.planZone]);
    if (onGrainSupply) {
      this.supplyButton = scene.add.text(0, 0, '', {
        ...FONTS.small, color: COLORS_HEX.PAPER, backgroundColor: '#5D4037', padding: { x: 10, y: 8 },
      } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(1, 0.5).setVisible(false).setInteractive({ useHandCursor: true });
      this.cancelSupplyPress = bindPanelClick(this.supplyButton, () => {
        if (!this.isOpen || this.destroyed || !this.store.getCapitalGrainSupply()) return;
        this.close();
        onGrainSupply();
      });
      this.container.add(this.supplyButton);
    }

    this.layout();

    store.on(STATE_EVENTS.RESOURCES_CHANGED, this.schedule.onResources);
    store.on(STATE_EVENTS.DAY_TICK, this.schedule.afterSettlement);
    store.on(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    store.on(STATE_EVENTS.SETTLEMENT_SWITCHED, this.onReplaced);
    store.on(STATE_EVENTS.TRADE_ROUTE_CHANGED, this.schedule.afterSettlement);
    store.on(STATE_EVENTS.SETTLEMENT_UNLOCKED, this.schedule.afterSettlement);
    for (const event of HOUSING_EVENTS) store.on(event, this.schedule.afterSettlement);
  }

  open(): void {
    if (this.destroyed || this.isOpen) return;
    this.isOpen = true;
    this.container.setVisible(true);
    this.layout();
    this.refresh();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.cancelSupplyPress?.();
    for (const entry of this.conversionButtons) entry.cancel();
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
    this.supplyButton?.setPosition(x + w - 60, y + 29);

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

    let cy = y + 60;
    this.summaryText.setPosition(x + 20, cy); cy += 30;
    this.trendText.setPosition(x + 20, cy); cy += 34;
    this.tableHeader.setPosition(x + 20, cy); cy += 28;
    const rowStartY = cy;
    for (const t of this.rowTexts) { t.setPosition(x + 24, cy); cy += 32; }
    for (const entry of this.conversionButtons) {
      entry.button.setPosition(x + w - 20, rowStartY + entry.def.rowIndex * 32 + 10);
    }
    this.conversionText.setPosition(x + 20, cy + 2);
    cy += 26;
    this.footerText.setPosition(x + 20, cy);
    this.eleganceText.setPosition(x + 20, cy + 30);
    this.housingText.setPosition(x + 20, cy + 58);
    const buttonY = y + h - 38;
    const upgradeX = x + w / 2 + (this.onFarmPlan ? 100 : 0);
    this.upgradeZone.setPosition(upgradeX, buttonY);
    this.upgradeLabel.setPosition(upgradeX, buttonY);
    this.bgGfx.lineStyle(1, COLORS.GOLD_DIM, 1);
    this.bgGfx.strokeRect(upgradeX - 120, buttonY - 18, 240, 36);
    if (this.onFarmPlan) {
      const planX = x + w / 2 - 130;
      this.planZone.setPosition(planX, buttonY);
      this.planLabel.setPosition(planX, buttonY);
      this.bgGfx.strokeRect(planX - 90, buttonY - 18, 180, 36);
    }
  }

  private refresh(): void {
    this.schedule.cancel();
    if (this.destroyed || this.upgrading) return;
    const s = this.store.getPopulationStatus();
    const supply = this.supplyButton ? this.store.getCapitalGrainSupply() : null;
    const needs = this.store.getClassNeedsGaps();
    const queue = this.store.getConversionQueue();
    const activeTown = this.store.getActiveSettlementId();
    const summary = this.store.getCityEleganceSummary();
    const housingInfo = this.store.getHousingUpgradeSummary();

    let reqMask = 0;
    for (let i = 0; i < this.conversionButtons.length; i++) {
      const def = this.conversionButtons[i]!.def;
      const req = CONVERSION_REQUIRES[`${def.from}->${def.to}`];
      if (!req || this.store.hasWorkingBuilding(req)) reqMask |= (1 << i);
    }
    const snap = this.lastFastSnap;
    if (
      snap
      && queue.length === 0
      && snap.s === s
      && snap.supply === supply
      && snap.needs === needs
      && snap.queue === queue
      && snap.activeTown === activeTown
      && snap.summary === summary
      && snap.housingInfo === housingInfo
      && snap.reqMask === reqMask
    ) {
      return;
    }
    this.lastFastSnap = queue.length === 0
      ? { s, supply, needs, queue, activeTown, summary, housingInfo, reqMask }
      : undefined;

    let key = `${s.total}|${s.cap}|${s.laborGap}|${s.idle}|${s.shortageDays}|${s.reason}|${s.dailyRaw}|${Number.isFinite(s.grainDays) ? Math.floor(s.grainDays * 10) : 'inf'}|${s.grainCharge}|${activeTown}|${summary.total},${summary.influencePerTenDays}|${housingInfo.eligible},${housingInfo.candidates},${housingInfo.missing.map(m => `${m.reason}:${m.count}`).join(',')}|${supply ? `${supply.name}:${supply.available}` : ''}|`;
    for (let i = 0; i < CLASS_ROWS.length; i++) {
      const k = CLASS_ROWS[i]!.key;
      key += `${s.classes[k] ?? 0}/${s.occupation[k] ?? 0}/${(needs[k] ?? []).join(',')};`;
    }
    key += `|${queue.map(o => `${o.from}>${o.to}:${o.count}:${o.daysRemaining}`).join(',')}|${reqMask}`;
    const reqFlags: boolean[] = [];
    for (let i = 0; i < this.conversionButtons.length; i++) {
      reqFlags.push((reqMask & (1 << i)) !== 0);
    }
    if (key === this.lastRenderKey) return;
    this.lastRenderKey = key;

    if (this.supplyButton) {
      this.supplyButton.setVisible(!!supply);
      if (supply) this.supplyButton.setText(`调粮至王都预览 · ${supply.name}粮 ${supply.available} ›`);
    }

    const labor = s.laborGap > 0 ? `用工缺 ${s.laborGap} 人` : `闲置 ${s.idle} 人`;
    this.summaryText.setText(`全国总口 ${s.total} 人　${labor}　可安居 ${s.cap} 人`);

    let trend: string;
    let trendColor: string;
    if (s.shortageDays > 0 || s.reason === 'starve') {
      trend = shortageWarning(s);
      trendColor = COLORS_HEX.LACQUER_ALERT;
    } else if (s.reason === 'grow') {
      const d = Math.round(s.dailyRaw * 10) / 10;
      trend = `今日：▲ 约 +${d} 口（仓有余粮，生养渐旺）`;
      trendColor = '#F5ECD7';
    } else if (s.reason === 'overflow') {
      trend = `今日：▼ 约 ${s.dailyRaw} 口（居室不足，宜增建或晋升住宅）`;
      trendColor = COLORS_HEX.GOLD;
    } else if (s.reason === 'cap') {
      trend = '今日：━ 居室已满，须广厦方能纳新民';
      trendColor = '#C9A84C';
    } else {
      trend = '今日：─ 暂无增减';
      trendColor = '#E6DCC3';
    }
    this.trendText.setText(trend);
    this.trendText.setColor(trendColor);

    for (let i = 0; i < CLASS_ROWS.length; i++) {
      const row = CLASS_ROWS[i]!;
      const total = s.classes[row.key] ?? 0;
      const occ = s.occupation[row.key] ?? 0;
      const idle = Math.max(0, total - occ);
      // A2：阶层需求缺口直显（缺安居/市集/营伍/教化/礼器/足食）
      const gaps = needs[row.key] ?? [];
      const gapText = gaps.length > 0 ? `　缺：${gaps.join('·')}` : '';
      const jobs = occ > total ? `岗位 ${occ} · 缺工 ${occ - total}` : `${row.verb} ${occ} · 闲 ${idle}`;
      this.rowTexts[i]!.setText(
        `${row.name}　${String(total).padStart(3, ' ')}　${jobs}${gapText}`,
      );
    }

    for (let idx = 0; idx < this.conversionButtons.length; idx++) {
      const entry = this.conversionButtons[idx]!;
      const { def, button } = entry;
      const req = CONVERSION_REQUIRES[`${def.from}->${def.to}`];
      const hasReq = reqFlags[idx]!;
      const srcIdle = (s.classes[def.from] ?? 0) - (s.occupation[def.from] ?? 0);
      if (!hasReq) {
        entry.enabled = false;
        const reqName = (req && getBuildingDef(req)?.name) || '前置';
        button.setText(`需${reqName}`).setColor(COLORS_HEX.PAPER_DIM);
        button.setBackgroundColor?.(COLORS_HEX.INK);
      } else if (srcIdle < 1) {
        entry.enabled = false;
        button.setText(`${def.srcLabel}闲不足`).setColor(COLORS_HEX.PAPER_DIM);
        button.setBackgroundColor?.(COLORS_HEX.INK);
      } else {
        entry.enabled = true;
        button.setText(def.label).setColor(COLORS_HEX.GOLD);
        button.setBackgroundColor?.('#5D4037');
      }
    }

    if (queue.length > 0) {
      const parts = queue.slice(0, 3).map(o => `${CLASS_SHORT[o.from]}→${CLASS_SHORT[o.to]} ${o.count}人(余${o.daysRemaining}日)`);
      this.conversionText.setText(`转职在途：${parts.join('　')}${queue.length > 3 ? ' …' : ''}`);
    } else {
      this.conversionText.setText('');
    }

    const room = s.cap - s.total;
    const grainLine = !Number.isFinite(s.grainDays) ? '暂无口粮消耗'
      : s.grainDays <= 0 ? '王都粮储已空'
      : s.grainDays < 1 ? '王都粮储不足一日'
      : `王都储粮可供 ${Math.floor(s.grainDays)} 整日`;
    const housing = room < 0 ? `尚缺 ${-room} 人居室` : `尚可安居 ${room} 人`;
    const charge = s.grainCharge ? `口粮 ${s.grainCharge}/日　` : '';
    this.footerText.setText(`${charge}${grainLine}　${housing}`);
    const canPlan = this.onFarmPlan && activeTown === 'capital';
    this.planZone.setVisible(!!canPlan);
    this.planLabel.setText(canPlan ? '备粮试算' : this.onFarmPlan ? '回王都后可试算' : '');
    this.planLabel.setColor(canPlan ? COLORS_HEX.GOLD : COLORS_HEX.LACQUER_MUTED);
    this.footerText.setColor(Number.isFinite(s.grainDays) && s.grainDays < 3 ? COLORS_HEX.LACQUER_ALERT : COLORS_HEX.PAPER_DIM);
    this.eleganceText.setText(`本邑清雅：${summary.total}　每旬名望 +${summary.influencePerTenDays}`);
    const { eligible, candidates, missing } = housingInfo;
    this.eligibleCount = eligible;
    // 同数时保留各条件首次出现的顺序，只在展示时排列。
    const blockers = [...missing].sort((a, b) => b.count - a.count).slice(0, 2).map(({ reason, count }) => {
      const label = isValidResourceId(reason) ? `缺${RESOURCE_LABEL[reason]}` : MISSING_LABELS[reason] ?? '条件未足';
      return `${label} ${count} 栋`;
    });
    this.housingText.setText(!candidates ? '本邑暂无可晋升的在役住宅。'
      : blockers.length ? `本邑晋升受阻：${blockers.join('、')}（逐项计数）`
      : '本邑住宅逐户达标，开工时依次扣料。');
    this.upgradeLabel.setText(this.eligibleCount
      ? `一键晋升达标住宅（${this.eligibleCount}）`
      : '× 暂不可晋升');
    this.upgradeLabel.setColor(this.eligibleCount ? COLORS_HEX.GOLD : COLORS_HEX.PAPER_DIM);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelSupplyPress?.();
    for (const entry of this.conversionButtons) entry.cancel();
    this.schedule.cancel();
    this.store.off(STATE_EVENTS.RESOURCES_CHANGED, this.schedule.onResources);
    this.store.off(STATE_EVENTS.DAY_TICK, this.schedule.afterSettlement);
    this.store.off(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    this.store.off(STATE_EVENTS.SETTLEMENT_SWITCHED, this.onReplaced);
    this.store.off(STATE_EVENTS.TRADE_ROUTE_CHANGED, this.schedule.afterSettlement);
    this.store.off(STATE_EVENTS.SETTLEMENT_UNLOCKED, this.schedule.afterSettlement);
    for (const event of HOUSING_EVENTS) this.store.off(event, this.schedule.afterSettlement);
    this.container.destroy(true);
  }
}
