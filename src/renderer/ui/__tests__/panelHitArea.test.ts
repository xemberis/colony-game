import { describe, expect, it, vi } from 'vitest';
import { InfluencePanel } from '../InfluencePanel';
import { SaveLoadPanel } from '../SaveLoadPanel';
import { makeFakeScene, makeFakeGraphics } from './fakeScene';
import type { panelHitArea } from '../panelHitArea';

describe.each([SaveLoadPanel, InfluencePanel])('Graphics 浮层区域', (Panel) => {
  it(`${Panel.name} 提供 Phaser 配置对象，遮罩随屏幕缩放，面板不截获框外点击`, () => {
    const scene = makeFakeScene();
    const panel = new Panel(scene as never, { on: vi.fn(), off: vi.fn() } as never);
    const surfaces = scene.add.graphics.mock.results.map(
      (item: { value: ReturnType<typeof makeFakeGraphics> }) => item.value,
    );
    type Config = ReturnType<typeof panelHitArea>;
    const [backdrop, body] = surfaces.map((g: ReturnType<typeof makeFakeGraphics>) =>
      (g.setInteractive as { mock: { calls: [[Config]] } }).mock.calls[0][0]) as [Config, Config];
    expect(backdrop.hitArea).toBeDefined();
    expect(body.hitArea).toBeDefined();
    expect(backdrop.hitAreaCallback(backdrop.hitArea, 1399, 500)).toBe(false);
    scene.scale.width = 1400;
    panel.layout();
    expect(backdrop.hitAreaCallback(backdrop.hitArea, 1399, 500)).toBe(true);
    expect(body.hitAreaCallback(body.hitArea, 0, 0)).toBe(true);
    expect(body.hitAreaCallback(body.hitArea, -1, 0)).toBe(false);
    expect(body.hitAreaCallback(body.hitArea, Panel.PANEL_W, 0)).toBe(false);
    expect(body.hitAreaCallback(body.hitArea, 10, Panel.PANEL_H)).toBe(false);
    panel.destroy();
  });
});
