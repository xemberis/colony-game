import Phaser from 'phaser';
import { COLORS, FONTS } from './palette';
import { panelHitArea } from './panelHitArea';
import { getAudioSettings, setBgmVolume, setSfxVolume, toggleMuted } from './settingsStore';

/**
 * SettingsPanel：音量设置浮层。
 * 点击 HUD 的设置按钮弹出，再点关闭或面板外区域消失。
 * 纯 Phaser Graphics+Text，无 DOM。
 */
export class SettingsPanel {
  private readonly scene: Phaser.Scene;
  private container: Phaser.GameObjects.Container;
  private backdrop: Phaser.GameObjects.Graphics;
  private visible = false;

  private bgmBar: Phaser.GameObjects.Graphics;
  private sfxBar: Phaser.GameObjects.Graphics;
  private bgmZone: Phaser.GameObjects.Zone;
  private sfxZone: Phaser.GameObjects.Zone;
  private bgmLabel: Phaser.GameObjects.Text;
  private sfxLabel: Phaser.GameObjects.Text;
  private bgmValue: Phaser.GameObjects.Text;
  private sfxValue: Phaser.GameObjects.Text;
  private muteBtn: Phaser.GameObjects.Text;
  private closeBtn: Phaser.GameObjects.Text;

  private static readonly PANEL_W = 328;
  private static readonly PANEL_H = 200;
  private static readonly BAR_W = 180;
  private static readonly BAR_H = 16;
  private static readonly HIT_H = 28;
  private dragging: { zone: Phaser.GameObjects.Zone; pointerId: number } | null = null;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    this.container = scene.add.container(0, 0).setDepth(2000).setVisible(false).setScrollFactor(0);

    // Semi-transparent backdrop (click to close)
    this.backdrop = scene.add.graphics();
    this.backdrop.setInteractive(panelHitArea(scene.scale));
    this.backdrop.on('pointerdown', () => this.hide());
    this.container.add(this.backdrop);

    // Panel background
    const panelBg = scene.add.graphics();
    panelBg.fillStyle(COLORS.WOOD, 0.96);
    panelBg.fillRect(0, 0, SettingsPanel.PANEL_W, SettingsPanel.PANEL_H);
    panelBg.lineStyle(2, COLORS.GOLD, 1);
    panelBg.strokeRect(0, 0, SettingsPanel.PANEL_W, SettingsPanel.PANEL_H);
    panelBg.lineStyle(1, COLORS.GOLD_DIM, 0.6);
    panelBg.strokeRect(4, 4, SettingsPanel.PANEL_W - 8, SettingsPanel.PANEL_H - 8);
    // Block clicks from passing through panel to backdrop
    panelBg.setInteractive(panelHitArea({ width: SettingsPanel.PANEL_W, height: SettingsPanel.PANEL_H }));
    this.container.add(panelBg);

    const leftX = 20;
    const barX = 78;

    // Title
    const title = scene.add.text(SettingsPanel.PANEL_W / 2, 20, '音量设置', {
      ...FONTS.panelHeading, color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0);
    this.container.add(title);

    // BGM row
    const rowY1 = 64;
    this.bgmLabel = scene.add.text(leftX, rowY1, '音乐', {
      ...FONTS.body, color: '#F5ECD7',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
    this.bgmBar = scene.add.graphics();
    this.bgmZone = this.volumeControl(barX, rowY1, setBgmVolume);
    this.bgmValue = scene.add.text(barX + SettingsPanel.BAR_W + 8, rowY1, '', {
      ...FONTS.small, color: '#F5ECD7',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
    this.container.add([this.bgmLabel, this.bgmBar, this.bgmZone, this.bgmValue]);

    // SFX row
    const rowY2 = 106;
    this.sfxLabel = scene.add.text(leftX, rowY2, '音效', {
      ...FONTS.body, color: '#F5ECD7',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
    this.sfxBar = scene.add.graphics();
    this.sfxZone = this.volumeControl(barX, rowY2, setSfxVolume);
    this.sfxValue = scene.add.text(barX + SettingsPanel.BAR_W + 8, rowY2, '', {
      ...FONTS.small, color: '#F5ECD7',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
    this.container.add([this.sfxLabel, this.sfxBar, this.sfxZone, this.sfxValue]);

    // Mute button
    this.muteBtn = scene.add.text(SettingsPanel.PANEL_W / 2, 145, '', {
      ...FONTS.body, color: '#F5ECD7', backgroundColor: '#5D4037', padding: { x: 10, y: 4 },
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0)
      .setInteractive({ useHandCursor: true });
    this.muteBtn.on('pointerdown', () => { toggleMuted(); this.refresh(); });
    this.container.add(this.muteBtn);

    // Close button
    this.closeBtn = scene.add.text(SettingsPanel.PANEL_W - 30, 8, 'X', {
      ...FONTS.body, color: '#F5ECD7', fontStyle: 'bold',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0)
      .setInteractive({ useHandCursor: true });
    this.closeBtn.on('pointerdown', () => this.hide());
    this.container.add(this.closeBtn);
    this.layout();
  }

  layout(): void {
    const { width, height } = this.scene.scale;
    const x = Math.floor((width - SettingsPanel.PANEL_W) / 2);
    const y = Math.floor((height - SettingsPanel.PANEL_H) / 2);
    // UIScene 在窗口动画结束后还会补一次同尺寸排版，不能打断已经开始的新拖动。
    if (this.container.x !== x || this.container.y !== y) this.dragging = null;
    this.container.setPosition(x, y);
    this.backdrop.setPosition(-x, -y);
    this.backdrop.clear();
    this.backdrop.fillStyle(0x000000, 0.4);
    this.backdrop.fillRect(0, 0, width, height);
  }

  private volumeControl(x: number, y: number, change: (value: number) => void): Phaser.GameObjects.Zone {
    const zone = this.scene.add.zone(x, y - SettingsPanel.HIT_H / 2, SettingsPanel.BAR_W, SettingsPanel.HIT_H)
      .setOrigin(0, 0).setInteractive({ useHandCursor: true });
    const adjust = (localX: number): void => {
      if (!Number.isFinite(localX)) return;
      const fraction = Math.max(0, Math.min(1, localX / (SettingsPanel.BAR_W - 1)));
      change(Math.round(fraction * 100));
      this.refresh();
    };
    zone.on('pointerdown', (p: Phaser.Input.Pointer, localX: number) => {
      this.dragging = { zone, pointerId: p.id };
      adjust(localX);
    });
    zone.on('pointermove', (p: Phaser.Input.Pointer, localX: number) => {
      if (this.dragging?.zone === zone && this.dragging.pointerId === p.id && p.isDown) adjust(localX);
    });
    const release = (): void => {
      if (this.dragging?.zone === zone) this.dragging = null;
    };
    zone.on('pointerup', release);
    zone.on('pointerout', release);
    return zone;
  }

  toggle(): void {
    if (this.visible) this.hide(); else this.show();
  }

  show(): void {
    this.visible = true;
    this.refresh();
    this.container.setVisible(true);
  }

  hide(): void {
    this.visible = false;
    this.dragging = null;
    this.container.setVisible(false);
  }

  isVisible(): boolean { return this.visible; }

  private refresh(): void {
    const s = getAudioSettings();
    const barX = this.bgmZone.x;
    const rowY1 = this.bgmZone.y + SettingsPanel.HIT_H / 2;
    const rowY2 = this.sfxZone.y + SettingsPanel.HIT_H / 2;

    // BGM bar
    this.bgmBar.clear();
    this.bgmBar.fillStyle(COLORS.ASH, 0.6);
    this.bgmBar.fillRect(barX, rowY1 - SettingsPanel.BAR_H / 2, SettingsPanel.BAR_W, SettingsPanel.BAR_H);
    const bgmFill = (s.bgmVolume / 100) * SettingsPanel.BAR_W;
    this.bgmBar.fillStyle(COLORS.GOLD, 0.9);
    this.bgmBar.fillRect(barX, rowY1 - SettingsPanel.BAR_H / 2, bgmFill, SettingsPanel.BAR_H);
    this.bgmValue.setText(`${s.bgmVolume}%`);

    // SFX bar
    this.sfxBar.clear();
    this.sfxBar.fillStyle(COLORS.ASH, 0.6);
    this.sfxBar.fillRect(barX, rowY2 - SettingsPanel.BAR_H / 2, SettingsPanel.BAR_W, SettingsPanel.BAR_H);
    const sfxFill = (s.sfxVolume / 100) * SettingsPanel.BAR_W;
    this.sfxBar.fillStyle(COLORS.GOLD, 0.9);
    this.sfxBar.fillRect(barX, rowY2 - SettingsPanel.BAR_H / 2, sfxFill, SettingsPanel.BAR_H);
    this.sfxValue.setText(`${s.sfxVolume}%`);

    // Mute button text
    this.muteBtn.setText(s.muted ? '[ 已静音 ] 点击恢复' : '[ 静音 ]');
  }

  destroy(): void {
    this.container.destroy(true);
  }
}
