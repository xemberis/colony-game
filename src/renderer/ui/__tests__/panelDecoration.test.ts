import { describe, expect, it, vi } from 'vitest';
import { bindPanelBackdrop, drawDecorativePanelFrame, LACQUER_FRAME } from '../panelDecoration';
import { makeFakeGraphics, makeFakeZone } from './fakeScene';

const paint = (g: ReturnType<typeof makeFakeGraphics>, w: number, h: number, edge: 'left' | 'right') =>
  drawDecorativePanelFrame(g as unknown as Parameters<typeof drawDecorativePanelFrame>[0], 10, 20, w, h, edge);

describe('shared lacquer panel frame', () => {
  it('consumes inside clicks without dismissing and measures the resized backdrop on each click', () => {
    const zone = makeFakeZone();
    const view = { width: 1200, height: 800 };
    const close = vi.fn();
    bindPanelBackdrop(zone as never, view, 600, 480, close);
    const stopPropagation = vi.fn();
    zone.handlers.pointerdown!(null, 300, 160, { stopPropagation });
    expect(close).not.toHaveBeenCalled();
    zone.handlers.pointerdown!(null, 299, 160, { stopPropagation });
    expect(close).toHaveBeenCalledOnce();
    view.width = 720;
    zone.handlers.pointerdown!(null, 299, 160, { stopPropagation });
    expect(close).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledTimes(3);
  });
  it('keeps the interior clear and intact, with no overlaid rivets', () => {
    const g = makeFakeGraphics();
    paint(g, 300, 500, 'left');
    expect(g.clear).not.toHaveBeenCalled();
    expect(g.fillStyle).toHaveBeenNthCalledWith(1, LACQUER_FRAME.surface, 0.98);
    expect(g.fillRect).toHaveBeenNthCalledWith(1, 10, 20, 300, 500);
    expect(g.strokeRect).toHaveBeenCalledTimes(2);
    expect(g.fillCircle).not.toHaveBeenCalled();
  });
  it('keeps both accents on the outside edge and within bounds', () => {
    const g = makeFakeGraphics();
    paint(g, 300, 500, 'right');
    expect(g.fillRect).toHaveBeenNthCalledWith(3, 307, 25, 2, 32);
    expect(g.fillRect).toHaveBeenNthCalledWith(4, 307, 483, 2, 32);
  });
  it('does not paint invalid dimensions during resize', () => {
    const g = makeFakeGraphics();
    paint(g, 300, 0, 'left');
    expect(g.fillRect).not.toHaveBeenCalled();
  });
});
