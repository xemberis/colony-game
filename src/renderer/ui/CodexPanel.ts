import Phaser from 'phaser';
import { COLORS, COLORS_HEX, FONTS } from './palette';
import { drawDecorativePanelFrame } from './panelDecoration';
import { bindPanelClick } from './panelClick';
import type { GameStore } from '../state/gameStore';
import { CLASS_CONSUMPTION, DEFAULT_STARVATION } from '../data/populationClass';
import { CourtChoiceJournal } from './courtChoiceJournal';

/**
 * CodexPanel：典册（新手引导 / 百科）——随时可查的说明书。
 *
 * 邦国录系统繁多（资源/建筑/国策朝令/国格/军事将领/阶层博弈/大业/经济供养），新手极易懵。
 * 本面板左侧主题列表 + 右侧大白话讲解，打开时游戏时停。由顶栏「?」按钮打开。
 * 经营页引用当前口粮和余量。跳转只打开目标面板，不替玩家确认或扣料。
 */

const PANEL_W = 700;
const PANEL_H = 540;
const LIST_W = 150;

interface Topic { title: string; body: string; shortcuts?: boolean; showGrain?: boolean }
interface CodexActions { plan(): void; save(): void }

const TOPICS: Topic[] = [
  {
    title: '上手指引',
    shortcuts: true,
    body:
      '从聚落起步，先解决吃住，再谋升格。\n\n' +
      '1. 点「备粮试算」看还缺几块田。左侧「建造」选农田，移到空地看日产量，点击开工。田建成后才产粮。\n\n' +
      '2. 点顶栏「民」查口粮和闲置劳力。居室已满时，先建民居。点国格徽章查看升格条件。\n\n' +
      '3. 开局暂停，按空格暂停或继续。建造后留意时间。离开前去「档」手动存档，游戏不会自动保存。',
  },
  {
    title: '资源',
    body:
      `粮每天按人口扣减。连续缺粮第 ${DEFAULT_STARVATION.graceDays} 日起会减员或损民心，点「民」看风险。\n` +
      '木 / 石：建造主材。\n' +
      '钱：采纳国策、颁朝令、外交、招募将领都要花。\n' +
      '布 / 铜 / 礼：中后期资源——工匠要布、士兵要铜、礼制要礼器。\n' +
      '民：你的人口=劳力池，建筑会占用劳力（不消耗）。顶栏显示「现有/住房上限」。\n\n' +
      '资源有储量上限（基础 9999），建「仓廪」可提高存储上限。',
  },
  {
    title: '建筑与劳力',
    body:
      '建造：点左侧「建造」栏选建筑，在地图上放置；占用对应数量的「民」（不是消耗）。\n' +
      '升级：点已建建筑可原地升级（纪元式 T1→T2→T3）。\n' +
      '分城开工先扣本邑材料，缺口由王都补齐。\n' +
      '点「拆除工具」后，**左键点建筑即拆**，右键或 ESC 退出。半数材料退回本邑，满仓部分不入库，蓝图无返还。\n\n' +
      '相邻加成：有些建筑挨着会增益（如农田临水井 +30% 粮）。\n' +
      '灰显的建筑=前置已满足但还差国格，会标「需晋X」——升国格后即可建。',
  },
  {
    title: '国策与朝令',
    body:
      '点顶栏「朝堂」打开全屏国策树（打开时游戏暂停）。\n\n' +
      '国策：永久加成，排成分支树，有前置依赖、有的互斥（二选一）。已采纳显 ✓。\n' +
      '朝令：分阶段推进的政令（按天数+花费逐阶完成）。\n\n' +
      '**把鼠标悬停在任意节点上，就能看到它的具体效果**（产出+X%、军力+N 等）——看不懂就先悬停。',
  },
  {
    title: '国格阶梯',
    body:
      '六级：聚落 → 城邑 → 邦国 → 诸侯 → 霸主 → 天下共主。\n\n' +
      '靠人口、钱、以及建成特定建筑来晋级（如升城邑需人口≥30+钱≥80+建市集）。\n' +
      '国格越高，解锁的建筑、国策、兵种越多。\n\n' +
      '**点顶栏国格徽章**可看「升格之途」：下一格还差什么（人口/资源/标志建筑）逐项打勾，缺什么补什么。\n\n' +
      '低谷时（国库+存粮长期双空）会触发危机、可能降格或割地，但不会 Game Over——能翻身。',
  },
  {
    title: '军事与将领',
    body:
      '点顶栏「军务」打开。\n\n' +
      '军力 = 兵阶层人口 + 已解锁兵种（靠兵营/练兵场/马厩/战车坊/禁军府）+ 将领指挥。养兵越强，越能威慑邻国、出征越易胜。\n' +
      '将领：可招募（耗钱，有忠诚度，忠诚太低会叛逃），出征带将有加成。\n' +
      '出征：选目标邦国 + 突袭/威慑/围攻，会真实结算战利品/伤亡/声望。\n' +
      '防御：邻国会「来犯」（提前预警几天）——平时养了兵就守土，没兵就被劫掠。',
  },
  {
    title: '阶层博弈',
    body:
      '人口超过 80 后，国中会出现三大势力：豪强、外戚、士人。\n\n' +
      '他们不时上书提诉求（减赋/封赏/开朝议等），会弹窗让你选「接受」或「拒绝」，各有后果（钱、民心、研究、权力倾向等）。\n' +
      '建「监察台」有助于处理这些诉求。',
  },
  {
    title: '大业（巨型工程）',
    body:
      '点顶栏「大业」打开。\n\n' +
      '铸九鼎 / 作春秋 / 修直道——耗时很长、消耗很大，但完工给强力永久增益（声望、产出、贸易、永镇四方等）。\n' +
      '部分工程需要前置建筑（如铸九鼎/作春秋需先建「太庙」）。这是你后期的终极目标锚点。',
  },
  {
    title: '经济与供养',
    shortcuts: true,
    showGrain: true,
    body:
      `农户每人每日用粮 ${CLASS_CONSUMPTION.farmer.grain}。全体居民的口粮合计后向上取整，每天从王都扣除。\n\n` +
      '中后期供养：工要布、兵要铜、士要钱——这些缺了不会饿死，但会掉民心，记得建蚕桑/铸造、给士发俸。\n\n' +
      '点「粮」查看本邑每日出入。试算会计入在建农田，请留出施工期间的口粮。外邑产粮需要运回王都。',
  },
  {
    title: '操作与界面',
    shortcuts: true,
    body:
      '空闲时按住左键拖动地图，选址时改用中键。滚轮缩放，点右下「⊙」回到开局视野。\n\n' +
      '空格暂停或继续，数字 1、2、3 切换速度。典册打开时暂停，查看人口、收支或存档时仍可计时。按 Esc 关闭典册。\n\n' +
      '游戏不会自动保存。点「档」，选空槽点「存档」，3 秒内再点「保存？」。覆盖前请核对邦名、身份和日期。\n\n' +
      '标题页按 L 继续游戏，用 ↑ ↓ 换槽。若有上一版，按 ← 查看，按 → 返回。读档也要确认两次。',
  },
  { title: '朝议纪事', body: '' },
];
const JOURNAL_TAB = TOPICS.length - 1;

export class CodexPanel {
  private readonly scene: Phaser.Scene;
  private readonly store: GameStore;
  private readonly container: Phaser.GameObjects.Container;
  private readonly overlay: Phaser.GameObjects.Graphics;
  private readonly overlayZone: Phaser.GameObjects.Zone;
  private readonly bg: Phaser.GameObjects.Graphics;
  private readonly title: Phaser.GameObjects.Text;
  private readonly content: Phaser.GameObjects.Text;
  private readonly insideZone: Phaser.GameObjects.Zone;
  private readonly planAction?: Phaser.GameObjects.Text;
  private readonly saveAction?: Phaser.GameObjects.Text;
  private readonly closeBg: Phaser.GameObjects.Graphics;
  private readonly closeText: Phaser.GameObjects.Text;
  private readonly closeZone: Phaser.GameObjects.Zone;
  private tabs: { bg: Phaser.GameObjects.Graphics; txt: Phaser.GameObjects.Text; zone: Phaser.GameObjects.Zone }[] = [];

  private readonly stopWatchingJournal: () => void;
  private readonly cancelClicks: (() => void)[] = [];
  private isOpen = false;
  private holdsPause = false;
  private destroyed = false;
  private selected = 0;
  private static readonly PAUSE_HOLDER = 'codex';

  constructor(
    scene: Phaser.Scene, store: GameStore,
    private readonly journal: CourtChoiceJournal = new CourtChoiceJournal(),
    actions?: CodexActions,
  ) {
    this.scene = scene;
    this.store = store;
    this.container = scene.add.container(0, 0).setScrollFactor(0).setDepth(2000).setVisible(false);
    this.overlay = scene.add.graphics();
    this.overlayZone = scene.add.zone(0, 0, scene.scale.width, scene.scale.height)
      .setOrigin(0, 0).setInteractive({ useHandCursor: false });
    this.cancelClicks.push(bindPanelClick(this.overlayZone, () => this.close()));
    this.container.add([this.overlay, this.overlayZone]);

    this.bg = scene.add.graphics();
    this.insideZone = scene.add.zone(0, 0, PANEL_W, PANEL_H).setOrigin(0, 0).setInteractive();
    this.title = scene.add.text(0, 0, '典册 · 邦国须知', { ...FONTS.title, color: COLORS_HEX.GOLD } as Phaser.Types.GameObjects.Text.TextStyle);
    this.content = scene.add.text(0, 0, '', {
      ...FONTS.body, color: COLORS_HEX.PAPER,
      wordWrap: { width: PANEL_W - LIST_W - 64, useAdvancedWrap: true }, lineSpacing: 6,
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.closeBg = scene.add.graphics();
    this.closeText = scene.add.text(0, 0, '✕', { ...FONTS.body, color: COLORS_HEX.PAPER, fontStyle: 'bold' } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0.5);
    this.closeZone = scene.add.zone(0, 0, 32, 32).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    this.cancelClicks.push(bindPanelClick(this.closeZone, () => this.close()));
    this.container.add([this.bg, this.insideZone, this.title, this.content, this.closeBg, this.closeText, this.closeZone]);
    if (actions) {
      this.planAction = this.makeAction('备粮试算', actions.plan);
      this.saveAction = this.makeAction('去手动存档', actions.save);
    }

    // 左侧主题列表按钮（一次性创建）
    TOPICS.forEach((t, i) => {
      const tbg = scene.add.graphics();
      const txt = scene.add.text(0, 0, t.title, { ...FONTS.body, color: COLORS_HEX.PAPER } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
      const zone = scene.add.zone(0, 0, 1, 1).setOrigin(0, 0).setInteractive({ useHandCursor: true });
      this.cancelClicks.push(bindPanelClick(zone, () => { this.selected = i; this.layout(); }));
      this.container.add([tbg, txt, zone]);
      this.tabs.push({ bg: tbg, txt, zone });
    });
    this.stopWatchingJournal = this.journal.subscribe(() => {
      if (this.isOpen && this.selected === JOURNAL_TAB) this.content.setText(this.journal.format());
    });
  }

  private makeAction(label: string, run: () => void): Phaser.GameObjects.Text {
    const button = this.scene.add.text(0, 0, label, {
      ...FONTS.body, color: COLORS_HEX.INK, backgroundColor: COLORS_HEX.GOLD,
      padding: { x: 18, y: 10 },
    }).setInteractive({ useHandCursor: true });
    this.cancelClicks.push(bindPanelClick(button, () => {
      if (!TOPICS[this.selected]?.shortcuts || !this.canDismiss()) return;
      this.close();
      run();
    }));
    this.container.add(button);
    return button;
  }

  private canDismiss(): boolean {
    return this.isOpen && !this.destroyed && this.store.isSolePauseHolder(CodexPanel.PAUSE_HOLDER);
  }

  closeFromKeyboard(): void {
    if (this.canDismiss()) this.close();
  }

  toggle(): void { this.isOpen ? this.close() : this.open(); }
  open(): void {
    if (this.destroyed || this.isOpen) return;
    this.isOpen = true;
    if (!this.holdsPause) { this.store.requestPause(CodexPanel.PAUSE_HOLDER); this.holdsPause = true; }
    this.layout();
    this.container.setVisible(true);
  }
  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.cancelClicks.forEach(cancel => cancel());
    this.container.setVisible(false);
    if (this.holdsPause) { this.store.releasePause(CodexPanel.PAUSE_HOLDER); this.holdsPause = false; }
  }
  isVisible(): boolean { return this.isOpen && !this.destroyed; }

  layout(): void {
    if (!this.isOpen) return;
    const sw = this.scene.scale.width, sh = this.scene.scale.height;
    const px = Math.floor((sw - PANEL_W) / 2), py = Math.floor((sh - PANEL_H) / 2);
    this.overlay.clear();
    this.overlay.fillStyle(COLORS.BG_INK, 0.6);
    this.overlay.fillRect(0, 0, sw, sh);
    this.overlayZone.setPosition(0, 0).setSize(sw, sh);
    this.insideZone.setPosition(px, py);
    this.bg.clear();
    drawDecorativePanelFrame(this.bg, px, py, PANEL_W, PANEL_H, 'left');
    // 左侧列表底纹
    this.bg.fillStyle(COLORS.WOOD, 0.35);
    this.bg.fillRect(px + 12, py + 60, LIST_W, PANEL_H - 76);
    this.title.setPosition(px + 24, py + 20);
    const cx = px + PANEL_W - 44, cy = py + 16;
    this.closeBg.clear();
    this.closeBg.fillStyle(COLORS.CINNABAR, 0.85);
    this.closeBg.fillRect(cx, cy, 32, 32);
    this.closeText.setPosition(cx + 16, cy + 16);
    this.closeZone.setPosition(cx, cy).setSize(32, 32);

    // 左侧主题按钮
    const listX = px + 16, listY = py + 68, rowH = 40;
    this.tabs.forEach((tab, i) => {
      const y = listY + i * rowH;
      const active = i === this.selected;
      tab.bg.clear();
      tab.bg.fillStyle(active ? COLORS.GOLD : COLORS.WOOD_LIGHT, active ? 0.95 : 0.0);
      if (active) tab.bg.fillRect(listX, y, LIST_W - 8, rowH - 6);
      tab.txt.setColor(active ? COLORS_HEX.INK : COLORS_HEX.PAPER).setPosition(listX + 10, y + (rowH - 6) / 2);
      tab.zone.setPosition(listX, y).setSize(LIST_W - 8, rowH - 6);
    });

    // 右侧内容
    const topic = TOPICS[this.selected]!;
    const textX = px + LIST_W + 36;
    let body = this.selected === JOURNAL_TAB ? this.journal.format() : topic.body;
    if (topic.showGrain) {
      const { grainCharge, grainDays } = this.store.getPopulationStatus();
      const reserve = grainCharge ? `，现粮够 ${Math.floor(grainDays)} 整日（不计新产）` : '';
      body = `王都每日口粮 ${grainCharge}${reserve}。\n\n${body}`;
    }
    this.content.setText(body).setPosition(textX, py + 68);
    const actionY = py + PANEL_H - 66;
    this.planAction?.setVisible(!!topic.shortcuts).setPosition(textX, actionY);
    this.saveAction?.setVisible(!!topic.shortcuts).setPosition(textX + 128, actionY);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopWatchingJournal();
    if (this.holdsPause) { this.store.releasePause(CodexPanel.PAUSE_HOLDER); this.holdsPause = false; }
    this.container.destroy(true);
  }

  topicCount(): number { return TOPICS.length; } // 词表哨兵面（c1002-18：同族测试 hook 已退役，零生产调用方；行为面由真路径例看守）
}
