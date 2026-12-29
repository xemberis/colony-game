import Phaser from 'phaser';
import { FRONTIER_TITLE_ART } from '../data/artManifest';
import { COLORS, COLORS_HEX, FONTS } from '../../shared/palette';
import { REGISTRY_KEYS, registryGet, registrySet } from '../ui/registry';
import { SaveLoadPanel } from '../ui/SaveLoadPanel';

/**
 * ModeSelectScene — 进游戏第一屏（Phase 1 模式外壳）。
 *
 * 玩家二择一：
 *   - 沙盒：自由经营，从聚落爬到天下共主，无限玩 → 进 IntroScene 立国。
 *   - 故事：随《天下人书记》七卷的长线叙事（序章统一→七章→三结局，2026-06 已可玩）
 *     → 进 IntroScene 立国后入序章。
 *
 * 视觉：纪元风考究排版（BG_INK 底 + 金色双框卡片 + 印章式标题），不是裸色块。
 * 已加载开篇山水时用全画幅底图；图缺失时回退到墨色底和原有居中选项。
 *
 * 约束：Phaser.Scale.RESIZE，所有元素在 layout() 重排；文案半文半白、禁偏字。
 */

export type GameMode = 'sandbox' | 'story';

interface ModeCard {
  container: Phaser.GameObjects.Container;
  bg: Phaser.GameObjects.Graphics;
  titleText: Phaser.GameObjects.Text;
  descText: Phaser.GameObjects.Text;
  tagText: Phaser.GameObjects.Text | null;
  zone: Phaser.GameObjects.Zone | null;
  enabled: boolean;
  hovered: boolean;
}

const CARD_W = 560;
const CARD_H = 148;
const CARD_GAP = 28;
const FRONTIER_ART_KEY = FRONTIER_TITLE_ART.key;
const FRONTIER_ART_URL = FRONTIER_TITLE_ART.path;

export class ModeSelectScene extends Phaser.Scene {
  private bgGfx!: Phaser.GameObjects.Graphics;
  private landscape?: Phaser.GameObjects.Image;
  private landscapeVeil?: Phaser.GameObjects.Graphics;
  private frameGfx!: Phaser.GameObjects.Graphics;
  private titleText!: Phaser.GameObjects.Text;
  private subtitleText!: Phaser.GameObjects.Text;
  private promptText!: Phaser.GameObjects.Text;
  private footerText!: Phaser.GameObjects.Text;
  private resumeButton!: Phaser.GameObjects.Text;
  private resumePanel: SaveLoadPanel | null = null;
  private sandboxCard!: ModeCard;
  private storyCard!: ModeCard;
  private layoutTimer: number | null = null;
  /** 键盘光标（c1001-01 重落 c927-07）：null＝未选（此时按 ENTER 落第一张＝沙盒）。 */
  private keyboardCursor: 'sandbox' | 'story' | null = null;

  constructor() {
    super({ key: 'ModeSelectScene' });
  }

  /**
   * 关键修复（2026-06-02）：resize 事件里**同步**调 layout()→setStyle()→Text.updateText 会在
   * 画布缩放中途崩（Cannot read properties of null reading 'drawImage'）。改为**防抖延后**到 resize
   * 事件之后再排版（GameScene/UIScene 早已这么做、从不崩）。这是 maximize↔窗口切换崩溃的真因。
   */
  private scheduleLayout = (): void => {
    if (this.layoutTimer !== null) window.clearTimeout(this.layoutTimer);
    this.layoutTimer = window.setTimeout(() => { this.layoutTimer = null; this.layout(); }, 80);
  };

  preload(): void {
    if (!this.textures.exists(FRONTIER_ART_KEY)) this.load.image(FRONTIER_ART_KEY, FRONTIER_ART_URL);
  }

  create(): void {
    // 关键修复(2026-06-02)：Phaser 不自动调用 scene.shutdown() 方法（只自动调 init/preload/create）。
    // 必须手动把 shutdown 绑到 SHUTDOWN 事件，否则场景切走后 scale 'resize' 监听**永不移除**，
    // 残留监听在新场景里对**已销毁的文字**跑 layout→Text.updateText→null drawImage 崩溃（resize 崩的真因）。
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.shutdown, this);
    this.bgGfx = this.add.graphics();
    if (this.textures?.exists(FRONTIER_ART_KEY)) {
      this.landscape = this.add.image(0, 0, FRONTIER_ART_KEY).setOrigin(0, 0);
      this.landscapeVeil = this.add.graphics();
    } else {
      this.landscape = undefined;
      this.landscapeVeil = undefined;
    }
    this.frameGfx = this.add.graphics();

    this.titleText = this.add.text(0, 0, '邦国录', {
      ...FONTS.title,
      fontSize: '52px',
      color: COLORS_HEX.GOLD,
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0);

    this.subtitleText = this.add.text(0, 0, '春秋立国 · 经营天下', {
      ...FONTS.body,
      fontSize: '15px',
      color: COLORS_HEX.PAPER_DIM,
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0);

    this.promptText = this.add.text(0, 0, '请 择 一 途', {
      ...FONTS.body,
      fontSize: '16px',
      color: COLORS_HEX.GOLD,
      shadow: { offsetX: 0, offsetY: 1, color: '#1a1410', blur: 4, fill: true },
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0);

    this.sandboxCard = this.makeCard(
      '沙盒 · 经营天下',
      '白手起家，养一邦国从聚落到天下共主。自由经营，永无尽头。\n'
      + '玩法：建造产粮、采集资源、招兵扩军、外交结盟，一步步爬升国格。无固定剧情，随机事件调味。',
      true,
      null,
    );
    this.storyCard = this.makeCard(
      '故事 · 拆龙椅',
      '循《天下人书记》七卷，从春秋一路走到撤去龙椅的长线叙事。\n'
      + '玩法：经营同沙盒，另有剧情事件、推荐目标、三条结局路线。你的每个决策影响最终走向。',
      true,
      '七卷·三结局',
    );

    this.footerText = this.add.text(0, 0, '↑ / ↓ 选择 · 回车进入，也可以直接点击卡片', {
      ...FONTS.smallDim,
      fontSize: '14px', // P2-4 字号铁律 ≥14px
      color: COLORS_HEX.PAPER_DIM,
      shadow: { offsetX: 0, offsetY: 1, color: '#1a1410', blur: 5, fill: true },
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0);
    this.resumeButton = this.add.text(0, 0, '继续游戏 · 读取存档  [L]', {
      ...FONTS.body, color: COLORS_HEX.GOLD, backgroundColor: COLORS_HEX.WOOD, padding: { x: 18, y: 9 },
    }).setOrigin(0.5, 0).setInteractive({ useHandCursor: true });
    this.resumeButton.on('pointerup', this.openResume);

    // 沙盒卡片可点 → 写 mode → 进立国流程
    if (this.sandboxCard.zone) {
      this.sandboxCard.zone
        .on('pointerover', () => { this.sandboxCard.hovered = true; this.paintCard(this.sandboxCard); })
        .on('pointerout', () => { this.sandboxCard.hovered = false; this.paintCard(this.sandboxCard); })
        .on('pointerup', () => this.chooseSandbox());
    }
    // 故事卡片可点 → 写 mode='story' → 进立国流程（序章）
    if (this.storyCard.zone) {
      this.storyCard.zone
        .on('pointerover', () => { this.storyCard.hovered = true; this.paintCard(this.storyCard); })
        .on('pointerout', () => { this.storyCard.hovered = false; this.paintCard(this.storyCard); })
        .on('pointerup', () => this.chooseStory());
    }

    this.layout();
    this.scale.on('resize', this.scheduleLayout);
    this.bindKeyboard();
  }

  private makeCard(
    title: string,
    desc: string,
    enabled: boolean,
    tag: string | null,
  ): ModeCard {
    const container = this.add.container(0, 0);
    const bg = this.add.graphics();
    container.add(bg);

    const titleText = this.add.text(0, 0, title, {
      ...FONTS.title,
      fontSize: '26px',
      color: enabled ? COLORS_HEX.GOLD : COLORS_HEX.PAPER_DIM,
    } as Phaser.Types.GameObjects.Text.TextStyle);
    container.add(titleText);

    const descText = this.add.text(0, 0, desc, {
      ...FONTS.body,
      fontSize: '15px',
      color: enabled ? COLORS_HEX.PAPER : COLORS_HEX.ASH,
    } as Phaser.Types.GameObjects.Text.TextStyle);
    container.add(descText);

    let tagText: Phaser.GameObjects.Text | null = null;
    if (tag) {
      tagText = this.add.text(0, 0, tag, {
        ...FONTS.small,
        fontSize: '14px', // P2-4 字号铁律 ≥14px
        color: COLORS_HEX.GOLD_DIM,
        fontStyle: 'bold',
      } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(1, 0);
      container.add(tagText);
    }

    let zone: Phaser.GameObjects.Zone | null = null;
    if (enabled) {
      // 仅可玩卡片绑交互区；灰卡不 setInteractive（防"灰显却可点"）
      zone = this.add.zone(0, 0, CARD_W, CARD_H).setOrigin(0, 0).setInteractive({ useHandCursor: true });
      container.add(zone);
    }

    return { container, bg, titleText, descText, tagText, zone, enabled, hovered: false };
  }

  private paintCard(card: ModeCard): void {
    const bg = card.bg;
    bg.clear();
    if (card.enabled) {
      // 可玩：木底 + 悬停提亮，金色双框
      bg.fillStyle(COLORS.WOOD, card.hovered ? 0.92 : 0.78);
      bg.fillRect(0, 0, CARD_W, CARD_H);
      bg.lineStyle(2, card.hovered ? COLORS.GOLD : COLORS.GOLD_DIM, 1);
      bg.strokeRect(0, 0, CARD_W, CARD_H);
      bg.lineStyle(1, COLORS.WOOD_LIGHT, 1);
      bg.strokeRect(4, 4, CARD_W - 8, CARD_H - 8);
    } else {
      // 灰显：低饱和木底 + 暗框，传达"未开放"
      bg.fillStyle(COLORS.WOOD, 0.4);
      bg.fillRect(0, 0, CARD_W, CARD_H);
      bg.lineStyle(2, COLORS.GOLD_DIM, 0.5);
      bg.strokeRect(0, 0, CARD_W, CARD_H);
    }
  }

  private chooseSandbox(): void {
    if (this.resumePanel?.isVisible()) return;
    registrySet(this.registry, REGISTRY_KEYS.gameMode, 'sandbox');
    this.scene.start('IntroScene');
  }

  private chooseStory(): void {
    if (this.resumePanel?.isVisible()) return;
    registrySet(this.registry, REGISTRY_KEYS.gameMode, 'story');
    this.scene.start('IntroScene');
  }

  // ── 键盘入口（c1001-01 重落 c927-07）：UP/DOWN 移光标＋ENTER 确认，与鼠标口共用同一选择函数 ──

  private openResume = (): void => {
    if (this.resumePanel?.isVisible()) return;
    const store = registryGet(this.registry, REGISTRY_KEYS.store);
    if (!store) return;
    this.resumePanel ??= new SaveLoadPanel(this, store, (usedBackup, offlineSummary) => {
      registrySet(this.registry, REGISTRY_KEYS.introDone, true);
      this.scene.start('GameScene', { usedBackup, offlineSummary });
    });
    void this.resumePanel.show();
  };
  private closeResume = (): void => { this.resumePanel?.hide(); };
  private previousVersion = (): void => { this.resumePanel?.selectGeneration('backup'); };
  private currentVersion = (): void => { this.resumePanel?.selectGeneration('primary'); };

  private keyboardCursorUp = (): void => {
    if (this.resumePanel?.isVisible()) this.resumePanel.moveSelection(-1);
    else this.moveKeyboardCursor('sandbox');
  };
  private keyboardCursorDown = (): void => {
    if (this.resumePanel?.isVisible()) this.resumePanel.moveSelection(1);
    else this.moveKeyboardCursor('story');
  };

  /** 复用卡片既有 hovered 态的 paintCard 重画高亮，不新增绘制分支；两卡高亮互斥。 */
  private moveKeyboardCursor(target: 'sandbox' | 'story'): void {
    this.keyboardCursor = target;
    this.sandboxCard.hovered = target === 'sandbox';
    this.storyCard.hovered = target === 'story';
    this.paintCard(this.sandboxCard);
    this.paintCard(this.storyCard);
  }

  /** 光标为 null（进屏未动）时落第一张＝沙盒；确认走既有 chooseSandbox/chooseStory（与点卡片同一函数）。 */
  private keyboardConfirm = (event?: KeyboardEvent): void => {
    if (event?.repeat || event?.isComposing) return;
    if (this.resumePanel?.isVisible()) { void this.resumePanel.confirmSelection(); return; }
    if (this.keyboardCursor === 'story') this.chooseStory();
    else this.chooseSandbox();
  };

  private bindKeyboard(): void {
    const kb = this.input.keyboard;
    if (!kb) return;
    kb.on('keydown-UP', this.keyboardCursorUp);
    kb.on('keydown-DOWN', this.keyboardCursorDown);
    kb.on('keydown-LEFT', this.previousVersion);
    kb.on('keydown-RIGHT', this.currentVersion);
    kb.on('keydown-ENTER', this.keyboardConfirm);
    kb.on('keydown-L', this.openResume);
    kb.on('keydown-ESC', this.closeResume);
  }

  private unbindKeyboard(): void {
    const kb = this.input.keyboard;
    if (!kb) return;
    kb.off('keydown-UP', this.keyboardCursorUp);
    kb.off('keydown-DOWN', this.keyboardCursorDown);
    kb.off('keydown-LEFT', this.previousVersion);
    kb.off('keydown-RIGHT', this.currentVersion);
    kb.off('keydown-ENTER', this.keyboardConfirm);
    kb.off('keydown-L', this.openResume);
    kb.off('keydown-ESC', this.closeResume);
  }

  private layout(): void {
    const W = this.scale.width;
    const H = this.scale.height;

    this.bgGfx.clear();
    this.bgGfx.fillStyle(COLORS.BG_INK, 1);
    this.bgGfx.fillRect(0, 0, W, H);

    // 外框装饰：四周一圈细金边，给"卷轴"质感
    this.frameGfx.clear();
    this.frameGfx.lineStyle(2, COLORS.GOLD_DIM, 0.6);
    this.frameGfx.strokeRect(18, 18, W - 36, H - 36);
    this.frameGfx.lineStyle(1, COLORS.WOOD_LIGHT, 0.5);
    this.frameGfx.strokeRect(24, 24, W - 48, H - 48);

    this.layoutLandscape(W, H);
    // Keep scenery to the right at desktop widths; narrow views keep a centered menu.
    const cardX = this.landscape && W >= 1040
      ? Math.floor(Math.min(128, W * 0.075))
      : Math.floor((W - CARD_W) / 2);
    const cx = cardX + CARD_W / 2;

    // 标题区
    this.titleText.setPosition(cx, Math.max(48, Math.floor(H * 0.12)));
    this.subtitleText.setPosition(cx, this.titleText.y + 64);
    this.promptText.setPosition(cx, this.subtitleText.y + 40);

    // 两张选择卡始终是实时文字和同一组键鼠区域。
    const blockTop = this.promptText.y + 44;
    this.placeCard(this.sandboxCard, cardX, blockTop);
    this.placeCard(this.storyCard, cardX, blockTop + CARD_H + CARD_GAP);

    this.footerText.setPosition(cx, blockTop + (CARD_H + CARD_GAP) * 2 + 8);
    this.resumeButton.setPosition(cx, this.footerText.y + 28);
    this.resumePanel?.layout();
  }

  private layoutLandscape(width: number, height: number): void {
    const image = this.landscape;
    const veil = this.landscapeVeil;
    if (!image || !veil) return;
    const sourceW = image.frame.cutWidth;
    const sourceH = image.frame.cutHeight;
    const scale = Math.max(width / sourceW, height / sourceH);
    const imageW = sourceW * scale, imageH = sourceH * scale;
    image.setDisplaySize(imageW, imageH);
    image.setPosition((width - imageW) * 0.59, (height - imageH) * 0.48);

    veil.clear();
    veil.fillStyle(COLORS.BG_INK, 0.22);
    veil.fillRect(0, 0, width, height);
    const strips = 32;
    for (let i = 0; i < strips; i++) {
      const progress = i / strips;
      const opacity = width >= 1040 ? 0.65 * Math.pow(1 - progress, 1.75) : 0.38;
      veil.fillStyle(COLORS.BG_INK, opacity);
      const left = Math.floor(progress * width);
      const right = Math.floor((i + 1) * width / strips);
      veil.fillRect(left, 0, right - left, height);
    }
  }

  private placeCard(card: ModeCard, x: number, y: number): void {
    card.container.setPosition(x, y);
    this.paintCard(card);
    card.titleText.setPosition(28, 22);
    card.descText.setStyle({ wordWrap: { width: CARD_W - 56, useAdvancedWrap: true } });
    card.descText.setPosition(28, 64);
    if (card.tagText) card.tagText.setPosition(CARD_W - 20, 22);
    if (card.zone) card.zone.setPosition(0, 0);
  }

  shutdown(): void {
    this.unbindKeyboard();
    this.resumePanel?.destroy();
    this.resumePanel = null;
    this.scale.off('resize', this.scheduleLayout);
    if (this.layoutTimer !== null) { window.clearTimeout(this.layoutTimer); this.layoutTimer = null; }
  }
}
