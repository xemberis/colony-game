import Phaser from 'phaser';
import { COLORS, COLORS_HEX, FONTS } from './palette';
import { REGISTRY_KEYS, registryGet, registrySet } from './registry';
import { panelHitArea } from './panelHitArea';
import {
  exportSaveFromSlot, getSaveMeta, importSaveToSlot, loadFromSlot, loadFromSlotBak, loadPreviewedGeneration,
  previewSlot, SavePreviewChanged, saveToSlot, type SaveMeta,
} from '../state/saveLoad';
import { STATE_EVENTS, type GameStore } from '../state/gameStore';
import { OFFLINE_REWARD } from '../data/offline';
import { RESOURCE_LABEL, type ResourceBag } from '../data/resourceRegistry';
import { SETTLEMENT_DEFS } from '../data/settlements';
import type { OfflineReport } from '../state/offlineReward';
import type { Founding, SaveGeneration, SaveProgress, SaveSlotPreview, SaveSource } from '../../shared/saveMeta';

/**
 * SaveLoadPanel：游戏内存档 / 读档浮层。
 *
 * 引擎侧（saveLoad.ts + Electron IPC）早已存在，这里补齐玩家可见入口：
 * 三个固定槽（存档一/二/三），展示"第 X 日 · 保存时间"；覆盖与读入均需二次点击确认，
 * 避免误覆盖进度。读入走 store.replaceState()，HUD/地图已有 STATE_REPLACED 订阅自动刷新。
 */
export const SAVE_SLOTS = [
  { id: 'slot1', label: '存档一' },
  { id: 'slot2', label: '存档二' },
  { id: 'slot3', label: '存档三' },
] as const;

export type SaveSlotId = (typeof SAVE_SLOTS)[number]['id'];

const CONFIRM_WINDOW_MS = 3000;

export interface ResumeNotice { usedBackup?: boolean; offlineSummary?: string }

function offlineSummary(report: OfflineReport): string {
  if (!report.towns.length) return '';
  const describe = (bag: ResourceBag) => OFFLINE_REWARD.snapshotResources
    .filter(id => (bag[id] ?? 0) > 0)
    .map(id => RESOURCE_LABEL[id] + ' ' + Number(bag[id]!.toFixed(2))).join('、');
  const hours = report.hours;
  const duration = hours === OFFLINE_REWARD.maxOfflineHours ? `${hours} 小时（上限）`
    : hours < 1 ? `${Math.max(1, Math.round(hours * 60))} 分钟` : `${Number(hours.toFixed(1))} 小时`;
  const rows = report.towns.map(town => {
    const received = describe(town.received);
    const overflow = describe(town.overflow);
    return [SETTLEMENT_DEFS[town.id].name, received && '入仓 ' + received, overflow && '满仓未收 ' + overflow]
      .filter(Boolean).join('　');
  });
  return [`离线结算 ${duration}`, ...rows].join('\n');
}

export function formatSavedAt(ts: number, seconds = false): string {
  if (!Number.isFinite(ts) || ts <= 0) return '时间未知';
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return '时间未知';
  const p = (n: number): string => String(n).padStart(2, '0');
  const minute = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  return seconds ? `${minute}:${p(d.getSeconds())}` : minute;
}

const IDENTITY_NAME: Record<Founding['identity'], string> = {
  lord_minor: '小邦君', exile_prince: '流亡公子', elected_leader: '国人推举领袖',
};
function progressName(progress: SaveProgress): string {
  return [progress.countryName, progress.mode === 'story' ? '故事' : '沙盒',
    `第 ${progress.currentDay} 日`, progress.identity && IDENTITY_NAME[progress.identity]].filter(Boolean).join(' · ');
}
const progressResources = (s: SaveProgress) => `${s.people} 人　王都粮 ${s.grain}${s.usedTownCopy ? '　城邑记录补齐' : ''}`;
type ShownGeneration = { source: SaveSource; file: Extract<SaveGeneration, { status: 'ready' }> };

function generationNote(preview: SaveSlotPreview, source: SaveSource): string {
  if (source === 'backup') {
    if (!preview.primary) return '仅有备份';
    if (preview.primary.status === 'ready') return '上一版';
    if (preview.primary.status === 'newer') return '主档版本较新，读备份';
    return '主档异常，读备份';
  }
  if (preview.backup?.status === 'newer') return '备份版本较新，禁止覆盖';
  if (preview.backup?.status === 'unreadable') return '备份无法读取，禁止覆盖';
  return preview.backup?.status === 'damaged' ? '备份不可用' : '';
}

function saveWarning(preview: SaveSlotPreview, current: SaveProgress): string {
  const target = preview.primary;
  if (!target) return '写入当前进度';
  if (target.status !== 'ready') return '损坏的主档将被覆盖';
  const old = target.progress;
  let mismatch = '';
  if (old.mode !== current.mode) mismatch = '模式不同。';
  else if (old.countryName && old.countryName !== current.countryName) mismatch = '邦名不同。';
  else if (old.currentDay > current.currentDay) mismatch = '正在用较早进度覆盖较晚进度。';
  return mismatch + (preview.backup ? '当前版转为上一版，替换旧备份' : '当前版将保留为上一版');
}

interface SlotRow {
  label: Phaser.GameObjects.Text;
  meta: Phaser.GameObjects.Text;
  saveBtn: Phaser.GameObjects.Text;
  loadBtn: Phaser.GameObjects.Text;
  exportBtn: Phaser.GameObjects.Text;
  importBtn: Phaser.GameObjects.Text;
  versionBtn: Phaser.GameObjects.Text;
}

type PendingConfirm = { slot: SaveSlotId; action: 'save' | 'load'; until: number };
type TransferAction = 'export' | 'import';
type SlotAction = PendingConfirm['action'] | TransferAction;
const SLOT_ACTION_LABELS: Record<SlotAction, string> = { save: '存档', load: '读档', export: '导出存档', import: '导入存档' };

export class SaveLoadPanel {
  static readonly PANEL_W = 760;
  static readonly PANEL_H = 382;
  static readonly ROW_H = 80;

  private readonly scene: Phaser.Scene;
  private readonly store: GameStore;
  private readonly container: Phaser.GameObjects.Container;
  private readonly backdrop: Phaser.GameObjects.Graphics;
  private readonly help: Phaser.GameObjects.Text;
  private readonly context: Phaser.GameObjects.Text;
  private readonly rows: Map<SaveSlotId, SlotRow> = new Map();
  private readonly readySlots = new Map<SaveSlotId, SaveMeta | null>();
  private readonly previews = new Map<SaveSlotId, SaveSlotPreview>();
  private readonly previous = new Set<SaveSlotId>();
  private revision = 0;
  private destroyed = false;
  private visible = false;
  private busy = false;
  private pendingConfirm: PendingConfirm | null = null;
  private selectedSlot: SaveSlotId | null = null;
  private confirmTimer?: ReturnType<typeof setTimeout>;
  private contextQueued = false;

  private refreshContext = (): void => {
    if (!this.visible || this.destroyed || this.onResume) return;
    const current = this.store.getSaveProgress();
    this.context.setText(`当前进度　${progressName(current)}　${progressResources(current)}`);
  };

  private onDayTick = (): void => {
    if (!this.visible || this.contextQueued) return;
    this.contextQueued = true;
    queueMicrotask(() => { this.contextQueued = false; this.refreshContext(); });
  };

  /** 标题页传入 onResume 时只开放读档，不允许把尚未开局的状态保存到槽位。 */
  constructor(scene: Phaser.Scene, store: GameStore, private readonly onResume?: (usedBackup: boolean, summary?: string) => void) {
    this.scene = scene;
    this.store = store;

    this.container = scene.add.container(0, 0).setDepth(2000).setVisible(false).setScrollFactor(0);
    this.backdrop = scene.add.graphics();
    this.backdrop.fillStyle(0x000000, 0.4);
    this.backdrop.fillRect(0, 0, scene.scale.width, scene.scale.height);
    this.backdrop.setDepth(1999).setVisible(false).setScrollFactor(0);
    this.backdrop.setInteractive(panelHitArea(scene.scale));
    this.backdrop.on(onResume ? 'pointerup' : 'pointerdown', () => this.hide());

    const panelBg = scene.add.graphics();
    panelBg.fillStyle(COLORS.WOOD, 0.97);
    panelBg.fillRect(0, 0, SaveLoadPanel.PANEL_W, SaveLoadPanel.PANEL_H);
    panelBg.lineStyle(2, COLORS.GOLD, 1);
    panelBg.strokeRect(0, 0, SaveLoadPanel.PANEL_W, SaveLoadPanel.PANEL_H);
    panelBg.lineStyle(1, COLORS.GOLD_DIM, 0.6);
    panelBg.strokeRect(4, 4, SaveLoadPanel.PANEL_W - 8, SaveLoadPanel.PANEL_H - 8);
    panelBg.setInteractive(panelHitArea({ width: SaveLoadPanel.PANEL_W, height: SaveLoadPanel.PANEL_H }));
    this.container.add(panelBg);

    const title = scene.add.text(SaveLoadPanel.PANEL_W / 2, 22, onResume ? '继续游戏 · 选择存档' : '存档与读档', {
      ...FONTS.panelHeading, color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0.5, 0);
    this.container.add(title);
    this.context = scene.add.text(24, 58, onResume ? '有两版时可按 ← 查看上一版，→ 回当前版。读入时保留两版文件。' : '', {
      ...FONTS.small, color: COLORS_HEX.LACQUER_LABEL,
    }).setOrigin(0, 0.5);
    this.container.add(this.context);

    SAVE_SLOTS.forEach((slot, i) => {
      const rowY = 82 + i * SaveLoadPanel.ROW_H;
      panelBg.lineStyle(1, COLORS.GOLD_DIM, 0.5);
      panelBg.lineBetween(22, rowY, SaveLoadPanel.PANEL_W - 22, rowY);
      const label = scene.add.text(24, rowY + SaveLoadPanel.ROW_H / 2, slot.label, {
        ...FONTS.body, color: '#F5ECD7', fontStyle: 'bold',
      } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
      const meta = scene.add.text(108, rowY + SaveLoadPanel.ROW_H / 2, '读取中…', {
        ...FONTS.small, color: '#E6DCC3',
      } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
      const actionY = rowY + 25;
      const versionBtn = scene.add.text(onResume ? 526 : 386, actionY, '上一版', {
        ...FONTS.small, color: COLORS_HEX.GOLD, backgroundColor: COLORS_HEX.WOOD_LIGHT, padding: { x: 8, y: 6 },
      }).setOrigin(0, 0).setVisible(false).setInteractive({ useHandCursor: true });
      versionBtn.on('pointerdown', () => this.toggleGeneration(slot.id));
      const saveBtn = this.makeButton(slot.id, 'save', 476, actionY);
      const loadBtn = this.makeButton(slot.id, 'load', onResume ? 646 : 558, actionY);
      if (onResume) saveBtn.setVisible(false).disableInteractive();
      const exportBtn = this.makeButton(slot.id, 'export', 646, actionY);
      const importBtn = this.makeButton(slot.id, 'import', 646, actionY);
      for (const btn of [exportBtn, importBtn]) btn.setVisible(false).setAlpha(0.35).disableInteractive();
      this.container.add([label, meta, versionBtn, saveBtn, loadBtn, exportBtn, importBtn]);
      this.rows.set(slot.id, { label, meta, saveBtn, loadBtn, exportBtn, importBtn, versionBtn });
    });

    const closeBtn = scene.add.text(SaveLoadPanel.PANEL_W - 30, 10, 'X', {
      ...FONTS.body, color: '#F5ECD7', fontStyle: 'bold',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0)
      .setInteractive({ useHandCursor: true });
    closeBtn.on(onResume ? 'pointerup' : 'pointerdown', () => this.hide());
    this.container.add(closeBtn);

    this.help = scene.add.text(24, 348, '', {
      ...FONTS.small, color: '#E6DCC3',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5);
    const refreshBtn = scene.add.text(646, 348, '刷新列表', {
      ...FONTS.small, color: '#C9A84C',
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0.5)
      .setInteractive({ useHandCursor: true });
    refreshBtn.on('pointerdown', () => { if (!this.busy) void this.refresh(); });
    this.container.add([this.help, refreshBtn]);

    this.layout();
  }

  private makeButton(slot: SaveSlotId, action: SlotAction, x: number, y: number): Phaser.GameObjects.Text {
    const btn = this.scene.add.text(x, y, SLOT_ACTION_LABELS[action], {
      ...FONTS.small, color: '#F5ECD7', backgroundColor: '#5D4037', padding: { x: 8, y: 6 },
    } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(0, 0)
      .setInteractive({ useHandCursor: true });
    btn.on('pointerdown', () => void this.onButton(slot, action));
    return btn;
  }

  toggle(): void {
    if (this.visible) this.hide();
    else void this.show();
  }

  async show(): Promise<void> {
    if (this.destroyed) return;
    if (!this.onResume && !this.visible) this.store.on(STATE_EVENTS.DAY_TICK, this.onDayTick);
    this.visible = true;
    this.container.setVisible(true);
    this.backdrop.setVisible(true);
    await this.refresh();
  }

  hide(): void {
    if (this.destroyed) return;
    if (!this.onResume && this.visible) this.store.off(STATE_EVENTS.DAY_TICK, this.onDayTick);
    this.visible = false;
    this.revision++;
    this.clearConfirm();
    this.container.setVisible(false);
    this.backdrop.setVisible(false);
  }

  isVisible(): boolean { return this.visible; }

  moveSelection(step: 1 | -1): void {
    if (!this.onResume || !this.visible || this.busy) return;
    const slots = SAVE_SLOTS.filter(({ id }) => this.canLoad(id));
    if (!slots.length) return;
    const at = slots.findIndex(({ id }) => id === this.selectedSlot);
    this.selectedSlot = slots[at < 0 ? 0 : (at + step + slots.length) % slots.length]!.id;
    this.clearConfirm();
  }

  async confirmSelection(): Promise<void> {
    if (!this.onResume || !this.selectedSlot) return;
    await this.onButton(this.selectedSlot, 'load');
  }

  selectGeneration(source: SaveSource): void {
    if (!this.onResume || !this.selectedSlot || this.previous.has(this.selectedSlot) === (source === 'backup')) return;
    this.toggleGeneration(this.selectedSlot);
  }

  layout(): void {
    const px = Math.floor((this.scene.scale.width - SaveLoadPanel.PANEL_W) / 2);
    const py = Math.floor((this.scene.scale.height - SaveLoadPanel.PANEL_H) / 2);
    this.container.setPosition(px, py);
    this.backdrop.clear();
    this.backdrop.fillStyle(0x000000, 0.4);
    this.backdrop.fillRect(0, 0, this.scene.scale.width, this.scene.scale.height);
  }

  private async refresh(): Promise<void> {
    if (!this.visible) return;
    const request = ++this.revision;
    this.selectedSlot = null;
    this.refreshContext();
    this.previews.clear();
    this.previous.clear();
    this.clearConfirm();
    this.readySlots.clear();
    // Update each slot as soon as it is ready. Failed reads do not count as
    // empty slots, and a slower, older refresh cannot overwrite a newer one.
    await Promise.all(SAVE_SLOTS.map(async ({ id }) => {
      const row = this.rows.get(id)!;
      row.meta.setText('读取中…');
      row.meta.setColor(COLORS_HEX.PAPER_DIM);
      row.versionBtn.setVisible(false);
      row.saveBtn.setAlpha(0.35);
      row.loadBtn.setAlpha(0.35);
      row.importBtn.setVisible(false);
      row.exportBtn.setVisible(false);
      let meta: SaveMeta | null;
      try {
        const pending = previewSlot(id);
        if (pending) {
          const preview = await pending;
          if (request !== this.revision) return;
          this.previews.set(id, preview);
          this.renderPreview(id, preview);
          return;
        }
        meta = await getSaveMeta(id);
      } catch {
        if (request !== this.revision) return;
        row.meta.setText('读取失败，请刷新列表');
        row.saveBtn.disableInteractive();
        row.loadBtn.disableInteractive();
        return;
      }
      if (request !== this.revision) return;
      this.readySlots.set(id, meta);
      if (!this.onResume) row.saveBtn.setAlpha(1).setInteractive({ useHandCursor: true });
      this.renderSlot(id, meta);
    }));
    if (this.onResume && request === this.revision && !this.selectedSlot) {
      let newest = -Infinity;
      for (const { id } of SAVE_SLOTS) {
        const meta = this.readySlots.get(id);
        if (meta && this.canLoad(id) && (!this.selectedSlot || meta.savedAt > newest)) {
          this.selectedSlot = id;
          newest = meta.savedAt;
        }
      }
      this.refreshConfirmLabels();
      if (!this.selectedSlot) this.help.setText(this.readySlots.size === SAVE_SLOTS.length && [...this.readySlots.values()].every(v => !v)
        ? '暂无存档。按 Esc 返回，选择沙盒或故事开局。'
        : '部分存档无法读取，请刷新列表或按 Esc 返回。');
    }
  }

  private renderSlot(id: SaveSlotId, meta: SaveMeta | null): void {
    const row = this.rows.get(id);
    if (!row) return;
    if (meta === null) {
      row.meta.setText('空槽');
      row.loadBtn.setAlpha(0.35).disableInteractive();
      row.exportBtn.setVisible(false).setAlpha(0.35).disableInteractive();
      if (!this.onResume) row.importBtn.setVisible(true).setAlpha(1).setInteractive({ useHandCursor: true });
    } else {
      const day = meta.currentDay !== null ? `第 ${meta.currentDay} 日` : '天数未知';
      const mode = meta.mode === 'story' ? '故事' : meta.mode === 'sandbox' ? '沙盒' : '';
      const description = [meta.countryName, mode, meta.backupOnly ? '仅有备份' : day].filter(Boolean);
      const date = formatSavedAt(meta.savedAt);
      row.meta.setText(description.length > 1 ? `${description.join(' · ')}\n${date}` : `${description[0]} · ${date}`);
      row.loadBtn.setAlpha(1).setInteractive({ useHandCursor: true });
      if (!this.onResume) row.exportBtn.setVisible(true).setAlpha(1).setInteractive({ useHandCursor: true });
      row.importBtn.setVisible(false).setAlpha(0.35).disableInteractive();
    }
  }

  private shownGeneration(id: SaveSlotId): ShownGeneration | null {
    const preview = this.previews.get(id);
    if (preview?.primary?.status === 'ready' && !this.previous.has(id)) {
      return { source: 'primary', file: preview.primary };
    }
    if (preview?.backup?.status === 'ready') return { source: 'backup', file: preview.backup };
    return null;
  }

  private canLoad(id: SaveSlotId): boolean {
    return this.previews.has(id) ? !!this.shownGeneration(id) : !!this.readySlots.get(id);
  }

  private toggleGeneration(id: SaveSlotId): void {
    const preview = this.previews.get(id);
    if (this.busy || !this.visible || preview?.primary?.status !== 'ready' || preview.backup?.status !== 'ready') return;
    if (this.previous.has(id)) this.previous.delete(id);
    else this.previous.add(id);
    if (this.onResume) this.selectedSlot = id;
    this.clearConfirm();
    this.renderPreview(id, preview);
    if (this.previous.has(id)) this.help.setText('正在查看上一版。读入仅恢复到游戏中，当前版和上一版文件均保留。');
  }

  private renderPreview(id: SaveSlotId, preview: SaveSlotPreview): void {
    const row = this.rows.get(id)!;
    const selected = this.shownGeneration(id);
    const previous = this.previous.has(id);
    const occupied = preview.primary ?? preview.backup;
    const meta = selected ? { slot: id, savedAt: selected.file.savedAt, ...selected.file.progress }
      : occupied ? { slot: id, savedAt: occupied.savedAt, currentDay: null } : null;
    this.readySlots.set(id, meta);
    this.renderSlot(id, meta);
    row.versionBtn.setText(previous ? '回当前' : '上一版')
      .setVisible(preview.primary?.status === 'ready' && preview.backup?.status === 'ready');
    row.saveBtn.setVisible(!this.onResume && !previous);
    if (previous || this.onResume || preview.revision === null) row.saveBtn.setAlpha(.35).disableInteractive();
    else row.saveBtn.setAlpha(1).setInteractive({ useHandCursor: true });
    if (!occupied) return;
    const newer = preview.primary?.status === 'newer' || preview.backup?.status === 'newer';
    if (!selected) {
      const error = newer ? '存档版本较新，已锁定覆盖'
        : preview.revision === null ? '文件无法读取，已锁定覆盖' : '存档损坏或版本不兼容';
      row.meta.setText(`${error}\n${formatSavedAt(occupied.savedAt, true)}`).setColor(COLORS_HEX.LACQUER_ALERT);
      row.loadBtn.setAlpha(.35).disableInteractive();
      row.exportBtn.setAlpha(.35).disableInteractive();
      return;
    }
    if (previous) row.exportBtn.setVisible(false).disableInteractive();
    const { progress, savedAt } = selected.file;
    const note = generationNote(preview, selected.source);
    const date = [formatSavedAt(savedAt, true), note].filter(Boolean).join('　');
    row.meta.setText([progressName(progress), progressResources(progress), date].join('\n'));
    row.meta.setColor(note || progress.usedTownCopy ? COLORS_HEX.LACQUER_FOCUS : COLORS_HEX.PAPER_DIM);
  }

  private async onButton(slot: SaveSlotId, action: SlotAction): Promise<void> {
    if (this.busy || !this.visible || !this.readySlots.has(slot)) return;
    if (this.onResume && action !== 'load') return;
    const empty = this.readySlots.get(slot) === null;
    const preview = this.previews.get(slot);
    const generation = this.shownGeneration(slot);
    if (action === 'load' && !this.canLoad(slot)) return;
    if (action === 'save' && (this.previous.has(slot) || preview?.revision === null)) return;
    if (action === 'export' && (!this.canLoad(slot) || this.previous.has(slot))) return;
    if ((empty && (action === 'export' || action === 'load')) || (!empty && action === 'import')) return;
    if (action === 'export' || action === 'import') {
      await this.transferSlot(slot, action);
      return;
    }
    if (this.onResume) this.selectedSlot = slot;
    const now = Date.now();
    const pending = this.pendingConfirm;
    if (pending === null || pending.slot !== slot || pending.action !== action || now > pending.until) {
      // 第一次点击：进入确认态；换按钮/超时即失效。
      clearTimeout(this.confirmTimer);
      this.pendingConfirm = { slot, action, until: now + CONFIRM_WINDOW_MS };
      this.confirmTimer = setTimeout(() => this.clearConfirm(), CONFIRM_WINDOW_MS);
      this.refreshConfirmLabels();
      return;
    }

    this.clearConfirm();
    const request = this.revision;
    this.busy = true;
    try {
      if (action === 'save') {
        await saveToSlot(slot, this.store, preview?.revision ?? undefined);
        const slotDef = SAVE_SLOTS.find(s => s.id === slot);
        this.toast()?.show(`${slotDef?.label ?? slot} 已保存`, 'info', 2200);
        await this.refresh();
      } else {
        let state: Awaited<ReturnType<typeof loadFromSlot>> = null;
        let primaryFailure: { error: unknown } | undefined;
        let usedBackup = false;
        if (generation) {
          state = await loadPreviewedGeneration(slot, generation.source, generation.file.hash);
          usedBackup = generation.source === 'backup';
        } else {
          try {
            state = await loadFromSlot(slot);
          } catch (err) {
            primaryFailure = { error: err };
          }
        }
        if (request !== this.revision) return;
        if (state === null) {
          // 主档缺失或读入失败时尝试一次备份，不提正、不覆盖。
          state = await loadFromSlotBak(slot).catch(() => null);
          if (request !== this.revision) return;
          usedBackup = state !== null;
          if (!usedBackup && primaryFailure) throw primaryFailure.error;
        }
        if (state === null) {
          this.toast()?.show('该存档不存在或已损坏', 'error', 2600);
          await this.refresh();
          if (this.onResume && this.visible && this.revision === request + 1) {
            this.help.setText('此档与备份均不可读，请选其他存档或按 Esc 返回。');
          }
        } else {
          this.store.replaceState(state);
          registrySet(this.scene.registry, REGISTRY_KEYS.gameMode, state.mode);
          registrySet(this.scene.registry, REGISTRY_KEYS.countryName, state.founding?.countryName);
          registrySet(this.scene.registry, REGISTRY_KEYS.identity, state.founding?.identity);
          const summary = offlineSummary(this.store.settleOfflineReward());
          const previous = usedBackup && this.previous.has(slot);
          const title = previous ? '已载入上一版，两版存档均未改写'
            : usedBackup && primaryFailure ? '已从备份回退（坏档保留在原位）'
            : usedBackup ? '已从备份恢复（未改动存档文件）' : '读档成功';
          this.toast()?.show(summary ? title + '\n' + summary : title,
            !previous && usedBackup && primaryFailure ? 'error' : 'info', summary ? 6500 : usedBackup ? 3200 : 2200);
          this.hide();
          if (summary) this.onResume?.(usedBackup, summary);
          else this.onResume?.(usedBackup);
        }
      }
    } catch (err) {
      if (err instanceof SavePreviewChanged) {
        if (!this.visible || this.revision !== request) return;
        await this.refresh();
        if (this.visible && this.revision === request + 1) this.help.setText(err.message);
        return;
      }
      if (this.onResume && this.visible && request === this.revision) {
        this.help.setText('读档失败，请刷新后重试或按 Esc 返回。');
      }
      this.toast()?.show(`操作失败：${err instanceof Error ? err.message : String(err)}`, 'error', 3200);
    } finally {
      this.busy = false;
    }
  }

  private async transferSlot(slot: SaveSlotId, action: TransferAction): Promise<void> {
    this.busy = true;
    this.clearConfirm();
    try {
      if (action === 'import') {
        switch (await importSaveToSlot(slot)) {
          case 'imported':
            this.toast()?.show('已导入存档；如需继续，请手动读档', 'info', 3200);
            await this.refresh();
            break;
          case 'occupied':
            this.toast()?.show('该槽已有存档或备份，请选择空槽', 'error', 3000);
            await this.refresh();
            break;
          case 'incompatible':
            this.toast()?.show('文件损坏、太大或与当前版本不兼容', 'error', 3200);
            break;
          case 'cancelled':
            break;
        }
        return;
      }
      switch (await exportSaveFromSlot(slot)) {
        case 'primary':
          this.toast()?.show('已导出存档', 'info', 2200);
          break;
        case 'backup':
          this.toast()?.show('已导出备份（主档缺失或损坏）', 'info', 3200);
          break;
        case 'unavailable':
          this.toast()?.show('没有可导出的存档或备份', 'error', 2600);
          await this.refresh();
          break;
        case 'cancelled':
          break;
      }
    } catch (err) {
      this.toast()?.show(`${action === 'export' ? '导出' : '导入'}失败：${err instanceof Error ? err.message : String(err)}`, 'error', 3200);
    } finally {
      this.busy = false;
    }
  }

  private clearConfirm(): void {
    clearTimeout(this.confirmTimer);
    this.confirmTimer = undefined;
    this.pendingConfirm = null;
    if (this.visible) this.refreshConfirmLabels();
  }

  private refreshConfirmLabels(): void {
    const now = Date.now();
    const pending = this.pendingConfirm;
    const empty = pending && this.readySlots.get(pending.slot) === null;
    this.help.setText(this.onResume ? (pending ? '3 秒内再次按回车或点「读入？」确认，Esc 返回。'
      : '↑ / ↓ 选档，回车或点击两次读档，Esc 返回。')
      : pending === null ? '存档和读档需点两次确认，导入请选择空槽。'
      : pending.action === 'save' ? (empty ? '请在 3 秒内再次点击，保存当前进度。' : '请在 3 秒内再次点击确认保存，原进度将被覆盖。')
      : '请在 3 秒内再次点击确认读档，未保存的进度将丢失。');
    if (pending && this.previews.has(pending.slot)) {
      const label = SAVE_SLOTS.find(s => s.id === pending.slot)!.label;
      const file = this.shownGeneration(pending.slot);
      if (pending.action === 'save') {
        const warning = saveWarning(this.previews.get(pending.slot)!, this.store.getSaveProgress());
        this.help.setText(`${label}　${warning}。3 秒内再点确认。`);
      } else if (file) {
        const version = file.source === 'backup' ? '上一版备份' : '当前版';
        const warning = this.onResume ? '再按回车或点击确认' : '未保存进度会丢失，再点确认';
        this.help.setText(`${label} · ${version} · 第 ${file.file.progress.currentDay} 日　${warning}（3 秒）。`);
      }
    }
    for (const slot of SAVE_SLOTS) {
      const row = this.rows.get(slot.id);
      if (!row) continue;
      if (this.onResume) row.label.setText((this.selectedSlot === slot.id ? '› ' : '') + slot.label);
      const saving = pending !== null && pending.slot === slot.id && pending.action === 'save' && now <= pending.until;
      const loading = pending !== null && pending.slot === slot.id && pending.action === 'load' && now <= pending.until;
      row.saveBtn.setText(saving ? (empty ? '保存？' : '覆盖？') : '存档');
      row.loadBtn.setText(loading ? '读入？' : '读档');
    }
  }

  private toast(): { show: (m: string, kind?: 'info' | 'error', durationMs?: number) => void } | null {
    if (this.destroyed) return null;
    return registryGet(this.scene.registry, REGISTRY_KEYS.toast) as { show: (m: string, kind?: 'info' | 'error', durationMs?: number) => void } | undefined ?? null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.hide();
    this.destroyed = true;
    this.container.destroy(true);
    this.backdrop.destroy(true);
  }
}
