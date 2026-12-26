import type Phaser from 'phaser';

type PanelViewport = { width: number; height: number };

export function centeredPanel(view: PanelViewport, width: number, height: number) {
  const w = Math.min(width, view.width - 40);
  const h = Math.min(height, view.height - 40);
  return { x: Math.floor((view.width - w) / 2), y: Math.floor((view.height - h) / 2), w, h };
}

/** 全窗遮罩也覆盖了文字与表格。只允许点框外关闭，框内点击不传给底下的地图。 */
export function bindPanelBackdrop(
  zone: Phaser.GameObjects.Zone, view: PanelViewport, width: number, height: number, close: () => void,
): void {
  zone.on('pointerdown', (_pointer: unknown, localX: number, localY: number, event?: Phaser.Types.Input.EventData) => {
    event?.stopPropagation();
    const { x, y, w, h } = centeredPanel(view, width, height);
    if (localX < x || localX >= x + w || localY < y || localY >= y + h) close();
  });
}

/** Shared lacquer frame. Body stays quiet: ornaments cannot run through labels. */
export const LACQUER_FRAME = {
  surface: 0x2b231c,
  inset: 0x211c16,
  outline: 0x806b4b,
  accent: 0xc2a573,
} as const;

export function drawDecorativePanelFrame(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  mapSide: 'left' | 'right',
): void {
  if (w < 12 || h < 12) return;
  const c = LACQUER_FRAME;
  g.fillStyle(c.surface, 0.98);
  g.fillRect(x, y, w, h);
  g.fillStyle(c.inset, 0.42);
  g.fillRect(x + 5, y + 5, w - 10, h - 10);
  g.lineStyle(1, c.outline, 1);
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  g.lineStyle(1, c.outline, 0.32);
  g.strokeRect(x + 5, y + 5, w - 10, h - 10);
  const edge = mapSide === 'right' ? x + w - 3 : x + 1;
  const cap = Math.min(32, h - 8);
  g.fillStyle(c.accent, 0.88);
  g.fillRect(edge, y + 5, 2, cap);
  g.fillRect(edge, y + h - cap - 5, 2, cap);
}
