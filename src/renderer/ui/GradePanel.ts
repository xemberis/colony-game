import Phaser from 'phaser';
import { COLORS, COLORS_HEX, FONTS } from './palette';
import type { GameStore } from '../state/gameStore';
import { STATE_EVENTS } from '../state/gameStore';
import { bindPanelBackdrop, centeredPanel, drawDecorativePanelFrame } from './panelDecoration';
import { panelRefresh } from './panelRefresh';
import { GRADE_RESOURCES, meetsThreshold, meetsSignature } from '../state/countryGrade';
import type { SignatureAchievement } from '../data/countryGrades';
import { BUILDINGS } from '../data/buildings';
import { getBuildingDef } from '../data/buildingRegistry';
import { RESOURCE_LABEL } from './courtFormat';

/**
 * 升格目标面板（中央模态）——P1 信息可视化第二件（2026-08-14）。
 *
 * 点 HUD 国格徽章打开。列出「下一格还差什么」：人口/资源门槛 + 标志成就，逐项打勾。
 * 修复「无头模拟 720 天卡国格 1」暴露的目标不可见问题——
 * 玩家从此永远看得见下一步（C:S 里程碑 / HOI4 焦点树的共同启示）。
 *
 * 已是天下共主时展示圆满文案 + 终局波次提示。
 * 不暂停游戏；点关闭按钮 / 点面板外区关闭。文案半文半白、禁生僻偏字。
 * 销毁：UIScene.shutdown 调 .destroy()。
 */

const PANEL_WIDTH = 560;
const PANEL_HEIGHT = 440;

function signatureUpgradeHint(defId: string): string | null {
  const parents = BUILDINGS.filter(b => b.upgradesTo?.includes(defId)).map(b => b.name);
  if (parents.length === 0) return null;
  if (defId === 'bld_market') {
    return '市集获取：先采纳「通市」国策，再点地图上已建的水井或陶窑即可升级。';
  }
  return `可在地图点击已建的${parents.join('或')}升级建成。`;
}
const PROGRESS_EVENTS = [
  STATE_EVENTS.DAY_TICK, STATE_EVENTS.BUILDING_COMPLETED, STATE_EVENTS.BUILDING_UPGRADED,
  STATE_EVENTS.BUILDING_REMOVED, STATE_EVENTS.BUILDING_RELOCATED,
] as const;

interface GradeItemTexts {
  label: Phaser.GameObjects.Text;
  value: Phaser.GameObjects.Text;
  gap: Phaser.GameObjects.Text;
  mark: Phaser.GameObjects.Text;
}

export class GradePanel {
  private readonly scene: Phaser.Scene;
  private readonly store: GameStore;
  private readonly container: Phaser.GameObjects.Container;
  private readonly overlayBg: Phaser.GameObjects.Graphics;
  private readonly overlayZone: Phaser.GameObjects.Zone;
  private readonly bgGfx: Phaser.GameObjects.Graphics;
  private readonly titleText: Phaser.GameObjects.Text;
  private readonly currentText: Phaser.GameObjects.Text;
  private readonly nextTitleText: Phaser.GameObjects.Text;
  private readonly nextBlurbText: Phaser.GameObjects.Text;
  private readonly itemTexts: GradeItemTexts[] = [];
  private readonly footerText: Phaser.GameObjects.Text;
  private readonly peopleAction?: Phaser.GameObjects.Text;
  private readonly ratesAction?: Phaser.GameObjects.Text;
  private readonly closeBg: Phaser.GameObjects.Graphics;
  private readonly closeLabel: Phaser.GameObjects.Text;
  private readonly closeZone: Phaser.GameObjects.Zone;
  private isOpen = false;
  private destroyed = false;
  private lastRenderKey = '';
  private lastFastSnap?: {
    progress: ReturnType<GameStore['getGradeProgress']>;
    atLimit: boolean;
    housingCap: number;
  };

  private readonly schedule = panelRefresh(() => this.isOpen, () => this.refresh());
  private onReplaced = (): void => { this.lastRenderKey = ''; this.lastFastSnap = undefined; if (this.isOpen) this.refresh(); };

  constructor(scene: Phaser.Scene, store: GameStore, actions?: { people(): void; rates(): void }) {
    this.scene = scene;
    this.store = store;
    this.container = scene.add.container(0, 0).setScrollFactor(0).setDepth(2000).setVisible(false);

    this.overlayBg = scene.add.graphics();
    this.overlayZone = scene.add.zone(0, 0, 1, 1).setOrigin(0, 0).setInteractive();
    bindPanelBackdrop(this.overlayZone, scene.scale, PANEL_WIDTH, PANEL_HEIGHT, () => this.close());
    this.container.add([this.overlayBg, this.overlayZone]);

    this.bgGfx = scene.add.graphics();
    this.container.add(this.bgGfx);

    this.titleText = scene.add.text(0, 0, '国格 · 升格之途', {
      ...FONTS.panelHeading, color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.currentText = scene.add.text(0, 0, '', {
      ...FONTS.body, color: '#F5ECD7',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.nextTitleText = scene.add.text(0, 0, '', {
      ...FONTS.body, color: '#C9A84C', fontStyle: 'bold',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.nextBlurbText = scene.add.text(0, 0, '', {
      ...FONTS.small, color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add([this.titleText, this.currentText, this.nextTitleText, this.nextBlurbText]);

    for (let i = 0; i < 5; i++) {
      const label = scene.add.text(0, 0, '', {
        ...FONTS.body, color: '#F5ECD7',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const value = scene.add.text(0, 0, '', {
        ...FONTS.body, color: '#E6DCC3',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const mark = scene.add.text(0, 0, '', {
        ...FONTS.body, fontStyle: 'bold',
      } as Phaser.Types.GameObjects.Text.TextStyle);
      const gap = scene.add.text(0, 0, '', { ...FONTS.body, color: COLORS_HEX.LACQUER_ALERT });
      this.itemTexts.push({ label, value, gap, mark });
      this.container.add([label, value, gap, mark]);
    }

    this.footerText = scene.add.text(0, 0, '', {
      ...FONTS.small, color: COLORS_HEX.PAPER_DIM, lineSpacing: 3,
      wordWrap: { width: PANEL_WIDTH - 40, useAdvancedWrap: true },
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.footerText);
    if (actions) {
      this.peopleAction = this.makeAction('查看人口', actions.people);
      this.ratesAction = this.makeAction('本邑出入', actions.rates);
    }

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

    this.layout();

    store.on(STATE_EVENTS.RESOURCES_CHANGED, this.schedule.onResources);
    store.on(STATE_EVENTS.GRADE_CHANGED, this.schedule.onResources);
    for (const event of PROGRESS_EVENTS) store.on(event, this.schedule.afterSettlement);
    store.on(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
  }

  private makeAction(label: string, run: () => void): Phaser.GameObjects.Text {
    const button = this.scene.add.text(0, 0, label, {
      ...FONTS.body, color: COLORS_HEX.INK, backgroundColor: COLORS_HEX.GOLD,
      padding: { x: 18, y: 10 },
    }).setInteractive({ useHandCursor: true });
    button.on('pointerdown', (_p: unknown, _x: number, _y: number, event?: Phaser.Types.Input.EventData) => {
      event?.stopPropagation();
      if (!this.isOpen || this.destroyed || this.store.hasPauseHolders()) return;
      this.close();
      run();
    });
    this.container.add(button);
    return button;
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

    let cy = y + 56;
    this.currentText.setPosition(x + 20, cy); cy += 30;
    this.nextTitleText.setPosition(x + 20, cy); cy += 30;
    this.nextBlurbText.setPosition(x + 20, cy); cy += 34;
    for (const t of this.itemTexts) {
      t.label.setPosition(x + 24, cy);
      t.value.setPosition(x + 240, cy);
      t.gap.setPosition(x + 370, cy);
      t.mark.setPosition(x + w - 52, cy);
      cy += 30;
    }
    this.footerText.setPosition(x + 20, cy);
    this.peopleAction?.setPosition(x + 20, y + h - 64);
    this.ratesAction?.setPosition(x + 144, y + h - 64);
  }

  /** 标志成就的人类可读名（建筑名/国策名/朝令名/邦交语义）。 */
  private signatureName(s: SignatureAchievement): string {
    switch (s.kind) {
      case 'building': return getBuildingDef(s.id)?.name ?? s.label;
      case 'policy': return this.store.getPolicies().find(p => p.id === s.id)?.name ?? s.label;
      case 'decree': return this.store.getDecrees().find(d => d.id === s.id)?.name ?? s.label;
      case 'diplomacy': return '列国皆与我修好';
      default: return s.label;
    }
  }

  private refresh(): void {
    this.schedule.cancel();
    if (this.destroyed) return;
    const progress = this.store.getGradeProgress();
    const atLimit = this.store.isAtCalendarLimit();
    const housingCap = this.store.getHousingCap();
    const snap = this.lastFastSnap;
    if (snap && snap.progress === progress && snap.atLimit === atLimit && snap.housingCap === housingCap) {
      return;
    }
    this.lastFastSnap = { progress, atLimit, housingCap };
    const cur = progress.current;
    const next = progress.next;
    const input = progress.input;

    if (!next) {
      const key = `max|${cur.level}`;
      if (key === this.lastRenderKey) return;
      this.lastRenderKey = key;
      this.currentText.setText('当前：' + cur.name + (cur.level > 0 ? '（第 ' + cur.level + ' 格）' : ''));
      // 已是天下共主：圆满 + 终局提示
      this.nextTitleText.setText('已至「天下共主」，山河任君纵横');
      this.nextBlurbText.setText(cur.ascendBlurb);
      for (const t of this.itemTexts) {
        t.label.setText(''); t.value.setText(''); t.gap.setText(''); t.mark.setText('');
      }
      this.footerText.setText('登顶之后仍有风浪：每约二十日一波四方来犯，扛过者史书留名。经营无有尽头。');
      this.footerText.setColor('#E6DCC3');
      return;
    }

    const res = input.resources;
    const signatureMet = meetsSignature(next.signature, input);
    const sigName = next.signature ? this.signatureName(next.signature) : '';
    let resKey = '';
    for (let i = 0; i < GRADE_RESOURCES.length; i++) {
      const rid = GRADE_RESOURCES[i]!;
      if (next.threshold[rid] !== undefined) resKey += `${Math.floor(res[rid] ?? 0)},`;
    }
    const key = `${cur.level}|${next.level}|${Math.floor(input.population)}|${resKey}|${signatureMet ? 1 : 0}|${sigName}|${progress.recoveryDaysLeft}|${atLimit ? 1 : 0}|${housingCap}`;
    if (key === this.lastRenderKey) return;
    this.lastRenderKey = key;

    this.currentText.setText('当前：' + cur.name + (cur.level > 0 ? '（第 ' + cur.level + ' 格）' : '')
      + '　按全国人口和王都库存核算');

    this.nextTitleText.setText('下一格 · ' + next.name);
    this.nextBlurbText.setText(next.ascendBlurb);

    // 逐项：人口 / 资源门槛 / 标志成就
    const items: { label: string; met: boolean; value: string; gap: string }[] = [];
    const addTarget = (label: string, have: number, need: number) => {
      items.push({ label, met: have >= need, value: Math.floor(have) + ' / ' + need,
        gap: have >= need ? '' : '还差 ' + Math.ceil(need - have) });
    };
    addTarget('人口', input.population, next.threshold.population);
    for (const rid of GRADE_RESOURCES) {
      const need = next.threshold[rid];
      if (need !== undefined) addTarget(RESOURCE_LABEL[rid] ?? rid, res[rid] ?? 0, need);
    }
    if (next.signature) {
      items.push({
        label: '标志 · ' + next.signature.label,
        met: signatureMet,
        gap: signatureMet ? '' : next.signature.kind === 'building' ? '需建成运作' : '未达成',
        value: sigName,
      });
    }

    for (let i = 0; i < this.itemTexts.length; i++) {
      const t = this.itemTexts[i]!;
      const item = items[i];
      if (!item) { t.label.setText(''); t.value.setText(''); t.gap.setText(''); t.mark.setText(''); continue; }
      t.label.setText(item.label);
      t.value.setText(item.value);
      t.gap.setText(item.gap);
      t.mark.setText(item.met ? '✓' : '✗');
      t.mark.setColor(item.met ? COLORS_HEX.LACQUER_POSITIVE : COLORS_HEX.LACQUER_ALERT);
      t.value.setColor(item.met ? '#E6DCC3' : '#F5ECD7');
    }

    // 门槛与标志的独立达成状态（供页脚明示缺什么）
    const thresholdMet = meetsThreshold(next.threshold, input);
    let footer: string;
    this.footerText.setColor(COLORS_HEX.GOLD);
    if (this.store.isAtCalendarLimit()) {
      footer = '日历已到上限，本局不会再结算升格。';
    } else if (progress.recoveryDaysLeft > 0) {
      footer = `危机恢复还需 ${progress.recoveryDaysLeft} 日，暂缓升格。每日结算时王都的钱或粮至少一项要有结余，同时耗尽会重新计天。`;
      this.footerText.setColor(COLORS_HEX.LACQUER_ALERT);
    } else if (thresholdMet && signatureMet) {
      footer = '条件已齐，下一日结算时仍达标即可升格。';
      this.footerText.setColor(COLORS_HEX.LACQUER_POSITIVE);
    } else if (!thresholdMet) {
      const missingHousing = input.population < next.threshold.population
        ? next.threshold.population - this.store.getHousingCap() : 0;
      const base = missingHousing > 0 ? `居室还需容纳 ${missingHousing} 人才能达到目标，先建民居或升级住房。`
        : input.population < next.threshold.population ? '居室足够。查看人口与口粮，粮食不足时先安排备粮。'
        : '人口已够。核对王都收支和库存，外邑物资需先运回。';
      const marketHint = !signatureMet && next.signature?.kind === 'building' && next.signature.id === 'bld_market'
        ? signatureUpgradeHint(next.signature.id) : null;
      footer = marketHint ? `${base}\n${marketHint}` : base;
    } else {
      const sigHint = next.signature?.kind === 'building' ? signatureUpgradeHint(next.signature.id) : null;
      footer = sigHint ? `资财已足，唯欠标志一事。${sigHint}` : '资财已足，唯欠标志一事。请完成表中所列目标。';
    }
    this.footerText.setText(footer);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.isOpen = false;
    this.schedule.cancel();
    this.store.off(STATE_EVENTS.RESOURCES_CHANGED, this.schedule.onResources);
    this.store.off(STATE_EVENTS.GRADE_CHANGED, this.schedule.onResources);
    for (const event of PROGRESS_EVENTS) this.store.off(event, this.schedule.afterSettlement);
    this.store.off(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    this.container.destroy(true);
  }
}
