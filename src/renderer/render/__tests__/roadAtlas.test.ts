import { describe, expect, it, vi } from 'vitest';
import { ensureRoadAtlas, paintRoad, ROAD_ATLAS } from '../roadAtlas';

function context() {
  return {
    lineTo: vi.fn(), moveTo: vi.fn(), beginPath: vi.fn(), stroke: vi.fn(), arc: vi.fn(),
    fill: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(), rotate: vi.fn(),
    translate: vi.fn(), scale: vi.fn(),
  };
}

describe('街道路面图集', () => {
  it('每种道路有 16 种方向组合，多次进入城邑只生成一次', () => {
    const ctx = context();
    const sheet = { add: vi.fn(), getContext: () => ctx, refresh: vi.fn() };
    const textures = { exists: vi.fn().mockReturnValueOnce(false).mockReturnValue(true), createCanvas: vi.fn(() => sheet) };
    expect(ensureRoadAtlas(textures as never)).toBe(true);
    expect(ensureRoadAtlas(textures as never)).toBe(true);
    expect(textures.createCanvas).toHaveBeenCalledExactlyOnceWith(ROAD_ATLAS, 1152, 384);
    expect(sheet.add).toHaveBeenCalledTimes(32);
    expect(sheet.add).toHaveBeenLastCalledWith('road-31', 0, 1008, 288, 144, 96);
    expect(sheet.refresh).toHaveBeenCalledOnce();
    expect(ctx.save.mock.calls.length).toBe(ctx.restore.mock.calls.length);
  });

  it('孤立路格不伸出路段，双向道路只绘制对应两条半段', () => {
    const ctx = context();
    paintRoad(ctx as never, 0, true);
    expect(ctx.lineTo).not.toHaveBeenCalled();
    paintRoad(ctx as never, 1 | 2, true);
    expect(ctx.lineTo).toHaveBeenCalledTimes(6);
    expect(ctx.lineTo).toHaveBeenCalledWith(24 * 1.02, 12 * 1.02);
    expect(ctx.lineTo).toHaveBeenCalledWith(-24 * 1.02, -12 * 1.02);
    expect(ctx.rotate).toHaveBeenCalledTimes(2);
  });

  it('纹理分配失败仍允许调用者绘制原有路网', () => {
    expect(ensureRoadAtlas({ exists: () => false, createCanvas: () => null } as never)).toBe(false);
  });
});
