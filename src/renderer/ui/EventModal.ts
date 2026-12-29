import Phaser from 'phaser';
import { DECISION_PAPER_ART } from '../data/artManifest';
import { COLORS, FONTS, UI } from './palette';
import { REGISTRY_KEYS, registryGet } from './registry';
import type { GameStore } from '../state/gameStore';
import { STATE_EVENTS } from '../state/gameStore';
import type { GameStateEventMap } from '../state/stateEvents';
import type { CourtChoiceJournal } from './courtChoiceJournal';
import type { CourtEvent, CourtEventChoice, CourtEventContext } from '../data/schema';
import { describeEffects } from '../state/modifierDescriber';

function formatChoiceLabel(ch: CourtEventChoice, showPlain: boolean): string {
  const base = showPlain ? (ch.textPlain || ch.text) : (ch.text || ch.textPlain);
  if (!showPlain || !ch.effects?.length || /[+\-−]\d/.test(base)) return base;
  const parts = describeEffects(ch.effects).slice(0, 3);
  return parts.length > 0 ? `${base}（${parts.join('、')}）` : base;
}

/**
 * EventModal：朝议事件对话框。
 *
 * Slice G UI 玩法：
 *   - 监听 store EVENT_TRIGGERED：弹出居中模态，显示当前 pendingEvent 的 title/古文/白话/选项
 *   - 监听 EVENT_RESOLVED：销毁模态
 *   - 古文 / 白话 toggle：右上角小按钮
 *   - 选项按钮：调 store.resolveEvent(idx)
 *   - 倒计时：event.defaultTimeoutDays 天后自动按 choices[0]，UI 在角落显示倒计时
 *   - 模态打开期间自动 setPaused(true)；关闭时恢复 prevPaused（不强制玩家继续）
 *   - 非抉择类（无 choices）：显示 [知道了] 单按钮，点击即 resolveEvent(0) 走默认路径
 *
 * 渲染层：纯 Phaser-native（Container + Graphics + Text + Zone）。深度 = 2000（盖在 HUD 上）。
 *
 * 销毁：UIScene.shutdown 调 .destroy()，会 off store 监听 + destroy container。
 */

const PANEL_WIDTH = 480;
const PANEL_MIN_HEIGHT = 280;
const PANEL_MAX_HEIGHT = 520;

/**
 * 数字键 1..9 的事件名表（c1001-01 重落 c927-07）。字面串表便于普查正则对账；
 * 在册事件最大选项数＝4 ⇒ 9 格有余，真出现 >9 枚时多出的格子保持只有鼠标口、不抛错。
 */
const CHOICE_KEY_EVENTS = [
  'keydown-ONE', 'keydown-TWO', 'keydown-THREE', 'keydown-FOUR', 'keydown-FIVE',
  'keydown-SIX', 'keydown-SEVEN', 'keydown-EIGHT', 'keydown-NINE',
] as const;

interface ChoiceButton {
  bg: Phaser.GameObjects.Graphics;
  text: Phaser.GameObjects.Text;
  zone: Phaser.GameObjects.Zone;
  idx: number;
}

export class EventModal {
  private readonly scene: Phaser.Scene;
  private readonly store: GameStore;
  private readonly container: Phaser.GameObjects.Container;
  private readonly overlay: Phaser.GameObjects.Graphics; // 半透明遮罩（绘制层）
  private readonly overlayZone: Phaser.GameObjects.Zone; // 拦截点击的命中区
  private readonly panelBg: Phaser.GameObjects.Graphics;
  private readonly titleText: Phaser.GameObjects.Text;
  private readonly bodyText: Phaser.GameObjects.Text;
  private readonly countdownText: Phaser.GameObjects.Text;
  private readonly toggleBg: Phaser.GameObjects.Graphics;
  private readonly toggleText: Phaser.GameObjects.Text;
  private readonly toggleZone: Phaser.GameObjects.Zone;
  private buttons: ChoiceButton[] = [];
  /** 2026-06-19：事件插画（有 illustrationKey 且纹理存在时显示在标题上方）。 */
  private illustration: Phaser.GameObjects.Image | null = null;
  private decisionPaper: Phaser.GameObjects.Image | null = null;

  // 键盘口（c1001-01 重落 c927-07）：数字键只「选中」不结算（两步式防误触），ENTER 才落 handleChoice；
  // 未按过数字键时 ENTER 什么都不做（不默认结掉第 0 格）。
  private keyboardChoiceIdx: number | null = null;
  private choiceKeyHandlers: Array<{ ev: string; fn: () => void }> = [];
  private enterKeyHandler: { ev: string; fn: () => void } | null = null;

  private currentEvent: CourtEvent | null = null;
  private activeContext: CourtEventContext | null = null; // Phase3：按状态选中的文本变体（OQ-S3）
  private showPlain = true; // 默认白话；用户可切到古文
  private holdsPause = false; // Slice G hardening：destroy 时若仍 hold 必须释放
  private destroyed = false;
  private static readonly PAUSE_HOLDER = 'event';

  // 监听器引用（destroy 解绑）
  private onTriggered = (): void => this.handleTriggered();
  private onResolved = (payload: GameStateEventMap['state:eventResolved']): void => {
    const event = this.currentEvent;
    if (this.journal && event && payload?.applied && payload.eventId === event.id &&
        Number.isSafeInteger(payload.choiceIdx) && payload.choiceIdx >= 0) {
      const choice = event.choices?.[payload.choiceIdx];
      const context = this.activeContext ?? event.contexts[0];
      if (choice && context) {
        const label = this.showPlain ? (choice.textPlain || choice.text) : (choice.text || choice.textPlain);
        this.journal.record(this.store.getCurrentDay(), context.title, label);
      }
    }
    this.handleResolved();
  };
  private onDayTick = (): void => this.refreshCountdown();
  private onReplaced = (): void => {
    this.journal?.clear();
    // 加载新存档：旧模态关掉；若 hold 着 pause 必须释放（新 state 的 paused 是权威）
    if (this.currentEvent) {
      this.currentEvent = null;
      this.container.setVisible(false);
      this.clearButtons();
      this.releaseHeldPause();
    }
    if (this.store.getPendingEventId() !== null) this.handleTriggered();
  };

  private acquirePause(): void {
    if (this.holdsPause) return;
    this.store.requestPause(EventModal.PAUSE_HOLDER);
    this.holdsPause = true;
  }

  private releaseHeldPause(): void {
    if (!this.holdsPause) return;
    this.store.releasePause(EventModal.PAUSE_HOLDER);
    this.holdsPause = false;
  }

  constructor(scene: Phaser.Scene, store: GameStore, private readonly journal?: CourtChoiceJournal) {
    this.scene = scene;
    this.store = store;
    this.container = scene.add.container(0, 0).setScrollFactor(0).setDepth(2000).setVisible(false);

    this.overlay = scene.add.graphics();
    // 点遮罩不关闭模态（朝议必须做选择），但要吃掉点击避免穿透到 GameScene
    // 用 Zone 做命中区（Phaser.Geom.Rectangle 是 runtime 值，在 node test 环境会拉
    // 起 Phaser.OS 初始化触发 window 引用错误；Zone 自带 hit area 不依赖 Geom）。
    this.overlayZone = scene.add.zone(0, 0, scene.scale.width, scene.scale.height)
      .setOrigin(0, 0)
      .setInteractive({ useHandCursor: false });
    this.container.add([this.overlay, this.overlayZone]);

    this.panelBg = scene.add.graphics();
    this.container.add(this.panelBg);

    this.titleText = scene.add.text(0, 0, '', {
      ...FONTS.title,
      color: '#C9A84C',
      wordWrap: { width: PANEL_WIDTH - 48 },
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.titleText);

    this.bodyText = scene.add.text(0, 0, '', {
      ...FONTS.body,
      color: '#F5ECD7',
      wordWrap: { width: PANEL_WIDTH - 48 },
      lineSpacing: 4,
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.bodyText);

    this.countdownText = scene.add.text(0, 0, '', {
      ...FONTS.small,
      color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle);
    this.container.add(this.countdownText);

    // 古文/白话 toggle
    this.toggleBg = scene.add.graphics();
    this.toggleText = scene.add.text(0, 0, '古文', {
      ...FONTS.small,
      color: '#F5ECD7',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0.5);
    this.toggleZone = scene.add.zone(0, 0, 56, 22).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    this.toggleZone.on('pointerdown', () => this.toggleLanguage());
    this.container.add([this.toggleBg, this.toggleText, this.toggleZone]);

    store.on(STATE_EVENTS.EVENT_TRIGGERED, this.onTriggered);
    store.on(STATE_EVENTS.EVENT_RESOLVED, this.onResolved);
    store.on(STATE_EVENTS.DAY_TICK, this.onDayTick);
    store.on(STATE_EVENTS.STATE_REPLACED, this.onReplaced);

    // 启动时若已经有 pending（开发热重载 / 加载存档场景）
    if (store.getPendingEventId() !== null) this.handleTriggered();
  }

  /** 当一个新事件被触发时，搭模态、暂停游戏；纯氛围轻提示事件直接走顶部 Toast 且不强停 */
  private handleTriggered(): void {
    const evt = this.store.getPendingEvent();
    if (!evt) return;
    if (evt.presentation === 'toast' && (!evt.choices || evt.choices.length === 0)) {
      const ctx = this.store.pickEventContext(evt);
      const toast = registryGet(this.scene.registry, REGISTRY_KEYS.toast);
      const body = ctx ? (ctx.descPlain || ctx.desc) : '';
      toast?.show?.(
        ctx ? `【${ctx.title}】${body}` : evt.id,
        evt.tags.includes('负') ? 'error' : 'info',
        4500,
        'foreground',
      );
      this.store.resolveEvent(0);
      return;
    }
    this.currentEvent = evt;
    this.activeContext = this.store.pickEventContext(evt); // 按当前状态选文本变体
    this.showPlain = true;
    // 用 refcount API：玩家手动暂停态不被覆盖；多模态嵌套时不会互踩
    this.acquirePause();
    this.rebuildButtons();
    this.bindChoiceKeys(); // 绑在 rebuildButtons() 之后＝模态可见期间才挂着
    this.layout();
    this.container.setVisible(true);
  }

  /** 选择落地或被外部 resolve：销毁按钮、隐藏模态、恢复暂停状态 */
  private handleResolved(): void {
    if (!this.currentEvent) return;
    this.currentEvent = null;
    this.container.setVisible(false);
    this.clearButtons();
    this.releaseHeldPause();
  }

  private toggleLanguage(): void {
    if (!this.currentEvent) return;
    this.showPlain = !this.showPlain;
    this.layout();
  }

  private rebuildButtons(): void {
    this.clearButtons();
    if (!this.currentEvent) return;
    const choices: CourtEventChoice[] = this.currentEvent.choices ?? [];
    if (choices.length === 0) {
      // 非抉择事件：单 [知道了] 按钮
      this.buttons.push(this.makeChoiceButton(0, '知道了'));
      return;
    }
    for (let i = 0; i < choices.length; i++) {
      const ch = choices[i]!;
      this.buttons.push(this.makeChoiceButton(i, formatChoiceLabel(ch, this.showPlain)));
    }
  }

  private makeChoiceButton(idx: number, label: string): ChoiceButton {
    const bg = this.scene.add.graphics();
    const text = this.scene.add.text(0, 0, label, {
      ...FONTS.body,
      color: '#F5ECD7',
      fontStyle: 'bold',
      wordWrap: { width: PANEL_WIDTH - 80 },
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0.5);
    const zone = this.scene.add.zone(0, 0, PANEL_WIDTH - 48, 40).setOrigin(0, 0).setInteractive({ useHandCursor: true });
    zone.on('pointerdown', () => this.handleChoice(idx));
    this.container.add([bg, text, zone]);
    return { bg, text, zone, idx };
  }

  private handleChoice(idx: number): void {
    if (!this.currentEvent) return;
    // resolveEvent 会触发 EVENT_RESOLVED → handleResolved 关掉模态
    this.store.resolveEvent(idx);
  }

  // ── 键盘口（c1001-01 重落 c927-07）──────────────────────────────────

  /** 数字键选中：改 keyboardChoiceIdx 并走既有 layout() 重绘高亮（GOLD 实色），不直接结算。 */
  private selectChoiceByKeyboard(i: number): void {
    if (this.store.hasPauseHolder('tutorial')) return;
    this.keyboardChoiceIdx = i;
    this.layout();
  }

  /** ENTER 确认：没按过数字键时什么都不做（不默认结掉第 0 格）。 */
  private confirmKeyboardChoice(): void {
    if (this.keyboardChoiceIdx === null || this.store.hasPauseHolder('tutorial')) return;
    this.handleChoice(this.keyboardChoiceIdx);
  }

  /** 绑定 N＝实有按钮数（上限 9）＋ENTER；每次开模态重置光标。 */
  private bindChoiceKeys(): void {
    const kb = this.scene.input?.keyboard;
    if (!kb) return;
    this.keyboardChoiceIdx = null;
    const n = Math.min(this.buttons.length, CHOICE_KEY_EVENTS.length);
    for (let i = 0; i < n; i++) {
      const ev = CHOICE_KEY_EVENTS[i]!;
      const fn = () => this.selectChoiceByKeyboard(i);
      kb.on(ev, fn);
      this.choiceKeyHandlers.push({ ev, fn });
    }
    const enterFn = () => this.confirmKeyboardChoice();
    const enterEv: string = 'keydown-ENTER'; // 字面串只此一处，off 侧走变量（普查口径＝on 侧 10 处）
    kb.on(enterEv, enterFn);
    this.enterKeyHandler = { ev: enterEv, fn: enterFn };
  }

  /** 解绑在 clearButtons() 内 ⇒ 结清 / 换档（STATE_REPLACED）/ destroy 三条关闭路径全覆盖。 */
  private unbindChoiceKeys(): void {
    const kb = this.scene.input?.keyboard;
    if (!kb) return;
    for (const h of this.choiceKeyHandlers) kb.off(h.ev, h.fn);
    this.choiceKeyHandlers = [];
    if (this.enterKeyHandler) {
      kb.off(this.enterKeyHandler.ev, this.enterKeyHandler.fn);
      this.enterKeyHandler = null;
    }
  }

  private clearButtons(): void {
    this.unbindChoiceKeys(); // 关闭路径（结清/换档/destroy）统一解绑键盘口
    for (const b of this.buttons) {
      b.bg.destroy();
      b.text.destroy();
      b.zone.destroy();
    }
    this.buttons = [];
  }

  private refreshTexts(): void {
    if (!this.currentEvent) return;
    const ctx = this.activeContext ?? this.currentEvent.contexts[0];
    if (!ctx) return;
    this.titleText.setText(ctx.title);
    const body = this.showPlain ? ctx.descPlain : ctx.desc;
    this.bodyText.setText(body);
    // 重渲染按钮文本（古文 / 白话）
    const choices = this.currentEvent.choices ?? [];
    for (let i = 0; i < this.buttons.length; i++) {
      const ch = choices[i];
      if (!ch) continue;
      this.buttons[i]?.text.setText(formatChoiceLabel(ch, this.showPlain));
    }
  }

  private refreshCountdown(): void {
    if (!this.currentEvent) return;
    const timeout = this.currentEvent.defaultTimeoutDays;
    if (timeout === undefined || !this.currentEvent.choices?.length) {
      this.countdownText.setText('');
      return;
    }
    // 正常阅读期间使用暂停状态提示，而不是让玩家误以为倒计时仍在运行。
    if (this.holdsPause && this.store.isPaused()) {
      this.countdownText.setText('（时间已暂停，请选择）');
      return;
    }
    const start = this.store.getPendingEventDayStart();
    if (start === null) {
      this.countdownText.setText('');
      return;
    }
    const elapsed = this.store.getCurrentDay() - start;
    const remaining = Math.max(0, timeout - elapsed);
    this.countdownText.setText(remaining > 0 ? `（${remaining} 日内须答复，否则按首选项）` : '（即将自动按首选项）');
  }

  /** 重新计算位置，每次 layout / show 时调用 */
  layout(): void {
    if (!this.currentEvent) return;
    const sceneW = this.scene.scale.width;
    const sceneH = this.scene.scale.height;
    const ctx = this.activeContext ?? this.currentEvent.contexts[0];
    const choices = this.currentEvent.choices ?? [];
    const buttonsCount = choices.length === 0 ? 1 : choices.length;

    this.refreshTexts();
    this.toggleText.setText(this.showPlain ? '古文' : '白话');
    this.refreshCountdown();

    const key = this.currentEvent.illustrationKey;
    const hasIllus = !!key && this.scene.textures.exists(key);
    if (hasIllus && key && this.currentEvent.illustrationLayout === 'wide' && sceneW >= 900 && sceneH >= 620) {
      this.layoutWideIllustration(key, sceneW, sceneH);
      return;
    }
    this.decisionPaper?.setVisible(false);
    const compactStory = this.currentEvent.illustrationLayout === 'wide';
    const panelW = compactStory ? Math.min(680, Math.max(240, sceneW - 24)) : PANEL_WIDTH;
    this.titleText.setWordWrapWidth?.(panelW - 48, compactStory);
    this.bodyText.setWordWrapWidth?.(panelW - 48, compactStory);
    for (const button of this.buttons) button.text.setWordWrapWidth?.(panelW - 80, compactStory);

    // 文本测量后决定面板高度
    const titleH = this.titleText.displayHeight;
    const bodyH = this.bodyText.displayHeight;
    const heights = this.buttons.map(b => compactStory ? Math.max(40, Math.ceil(b.text.displayHeight) + 14) : 40);
    const buttonsH = (compactStory ? heights.reduce((sum, h) => sum + h, 0) : buttonsCount * 40)
      + (buttonsCount - 1) * 8;
    const padding = 20;
    const sectionGap = 16;
    // 短窗口中的全景图按源比例缩放；旧版 16:9 插画布局不动。
    const compactImageRoom = sceneH - 24 - (2 * padding + titleH + bodyH + buttonsH + 3 * sectionGap + 24);
    const frame = compactStory && hasIllus && key ? this.scene.textures.getFrame?.(key) : undefined;
    const ratio = frame && frame.cutWidth > 0 && frame.cutHeight > 0 ? frame.cutWidth / frame.cutHeight : 16 / 9;
    const illusH = hasIllus
      ? (compactStory ? Math.max(0, Math.min(150, compactImageRoom, (panelW - 2 * padding) / ratio)) : 150)
      : 0;
    const illusW = compactStory ? illusH * ratio : Math.round(illusH * ratio);
    const imgBlock = illusH > 0 ? illusH + sectionGap : 0;
    let panelH = padding + imgBlock + titleH + sectionGap + bodyH + sectionGap + buttonsH + padding + 24; // 24 留给 countdown
    panelH = compactStory ? Math.max(PANEL_MIN_HEIGHT, panelH)
      : Math.min(PANEL_MAX_HEIGHT + imgBlock, Math.max(PANEL_MIN_HEIGHT, panelH));
    // c930-14（案① 子件跟着夹）：面板被夹时 bodyH 同步夹进剩余预算，countdown 等子件堆叠跟夹后几何走，
    // 不再按未夹 raw 累加越出面板底（超长正文的可视截断/滚动属案②另议；floor=0 保证子件恒在面板内）。
    const bodyBudget = panelH - (padding + imgBlock + titleH + sectionGap + sectionGap + buttonsH + padding + 24);
    const bodyHEff = Math.min(bodyH, Math.max(bodyBudget, 0));

    const panelX = Math.floor((sceneW - panelW) / 2);
    const panelY = Math.floor((sceneH - panelH) / 2);

    // 全屏遮罩（重画跟着 sceneSize）
    this.overlay.clear();
    this.overlay.fillStyle(0x000000, 0.55);
    this.overlay.fillRect(0, 0, sceneW, sceneH);
    // 同步命中 zone 尺寸（窗口缩放后仍吃掉穿透点击）
    this.overlayZone.setPosition(0, 0).setSize(sceneW, sceneH);

    // 面板背景 — 三层嵌套（PAPER + GOLD_DIM + WOOD）
    this.panelBg.clear();
    this.panelBg.fillStyle(COLORS.PAPER, 1);
    this.panelBg.fillRect(panelX, panelY, panelW, panelH);
    this.panelBg.lineStyle(UI.panelBorderWidth, COLORS.GOLD_DIM, 1);
    this.panelBg.strokeRect(panelX, panelY, panelW, panelH);
    this.panelBg.lineStyle(UI.panelInnerWoodWidth, COLORS.WOOD_LIGHT, 0.7);
    this.panelBg.strokeRect(panelX + 4, panelY + 4, panelW - 8, panelH - 8);

    // 事件插画（顶部居中 banner）
    if (hasIllus && key && illusH > 0) {
      if (!this.illustration) {
        this.illustration = this.scene.add.image(0, 0, key).setOrigin(0.5, 0);
        this.container.add(this.illustration);
      }
      this.illustration.setTexture(key).setDisplaySize(illusW, illusH)
        .setPosition(panelX + panelW / 2, panelY + padding).setVisible(true);
      this.illustration.setCrop?.();
    } else if (this.illustration) {
      this.illustration.setVisible(false);
    }

    // 标题（插画下方）
    this.titleText.setPosition(panelX + padding, panelY + padding + imgBlock);
    this.titleText.setColor(ctx ? '#3E2723' : '#3E2723');

    // 内容文本
    this.bodyText.setPosition(panelX + padding, panelY + padding + imgBlock + titleH + sectionGap);
    this.bodyText.setColor('#2B2118');

    // 倒计时（紧贴 body 下方）
    this.countdownText.setPosition(panelX + padding, panelY + padding + imgBlock + titleH + sectionGap + bodyHEff + 4);
    this.countdownText.setColor('#6D635B');

    // toggle 按钮（右上角）
    const toggleX = panelX + panelW - 64;
    const toggleY = panelY + 12;
    this.toggleZone.setPosition(toggleX, toggleY).setSize(56, 22);
    this.toggleBg.clear();
    this.toggleBg.fillStyle(COLORS.WOOD, 0.9);
    this.toggleBg.fillRect(toggleX, toggleY, 56, 22);
    this.toggleBg.lineStyle(1, COLORS.GOLD_DIM, 1);
    this.toggleBg.strokeRect(toggleX, toggleY, 56, 22);
    this.toggleText.setPosition(toggleX + 28, toggleY + 11);

    // 按钮（底部）
    const btnAreaTop = panelY + panelH - padding - buttonsH;
    let cy = btnAreaTop;
    for (const [index, b] of this.buttons.entries()) {
      const x = panelX + padding;
      const w = panelW - padding * 2;
      const height = heights[index] ?? 40;
      b.zone.setPosition(x, cy).setSize(w, height);
      b.bg.clear();
      // 键盘光标选中枚 GOLD 实色高亮（复用既有色值，随 layout() 重绘；c1001-01 重落 c927-07）
      const kbSelected = this.keyboardChoiceIdx === b.idx;
      b.bg.fillStyle(kbSelected ? COLORS.GOLD : COLORS.WOOD, 0.92);
      b.bg.fillRect(x, cy, w, height);
      b.bg.lineStyle(kbSelected ? 2 : 1, kbSelected ? COLORS.INK : COLORS.GOLD_DIM, 1);
      b.bg.strokeRect(x, cy, w, height);
      b.text.setColor(kbSelected ? '#2B2118' : '#F5ECD7');
      b.text.setPosition(x + w / 2, cy + height / 2);
      cy += height + 8;
    }
  }

  private layoutWideIllustration(key: string, sceneW: number, sceneH: number): void {
    const panelW = 760;
    const inset = 16;
    const gap = 12;
    const heroW = panelW - 2 * inset;
    const leftW = 350;
    const rightW = heroW - leftW - gap;
    this.titleText.setWordWrapWidth(leftW - 92, true);
    this.bodyText.setWordWrapWidth(leftW - 30, true);
    for (const b of this.buttons) b.text.setWordWrapWidth(rightW - 32, true);

    const choiceHeights = this.buttons.map(b => Math.max(48, Math.ceil(b.text.displayHeight) + 18));
    const choicesH = choiceHeights.reduce((sum, height) => sum + height, 0) + gap * Math.max(0, choiceHeights.length - 1);
    const titleH = Math.max(26, this.titleText.displayHeight);
    const bodyH = this.bodyText.displayHeight;
    const copyH = 16 + titleH + 10 + bodyH + 28 + 16;
    const lowerH = Math.max(copyH, choicesH, 122);
    const heroH = Math.max(100, Math.min(248, sceneH - inset * 2 - gap - lowerH - 24));
    const panelH = inset * 2 + heroH + gap + lowerH;
    const px = Math.floor((sceneW - panelW) / 2);
    const py = Math.max(10, Math.floor((sceneH - panelH) / 2));
    const x = px + inset;
    const heroY = py + inset;
    const lowerY = heroY + heroH + gap;
    const rightX = x + leftW + gap;

    this.overlay.clear();
    this.overlay.fillStyle(0x000000, 0.68);
    this.overlay.fillRect(0, 0, sceneW, sceneH);
    this.overlayZone.setPosition(0, 0).setSize(sceneW, sceneH);
    this.panelBg.clear();
    this.panelBg.fillStyle(COLORS.BG_INK, 1);
    this.panelBg.fillRect(px, py, panelW, panelH);
    this.panelBg.lineStyle(2, COLORS.GOLD_DIM, 1);
    this.panelBg.strokeRect(px, py, panelW, panelH);
    this.panelBg.lineStyle(1, COLORS.GOLD, 0.65);
    this.panelBg.strokeRect(px + 5, py + 5, panelW - 10, panelH - 10);
    this.panelBg.fillStyle(COLORS.PAPER, 1);
    this.panelBg.fillRect(x, lowerY, leftW, lowerH);
    this.panelBg.lineStyle(1, COLORS.GOLD, 1);
    this.panelBg.strokeRect(x, lowerY, leftW, lowerH);

    if (this.scene.textures.exists(DECISION_PAPER_ART.key)) {
      if (!this.decisionPaper) {
        this.decisionPaper = this.scene.add.image(0, 0, DECISION_PAPER_ART.key)
          .setOrigin(0, 0).setAlpha(0.42);
        this.container.addAt(this.decisionPaper, this.container.getIndex(this.panelBg) + 1);
      }
      this.decisionPaper.setPosition(x + 2, lowerY + 2)
        .setDisplaySize(leftW - 4, lowerH - 4).setVisible(true);
    }

    if (!this.illustration) {
      this.illustration = this.scene.add.image(0, 0, key).setOrigin(0.5, 0);
      this.container.add(this.illustration);
    }
    const image = this.illustration.setTexture(key);
    // Cover without stretching; keep low action by default, and honor per-scene framing.
    const srcW = image.frame.cutWidth;
    const srcH = image.frame.cutHeight;
    const scale = Math.max(heroW / srcW, heroH / srcH);
    const cropW = heroW / scale;
    const cropH = heroH / scale;
    const cropX = (srcW - cropW) / 2;
    const focusY = Math.max(0, Math.min(1, this.currentEvent?.illustrationCropY ?? 0.58));
    const cropY = (srcH - cropH) * focusY;
    image.setDisplaySize(srcW * scale, srcH * scale).setCrop(cropX, cropY, cropW, cropH);
    image.setPosition(x + heroW / 2, heroY - cropY * scale).setVisible(true);

    this.titleText.setPosition(x + 15, lowerY + 14).setColor('#3E2723');
    const bodyY = lowerY + 14 + titleH + 10;
    this.bodyText.setPosition(x + 15, bodyY).setColor('#2B2118');
    this.countdownText.setPosition(x + 15, bodyY + bodyH + 8).setColor('#6D635B');

    const toggleX = x + leftW - 66;
    const toggleY = lowerY + 14;
    this.toggleZone.setPosition(toggleX, toggleY).setSize(52, 23);
    this.toggleBg.clear();
    this.toggleBg.fillStyle(COLORS.WOOD, 1);
    this.toggleBg.fillRect(toggleX, toggleY, 52, 23);
    this.toggleBg.lineStyle(1, COLORS.GOLD_DIM, 1);
    this.toggleBg.strokeRect(toggleX, toggleY, 52, 23);
    this.toggleText.setPosition(toggleX + 26, toggleY + 11);

    let cy = lowerY;
    this.buttons.forEach((b, index) => {
      const height = choiceHeights[index]!;
      const selected = this.keyboardChoiceIdx === b.idx;
      b.zone.setPosition(rightX, cy).setSize(rightW, height);
      b.bg.clear();
      b.bg.fillStyle(selected ? COLORS.STONE_GREEN : COLORS.PAPER_DIM, 1);
      b.bg.fillRect(rightX, cy, rightW, height);
      b.bg.lineStyle(selected ? 2 : 1, COLORS.GOLD, 1);
      b.bg.strokeRect(rightX, cy, rightW, height);
      b.text.setColor(selected ? '#F5ECD7' : '#2B2118');
      b.text.setPosition(rightX + rightW / 2, cy + height / 2);
      cy += height + gap;
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.store.off(STATE_EVENTS.EVENT_TRIGGERED, this.onTriggered);
    this.store.off(STATE_EVENTS.EVENT_RESOLVED, this.onResolved);
    this.store.off(STATE_EVENTS.DAY_TICK, this.onDayTick);
    this.store.off(STATE_EVENTS.STATE_REPLACED, this.onReplaced);
    this.clearButtons();
    // hot reload 留下的 pause holder 必须释放，否则新场景仍处于"软暂停"
    this.releaseHeldPause();
    this.container.destroy(true);
  }

  // 测试 / 调试用 hooks
  isVisible(): boolean { return this.container.visible; }
  getCurrentEventId(): string | null { return this.currentEvent?.id ?? null; }
  getButtonCount(): number { return this.buttons.length; }
  /** 测试触发 idx 选择 */
  clickChoice(idx: number): void { this.handleChoice(idx); }
}
