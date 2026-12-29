/**
 * MapRenderer 的纯逻辑层测试。Phaser scene/graphics 部分用 mock 替代——
 * 我们只验证 coordinate math 和事件路径，不验证 WebGL 渲染本身。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MapRenderer, MAP_ZOOM_MAX, PANEL_COLLAPSED_WIDTH } from '../MapRenderer';
import * as groundTexture from '../groundTexture';
import { WorldMapAccessor } from '../../state/worldMap';
import type { WorldMap } from '../../data/mapSchema';
import type { BuildingInstance } from '../../data/schema';
import { TILE_SIZE } from '../mapColors';
import { COLORS, UI } from '../../ui/palette';
import { RIVER_EDGE } from '../../data/scatterConfig';

function makeMap(w = 8, h = 8): WorldMap {
  const tiles = [];
  for (let i = 0; i < w * h; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: w, height: h, tiles, resourceNodes: [], seed: 0 };
}

function makeFakeGraphics() {
  const fakeMask = { destroy: vi.fn() };
  return {
    clear: vi.fn().mockReturnThis(),
    fillStyle: vi.fn().mockReturnThis(),
    fillRect: vi.fn().mockReturnThis(),
    fillEllipse: vi.fn().mockReturnThis(),
    setPosition: vi.fn().mockReturnThis(),
    lineStyle: vi.fn().mockReturnThis(),
    strokeRect: vi.fn().mockReturnThis(),
    lineBetween: vi.fn().mockReturnThis(),
    strokeTriangle: vi.fn().mockReturnThis(),
    fillTriangle: vi.fn().mockReturnThis(),
    fillCircle: vi.fn().mockReturnThis(),
    strokeCircle: vi.fn().mockReturnThis(),
    fillPoints: vi.fn().mockReturnThis(),
    strokePoints: vi.fn().mockReturnThis(),
    beginPath: vi.fn().mockReturnThis(),
    moveTo: vi.fn().mockReturnThis(),
    lineTo: vi.fn().mockReturnThis(),
    closePath: vi.fn().mockReturnThis(),
    strokePath: vi.fn().mockReturnThis(),
    fillPath: vi.fn().mockReturnThis(),
    setVisible: vi.fn().mockReturnThis(),
    setMask: vi.fn().mockReturnThis(),
    clearMask: vi.fn().mockReturnThis(),
    setDepth: vi.fn().mockReturnThis(),
    setScrollFactor: vi.fn().mockReturnThis(),
    setAlpha: vi.fn().mockReturnThis(),
    createGeometryMask: vi.fn(() => fakeMask),
    destroy: vi.fn(),
  };
}

interface FakeText {
  x: number; y: number; visible: boolean; text: string; alpha: number; style: Record<string, unknown>;
  fontSize: number | null; color: string;
  setScale: ReturnType<typeof vi.fn>;
  setOrigin: ReturnType<typeof vi.fn>;
  setPosition: ReturnType<typeof vi.fn>;
  setVisible: ReturnType<typeof vi.fn>;
  setText: ReturnType<typeof vi.fn>;
  setAlpha: ReturnType<typeof vi.fn>;
  setStyle: ReturnType<typeof vi.fn>;
  setFontSize: ReturnType<typeof vi.fn>;
  setColor: ReturnType<typeof vi.fn>;
  setDepth: ReturnType<typeof vi.fn>;
  setMask: ReturnType<typeof vi.fn>;
  clearMask: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

function makeFakeText(): FakeText {
  const t: FakeText = {
    x: 0, y: 0, visible: true, text: '', alpha: 1, style: {}, fontSize: null, color: '',
    setScale: vi.fn().mockReturnThis(),
    setOrigin: vi.fn().mockImplementation(function (this: FakeText) { return this; }),
    setPosition: vi.fn().mockImplementation(function (this: FakeText, x: number, y: number) {
      this.x = x; this.y = y; return this;
    }),
    setVisible: vi.fn().mockImplementation(function (this: FakeText, v: boolean) { this.visible = v; return this; }),
    setText: vi.fn().mockImplementation(function (this: FakeText, s: string) { this.text = s; return this; }),
    setAlpha: vi.fn().mockImplementation(function (this: FakeText, a: number) { this.alpha = a; return this; }),
    setStyle: vi.fn().mockImplementation(function (this: FakeText, s: Record<string, unknown>) {
      this.style = { ...this.style, ...s }; return this;
    }),
    setFontSize: vi.fn().mockImplementation(function (this: FakeText, n: number) { this.fontSize = n; return this; }),
    setColor: vi.fn().mockImplementation(function (this: FakeText, c: string) { this.color = c; return this; }),
    setDepth: vi.fn().mockImplementation(function (this: FakeText) { return this; }),
    setMask: vi.fn().mockImplementation(function (this: FakeText) { return this; }),
    clearMask: vi.fn().mockImplementation(function (this: FakeText) { return this; }),
    destroy: vi.fn(),
  };
  return t;
}

interface TweenConfig {
  targets: unknown;
  alpha?: number;
  duration?: number;
  onComplete?: () => void;
}

function makeFakeImage() {
  const im = {
    x: 0, y: 0, visible: true, alpha: 1, key: '', width: 256, height: 256, rotation: 0,
    setRotation: vi.fn().mockImplementation(function (this: typeof im, r: number) { this.rotation = r; return this; }),
    setScale: vi.fn().mockImplementation(function (this: typeof im) { return this; }),
    setOrigin: vi.fn().mockImplementation(function (this: typeof im) { return this; }),
    setPosition: vi.fn().mockImplementation(function (this: typeof im, x: number, y: number) {
      this.x = x; this.y = y; return this;
    }),
    setVisible: vi.fn().mockImplementation(function (this: typeof im, v: boolean) { this.visible = v; return this; }),
    setAlpha: vi.fn().mockImplementation(function (this: typeof im, a: number) { this.alpha = a; return this; }),
    setDisplaySize: vi.fn().mockImplementation(function (this: typeof im) { return this; }),
    setFlipX: vi.fn().mockImplementation(function (this: typeof im) { return this; }),
    setDepth: vi.fn().mockImplementation(function (this: typeof im) { return this; }),
    setTexture: vi.fn().mockImplementation(function (this: typeof im, k: string) { this.key = k; return this; }),
    setMask: vi.fn().mockImplementation(function (this: typeof im) { return this; }),
    clearMask: vi.fn().mockImplementation(function (this: typeof im) { return this; }),
    setTint: vi.fn().mockReturnThis(),
    clearTint: vi.fn().mockReturnThis(),
    destroy: vi.fn(),
  };
  return im;
}

function makeFakeScene(camWidth = 1366, camHeight = 800, textureExists: (key: string) => boolean = () => false) {
  const graphicsCalls: ReturnType<typeof makeFakeGraphics>[] = [];
  const textCalls: FakeText[] = [];
  const imageCalls: ReturnType<typeof makeFakeImage>[] = [];
  const tweenCalls: TweenConfig[] = [];
  const fakeEmitter = { setDepth: vi.fn(), destroy: vi.fn() };
  return {
    cameras: { main: { width: camWidth, height: camHeight } },
    textures: { exists: vi.fn(textureExists) },
    make: {
      graphics: vi.fn(() => {
        const g = makeFakeGraphics();
        (g as unknown as Record<string, unknown>).generateTexture = vi.fn();
        return g;
      }),
    },
    add: {
      graphics: vi.fn(() => {
        const g = makeFakeGraphics();
        graphicsCalls.push(g);
        return g;
      }),
      text: vi.fn((_x?: number, _y?: number, content?: string) => {
        const t = makeFakeText();
        if (typeof content === 'string') t.text = content;
        textCalls.push(t);
        return t;
      }),
      image: vi.fn((_x: number, _y: number, key: string) => {
        const im = makeFakeImage();
        im.key = key;
        imageCalls.push(im);
        return im;
      }),
      particles: vi.fn(() => fakeEmitter),
    },
    tweens: {
      add: vi.fn((cfg: TweenConfig) => {
        tweenCalls.push(cfg);
        const tween = { stop: vi.fn() };
        (cfg as TweenConfig & { _tween?: { stop: ReturnType<typeof vi.fn> } })._tween = tween;
        return tween;
      }),
    },
    _graphics: graphicsCalls,
    _texts: textCalls,
    _images: imageCalls,
    _tweens: tweenCalls,
  } as never;
}

describe('MapRenderer.screenToGrid', () => {
  let renderer: MapRenderer;
  const mapW = 8;
  const mapH = 8;
  // origin 居中于"可用视口"——扣 HUD 顶栏 + 左右面板后的中央矩形（与 MapRenderer.computeOrigin 同步）
  const camW = 1366;
  const camH = 800;

  beforeEach(() => {
    const acc = new WorldMapAccessor(makeMap(mapW, mapH));
    renderer = new MapRenderer(makeFakeScene(camW, camH), acc);
  });

  it('gridToScreen(tile中心) → screenToGrid 往返回原格（等距）', () => {
    for (const [gx, gy] of [[0, 0], [1, 0], [0, 1], [3, 4], [7, 7], [5, 2]]) {
      const s = renderer.gridToScreen(gx!, gy!);
      expect(renderer.screenToGrid(s.x, s.y)).toEqual({ x: gx, y: gy });
    }
  });

  it('地图菱形之外的点返回 null', () => {
    const s = renderer.gridToScreen(0, 0);
    expect(renderer.screenToGrid(s.x - 100000, s.y)).toBeNull(); // 远左
    expect(renderer.screenToGrid(s.x, s.y - 100000)).toBeNull(); // 远上
    expect(renderer.screenToGrid(s.x + 100000, s.y)).toBeNull(); // 远右
  });

  it('returns null for NaN / Infinity inputs', () => {
    expect(renderer.screenToGrid(NaN, 0)).toBeNull();
    expect(renderer.screenToGrid(0, NaN)).toBeNull();
    expect(renderer.screenToGrid(Infinity, 0)).toBeNull();
    expect(renderer.screenToGrid(0, -Infinity)).toBeNull();
  });
});

describe('MapRenderer.gridToScreen / introspection', () => {
  it('gridToScreen is the inverse of screenToGrid for tile-centered coords', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const renderer = new MapRenderer(makeFakeScene(1366, 800), acc);
    const screen = renderer.gridToScreen(3, 4);
    // top-left of (3,4) tile, plus 1px to be strictly inside that tile
    const back = renderer.screenToGrid(screen.x + 1, screen.y + 1);
    expect(back).toEqual({ x: 3, y: 4 });
  });

  it('getTileSize / getOrigin / getDimensions surface basic geometry', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const renderer = new MapRenderer(makeFakeScene(1366, 800), acc);
    expect(renderer.getTileSize()).toBeGreaterThan(0);
    expect(renderer.getDimensions()).toEqual({ width: 8, height: 8 });
    const origin = renderer.getOrigin();
    expect(Number.isInteger(origin.x)).toBe(true);
    expect(Number.isInteger(origin.y)).toBe(true);
  });
});

describe('MapRenderer.setHoverPreview', () => {
  it('null preview clears the hover layer', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const hoverGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[3]!;
    renderer.setHoverPreview(null);
    expect(hoverGfx.clear).toHaveBeenCalled();
    expect(hoverGfx.fillPoints).not.toHaveBeenCalled();
  });

  it('valid preview draws a green diamond (1 fillPoints + 1 strokePoints)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const hoverGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[3]!;
    renderer.setHoverPreview({ gridX: 2, gridY: 3, w: 2, h: 2, valid: true });
    expect(hoverGfx.clear).toHaveBeenCalledTimes(1);
    expect(hoverGfx.fillPoints).toHaveBeenCalledTimes(1);
    expect(hoverGfx.strokePoints).toHaveBeenCalledTimes(1);
    expect(hoverGfx.lineBetween).not.toHaveBeenCalled();
  });

  it('invalid preview keeps the footprint but adds a two-tone X', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const hoverGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[3]!;
    renderer.setHoverPreview({ gridX: 0, gridY: 0, w: 1, h: 1, valid: false });
    expect(hoverGfx.fillPoints).toHaveBeenCalledTimes(1);
    expect(hoverGfx.strokePoints).toHaveBeenCalledTimes(1);
    const [rising, falling, risingInkCopy, fallingInkCopy] = hoverGfx.lineBetween.mock.calls;
    expect(hoverGfx.lineBetween).toHaveBeenCalledTimes(4);
    expect(rising).toEqual(risingInkCopy);
    expect(falling).toEqual(fallingInkCopy);
    expect(rising?.slice(0, 1)).toEqual(falling?.slice(0, 1));
    expect(rising?.[1]).toBeLessThan(falling?.[1]);
    expect(rising?.[3]).toBeGreaterThan(falling?.[3]);

    hoverGfx.lineBetween.mockClear();
    renderer.setHoverPreview({ gridX: 1, gridY: 0, w: 1, h: 1, valid: true });
    expect(hoverGfx.clear).toHaveBeenCalledTimes(2);
    expect(hoverGfx.lineBetween).not.toHaveBeenCalled();
  });

  it('NaN gridX / non-positive size silently clears (no throw)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const hoverGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[3]!;
    renderer.setHoverPreview({ gridX: NaN, gridY: 0, w: 1, h: 1, valid: true });
    renderer.setHoverPreview({ gridX: 0, gridY: 0, w: 0, h: 1, valid: true });
    expect(hoverGfx.fillPoints).not.toHaveBeenCalled();
  });
});

describe('MapRenderer.bake (terrain / nodes)', () => {
  it('skips out-of-bounds resource nodes with a warning instead of drawing them', () => {
    const tiles = [];
    for (let i = 0; i < 4 * 4; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
    const map: WorldMap = {
      width: 4, height: 4, tiles, seed: 0,
      resourceNodes: [
        { kind: 'forest_node', position: { x: 1, y: 1 }, remaining: 50 }, // valid
        { kind: 'forest_node', position: { x: 99, y: 0 }, remaining: 50 }, // OOB → skip
        { kind: 'river_node', position: { x: -1, y: 0 }, remaining: 100 }, // OOB → skip
      ],
    };
    const acc = new WorldMapAccessor(map);
    const scene = makeFakeScene();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    new MapRenderer(scene, acc);
    const nodesGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[1]!;
    // only the 1 valid node should be drawn（菱形 pip：每个节点一个高光 fillCircle）
    expect(nodesGfx.fillCircle).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });


  it('keeps the resource pips inside their own isometric tiles', () => {
    const map = makeMap();
    map.resourceNodes = [
      { kind: 'forest_node', position: { x: 1, y: 2 }, remaining: 50 },
      { kind: 'stone_node', position: { x: 2, y: 3 }, remaining: 50 },
      { kind: 'river_node', position: { x: 5, y: 5 }, remaining: 50 },
    ];
    const scene = makeFakeScene();
    new MapRenderer(scene, new WorldMapAccessor(map));
    const gfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics;
    expect(gfx[1]!.fillPoints).toHaveBeenCalledTimes(6);
    for (const [i, node] of map.resourceNodes.entries()) {
      const tile = gfx[0]!.fillPoints.mock.calls[node.position.y * map.width + node.position.x]![0] as { x: number; y: number }[];
      const [top, right, bottom, left] = tile;
      const cx = (left!.x + right!.x) / 2, cy = (top!.y + bottom!.y) / 2;
      for (const [poly] of gfx[1]!.fillPoints.mock.calls.slice(2 * i, 2 * i + 2)) {
        for (const { x, y } of poly as { x: number; y: number }[]) {
          const diamondDistance = Math.abs(x - cx) / (right!.x - cx) + Math.abs(y - cy) / (bottom!.y - cy);
          expect(diamondDistance).toBeLessThan(1);
        }
      }
    }
  });

  it('paints each base tile once and draws shoreline detail separately', () => {
    const tiles = [];
    for (let i = 0; i < 4 * 4; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
    tiles[0] = { terrain: 'river' as const, buildable: false };
    const map: WorldMap = {
      width: 4, height: 4, tiles, seed: 0,
      resourceNodes: [
        { kind: 'river_node', position: { x: 0, y: 0 }, remaining: 100 },
        { kind: 'forest_node', position: { x: 2, y: 2 }, remaining: 50 },
      ],
    };
    const acc = new WorldMapAccessor(map);
    const scene = makeFakeScene();
    new MapRenderer(scene, acc);
    // first graphics = terrain：等距每 tile 画一个菱形 fillPoints（4×4=16 个）；
    // Shoreline detail is baked separately; each base tile draws exactly once.
    const terrainGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[0]!;
    expect(terrainGfx.fillPoints).toHaveBeenCalledTimes(16);
    const detail = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[5]!;
    expect(detail.fillPoints).toHaveBeenCalled();
    // second graphics = nodes (2 nodes)：菱形 pip 用 fillPoints（每节点 2 个：描边+本体）+ 高光 fillCircle（每节点 1）
    const nodesGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[1]!;
    expect(nodesGfx.fillPoints).toHaveBeenCalledTimes(4);
    expect(nodesGfx.fillCircle).toHaveBeenCalledTimes(2);
  });
});

describe('MapRenderer.rerenderBuildings', () => {
  it('clears and redraws each frame the method is called', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const buildingsGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[2]!;
    renderer.rerenderBuildings([]);
    expect(buildingsGfx.clear).toHaveBeenCalledTimes(1);
    renderer.rerenderBuildings([]);
    expect(buildingsGfx.clear).toHaveBeenCalledTimes(2);
  });

  it('destroy is idempotent (safe to call twice) — destroys all graphics including the terrain detail layer', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const gfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics;
    // v0.9 Pillar 1.1：terrainGfx + nodesGfx + buildingsGfx + hoverGfx + viewportMaskGfx
    expect(gfx).toHaveLength(6);
    renderer.destroy();
    for (let i = 0; i < gfx.length; i++) expect(gfx[i]!.destroy).toHaveBeenCalledTimes(1);
    // second call is a no-op, must not crash or re-destroy
    renderer.destroy();
    for (let i = 0; i < gfx.length; i++) expect(gfx[i]!.destroy).toHaveBeenCalledTimes(1);
  });

  it('sigil pool shrinks when buildings decrease (no memory leak)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    // 3 buildings → pool grows to 3
    renderer.rerenderBuildings([
      { defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
      { defId: 'bld_house', position: { x: 1, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
      { defId: 'bld_well', position: { x: 2, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
    ]);
    const texts = (scene as unknown as { _texts: FakeText[] })._texts;
    expect(texts).toHaveLength(3);
    // 后续只剩 1 building → pool 应缩到 1，多余的 2 个 destroy()
    renderer.rerenderBuildings([
      { defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
    ]);
    // 后两个 text destroy 应被调用一次
    expect(texts[1]!.destroy).toHaveBeenCalledTimes(1);
    expect(texts[2]!.destroy).toHaveBeenCalledTimes(1);
  });

  it('reusing a sigil with same fontPx + color does NOT call setFontSize/setColor (perf)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const b = { defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working' as const, tier: 1 as const, constructionProgress: 100, modifiers: [] };
    renderer.rerenderBuildings([b]);
    const t = (scene as unknown as { _texts: FakeText[] })._texts[0]!;
    // 第一次构造时不会调 setFontSize（构造 style 已带），重置 mock 计数后第二次重画
    t.setFontSize.mockClear();
    t.setColor.mockClear();
    renderer.rerenderBuildings([b]);
    expect(t.setFontSize).not.toHaveBeenCalled();
    expect(t.setColor).not.toHaveBeenCalled();
  });

  it('reusing a sigil with status change (working ↔ constructing) DOES call setColor', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.rerenderBuildings([
      { defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
    ]);
    const t = (scene as unknown as { _texts: FakeText[] })._texts[0]!;
    t.setFontSize.mockClear();
    t.setColor.mockClear();
    renderer.rerenderBuildings([
      { defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'constructing', tier: 1, constructionProgress: 50, modifiers: [] },
    ]);
    expect(t.setColor).toHaveBeenCalledTimes(1);
  });

  it('v0.9 sprite path: when texture exists, image is created and sigil is hidden', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    // 自定义 textureExists：仅 bld_house 有图，其他都没
    const scene = makeFakeScene(1366, 800, (key) => key === 'bld_house');
    const renderer = new MapRenderer(scene, acc);
    renderer.rerenderBuildings([
      { defId: 'bld_house', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
    ]);
    const images = (scene as unknown as { _images: ReturnType<typeof makeFakeImage>[] })._images;
    const texts = (scene as unknown as { _texts: FakeText[] })._texts;
    // sprite 命中 → 创建 image
    expect(images).toHaveLength(1);
    expect(images[0]!.key).toBe('bld_house');
    // sprite 命中 → 沙印 setVisible(false)（最后一次调用是 hide）
    expect(texts[0]!.visible).toBe(false);
  });

  it('v0.9 sprite fallback: when texture missing, sigil is shown and no image is created', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene(1366, 800, () => false);  // 全部缺图
    const renderer = new MapRenderer(scene, acc);
    renderer.rerenderBuildings([
      { defId: 'bld_house', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
    ]);
    const images = (scene as unknown as { _images: ReturnType<typeof makeFakeImage>[] })._images;
    const texts = (scene as unknown as { _texts: FakeText[] })._texts;
    expect(images).toHaveLength(0);
    expect(texts).toHaveLength(1);
    expect(texts[0]!.visible).toBe(true);
  });

  it('skips buildings whose defId is unknown', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const buildingsGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[2]!;
    renderer.rerenderBuildings([
      { defId: 'bld_does_not_exist', position: { x: 1, y: 1 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] },
    ]);
    // skipping → no fillRect calls for buildings
    expect(buildingsGfx.fillRect).not.toHaveBeenCalled();
  });
});

describe('MapRenderer.recenter (Slice G hardening)', () => {
  function makeFakeSceneWithSetPosition(camW: number, camH: number) {
    const cam = { width: camW, height: camH };
    const graphicsCalls: Array<ReturnType<typeof makeFakeGraphics> & { setPosition: ReturnType<typeof vi.fn> }> = [];
    const textCalls: FakeText[] = [];
    const tweenCalls: TweenConfig[] = [];
    const scene = {
      cameras: { main: cam },
      textures: { exists: vi.fn(() => false) }, // 地貌贴图不存在 → 回退色块路径
      add: {
        graphics: vi.fn(() => {
          const g = { ...makeFakeGraphics(), setPosition: vi.fn().mockReturnThis() };
          graphicsCalls.push(g);
          return g;
        }),
        text: vi.fn(() => {
          const t = makeFakeText();
          textCalls.push(t);
          return t;
        }),
      },
      tweens: {
        add: vi.fn((cfg: TweenConfig) => {
          tweenCalls.push(cfg);
          const tween = { stop: vi.fn() };
          (cfg as TweenConfig & { _tween?: { stop: ReturnType<typeof vi.fn> } })._tween = tween;
          return tween;
        }),
      },
      _graphics: graphicsCalls,
      _texts: textCalls,
      _tweens: tweenCalls,
      _setCamSize(w: number, h: number) { cam.width = w; cam.height = h; },
    };
    return scene as never;
  }

  it('recenter on enlarged window moves origin and re-positions all paint layers', () => {
    const scene = makeFakeSceneWithSetPosition(800, 600);
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const renderer = new MapRenderer(scene, acc);
    const initial = renderer.getOrigin();

    // simulate window resize
    (scene as unknown as { _setCamSize(w: number, h: number): void })._setCamSize(1600, 1000);
    renderer.recenter();

    const updated = renderer.getOrigin();
    expect(updated.x).toBeGreaterThan(initial.x);
    expect(updated.y).toBeGreaterThan(initial.y);

    // 4 paint layers (terrain/nodes/buildings/hover) should have setPosition called.
    // 第 5 个是 viewportMaskGfx —— 它不画任何东西、固定 (0,0)，不参与 setPosition。
    const gfx = (scene as unknown as { _graphics: Array<{ setPosition: ReturnType<typeof vi.fn> }> })._graphics;
    expect(gfx).toHaveLength(6);
    for (let i = 0; i < 4; i++) {
      expect(gfx[i]!.setPosition).toHaveBeenCalledWith(updated.x, updated.y);
    }
    expect(gfx[5]!.setPosition).toHaveBeenCalledWith(updated.x, updated.y);
  });

  it('recenter is a no-op if camera dimensions unchanged', () => {
    const scene = makeFakeSceneWithSetPosition(800, 600);
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const renderer = new MapRenderer(scene, acc);
    renderer.recenter();
    const gfx = (scene as unknown as { _graphics: Array<{ setPosition: ReturnType<typeof vi.fn> }> })._graphics;
    // 仅检查 4 个 paint layer 没被 setPosition；viewportMaskGfx 索引 4 跳过
    for (let i = 0; i < 4; i++) {
      expect(gfx[i]!.setPosition).not.toHaveBeenCalled();
    }
  });
});

describe('MapRenderer zoom floor + resize re-fit (DeepSeek Finding 1)', () => {
  // 带状态的相机：支持 zoom / setZoom / scrollX/Y / 改尺寸，用于验证缩放下限与 resize 重夹。
  function makeZoomScene(camW: number, camH: number) {
    const cam = {
      width: camW, height: camH, zoom: 1, scrollX: 0, scrollY: 0,
      setZoom: vi.fn(function (this: { zoom: number }, z: number) { this.zoom = z; return this; }),
      setBackgroundColor: vi.fn(),
    };
    return {
      cameras: { main: cam },
      textures: { exists: vi.fn(() => false) },
      add: {
        graphics: vi.fn(() => ({ ...makeFakeGraphics(), setPosition: vi.fn().mockReturnThis() })),
        text: vi.fn(() => makeFakeText()),
      },
      tweens: { add: vi.fn(() => ({ stop: vi.fn() })) },
      _setCamSize(w: number, h: number) { cam.width = w; cam.height = h; },
      _cam: cam,
    } as never;
  }

  it('v4: large map opens at default cover zoom (getDefaultZoom) and zoom-out floor is whole-map fit (min)', () => {
    const scene = makeZoomScene(1366, 800);
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    const cover = renderer.getDefaultZoom();
    const fit = renderer.getMinZoom();
    expect(cover).toBeGreaterThan(0.08);          // 受 floor 0.08 约束以上
    expect(cover).toBeLessThan(1);                // 80×80 远大于视口 → cover < 1
    expect(cover).toBeGreaterThanOrEqual(fit);    // 铺满档 ≥ 整图档（2:1 菱形 + 横屏 → 严格更大）
    // 开局 = 铺满档（默认视图；v4 起可继续放大到近景，见下一条测试）
    expect(renderer.getMapZoom()).toBeCloseTo(cover, 5);
  });

  it('v4: getMaxZoom is a close-up ceiling above cover (玩家可放大到近景), capped by MAP_ZOOM_MAX', () => {
    const scene = makeZoomScene(1920, 1080);
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    const cover = renderer.getDefaultZoom();
    const maxIn = renderer.getMaxZoom();
    expect(maxIn).toBeGreaterThan(cover);         // 近景上限严格高于铺满档 → 解锁了放大
    expect(maxIn).toBeLessThanOrEqual(MAP_ZOOM_MAX + 1e-9);
    expect(Number.isFinite(maxIn)).toBe(true);    // 永不为 NaN（渲染器对 NaN zoom 零容忍）
    // 玩家放大到上限后，确实停在近景档而非铺满档
    renderer.setMapZoom(99, 960, 540);
    expect(renderer.getMapZoom()).toBeCloseTo(maxIn, 5);
    expect(renderer.getMapZoom()).toBeGreaterThan(cover);
  });

  it('v2: setMapZoom cannot exceed getMaxZoom (max-zoom lock)', () => {
    const scene = makeZoomScene(1366, 800);
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    renderer.setMapZoom(99); // 尝试放到很大
    expect(renderer.getMapZoom()).toBeCloseTo(renderer.getMaxZoom(), 5);
    renderer.setMapZoom(0); // 尝试缩到很小
    expect(renderer.getMapZoom()).toBeCloseTo(renderer.getMinZoom(), 5);
  });

  it('v2: rebuildAfterResize re-fits to the whole-map max zoom (a below-fit zoom is lifted back)', () => {
    const scene = makeZoomScene(1366, 800);
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    (scene as unknown as { _cam: { zoom: number } })._cam.zoom = 0.02;
    (scene as unknown as { _setCamSize(w: number, h: number): void })._setCamSize(1920, 1080);
    renderer.rebuildAfterResize();
    expect(renderer.getMapZoom()).toBeCloseTo(renderer.getDefaultZoom(), 5);
    expect(renderer.getMapZoom()).toBeGreaterThanOrEqual(renderer.getMinZoom() - 1e-6);
  });

  it('v2: rebuildAfterResize always re-fits to whole map (never keeps an above-fit zoom)', () => {
    const scene = makeZoomScene(1366, 800);
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    (scene as unknown as { _cam: { zoom: number } })._cam.zoom = 1.5;  // 强塞一个不可能的放大值
    renderer.rebuildAfterResize();
    expect(renderer.getMapZoom()).toBeCloseTo(renderer.getDefaultZoom(), 5);  // 始终回到铺满默认档
  });

  it('手动平移后折叠、连续改尺寸和延迟重绘均保留中心点，重置后恢复开局自适应', () => {
    const scene = makeZoomScene(1366, 768);
    const resize = (scene as unknown as { _setCamSize(w: number, h: number): void })._setCamSize;
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    let collapsed = false;
    renderer.setPanelLayoutSource({ isLeftCollapsed: () => collapsed, isRightCollapsed: () => true });
    renderer.ensureFittedToViewport();
    const zoom = renderer.setMapZoom(0.48, 643, 371);
    renderer.panBy(176, 51);
    const before = renderer.gridToScreenPixel(40, 40);
    const expectFocus = (width: number, height: number) => {
      const center = renderer.gridToScreenPixel(40, 40);
      const inset = collapsed ? UI.buildPanelWidth - PANEL_COLLAPSED_WIDTH : 0;
      expect(renderer.getMapZoom()).toBeCloseTo(zoom, 6);
      expect(center.x - before.x).toBeCloseTo((width - 1366 - inset) / 2, 6);
      expect(center.y - before.y).toBeCloseTo((height - 768) / 2, 6);
    };
    collapsed = true;
    renderer.requestRefit();
    renderer.ensureFittedToViewport();
    expectFocus(1366, 768);
    resize(4000, 2400); // 窗口中间帧的边界限制不能污染玩家实际焦点
    renderer.ensureFittedToViewport();
    resize(1512, 810);
    renderer.ensureFittedToViewport();
    renderer.rebuildAfterResize();
    expectFocus(1512, 810);
    collapsed = false;
    resize(1366, 768);
    renderer.requestRefit();
    renderer.ensureFittedToViewport();
    expectFocus(1366, 768);
    renderer.resetView();
    resize(1920, 1080);
    renderer.ensureFittedToViewport();
    expect(renderer.getMapZoom()).toBeCloseTo(renderer.getDefaultZoom(), 6);
  });

  it('玩家缩到最远再缩小窗口时仍显示整图', () => {
    const scene = makeZoomScene(1920, 1080);
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    renderer.setMapZoom(0.6);
    const oldMin = renderer.setMapZoom(0);
    (scene as unknown as { _setCamSize(w: number, h: number): void })._setCamSize(1366, 800);
    renderer.rebuildAfterResize();
    expect(renderer.getMinZoom()).toBeLessThan(oldMin);
    expect(renderer.getMapZoom()).toBeCloseTo(renderer.getMinZoom(), 6);
  });

  it('restores a fractional map focus and zoom on a newly created renderer', () => {
    const before = new MapRenderer(makeZoomScene(1366, 768), new WorldMapAccessor(makeMap(80, 80)));
    before.setMapZoom(0.65);
    before.panBy(83, -41);
    const saved = before.captureCameraView()!;
    const after = new MapRenderer(makeZoomScene(1512, 810), new WorldMapAccessor(makeMap(80, 80)));
    after.restoreCameraView(saved);
    const restored = after.captureCameraView()!;
    expect(restored.zoom).toBeCloseTo(saved.zoom, 6);
    expect(restored.x).toBeCloseTo(saved.x, 6);
    expect(restored.y).toBeCloseTo(saved.y, 6);
  });

  it('v2: ensureFittedToViewport re-fits + centers on size change, no-ops when size unchanged', () => {
    const camW = 1920, camH = 1080;
    const scene = makeZoomScene(1366, 800);
    const cam = (scene as unknown as { _cam: { scrollX: number; scrollY: number; zoom: number } })._cam;
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    // 模拟构造在配置尺寸、真实尺寸更大：心跳应在真实尺寸上重新 fit + 居中
    (scene as unknown as { _setCamSize(w: number, h: number): void })._setCamSize(camW, camH);
    renderer.ensureFittedToViewport();
    const z = renderer.getMapZoom();
    expect(z).toBeCloseTo(renderer.getDefaultZoom(), 5);
    const w = renderer.gridToScreen(40, 40);
    const sx = (w.x - cam.scrollX) * z;
    const sy = (w.y - cam.scrollY) * z;
    expect(sx).toBeGreaterThan(camW * 0.25); expect(sx).toBeLessThan(camW * 0.75);
    expect(sy).toBeGreaterThan(camH * 0.25); expect(sy).toBeLessThan(camH * 0.75);
    // 尺寸不变再调 → no-op（不动 scroll）
    const beforeX = cam.scrollX;
    renderer.ensureFittedToViewport();
    expect(cam.scrollX).toBe(beforeX);
  });

  it('v2: ensureFittedToViewport skips a degenerate viewport (vp<=0), preserving prior camera state', () => {
    const scene = makeZoomScene(1920, 1080);
    const cam = (scene as unknown as { _cam: { scrollX: number; scrollY: number; zoom: number } })._cam;
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    renderer.ensureFittedToViewport();          // 先在 1920 fit 一次
    const beforeX = cam.scrollX, beforeZoom = cam.zoom;
    (scene as unknown as { _setCamSize(w: number, h: number): void })._setCamSize(320, 240); // 退化帧
    renderer.ensureFittedToViewport();
    expect(cam.scrollX).toBe(beforeX);          // 不被退化帧污染
    expect(cam.zoom).toBe(beforeZoom);
  });

  it('re-centres the camera after a startup maximize (no shove to a corner)', () => {
    // 复现截图 bug：开局窗口从 1366×800 最大化到 1920×1080，recenter 只挪 origin 不挪 scroll
    // → 地图缩到右下角、左上一片黑。修复后地图中心应仍落在屏幕中央带内。
    const camW = 1920, camH = 1080;
    const scene = makeZoomScene(1366, 800);
    const cam = (scene as unknown as { _cam: { scrollX: number; scrollY: number; zoom: number } })._cam;
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
    (scene as unknown as { _setCamSize(w: number, h: number): void })._setCamSize(camW, camH);
    renderer.rebuildAfterResize();
    // 地图中心 tile 的屏幕坐标 = (世界坐标 - scroll) * zoom
    const z = renderer.getMapZoom();
    const w = renderer.gridToScreen(40, 40);
    const screenX = (w.x - cam.scrollX) * z;
    const screenY = (w.y - cam.scrollY) * z;
    // 必须落在屏幕中央带（25%~75%），而不是被推到角落
    expect(screenX).toBeGreaterThan(camW * 0.25);
    expect(screenX).toBeLessThan(camW * 0.75);
    expect(screenY).toBeGreaterThan(camH * 0.25);
    expect(screenY).toBeLessThan(camH * 0.75);
  });
});

describe('MapRenderer.pulseBuildingCompleted (Slice H)', () => {
  it('allocates a pulse graphics and draws a gold outline, and queues an alpha tween of 800ms', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.pulseBuildingCompleted({
      defId: 'bld_farm', position: { x: 2, y: 2 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    });
    const gfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics;
    expect(gfx).toHaveLength(7);
    const pulseGfx = gfx[6]!;
    // 等距：金边菱形脉冲（strokePoints 一次，tier1）
    expect(pulseGfx.strokePoints).toHaveBeenCalledTimes(1);
    // 一个 800ms alpha:0 tween
    const tweens = (scene as unknown as { _tweens: TweenConfig[] })._tweens;
    expect(tweens).toHaveLength(1);
    expect(tweens[0]!.duration).toBe(800);
    expect(tweens[0]!.alpha).toBe(0);
  });

  it('unknown defId is a no-op (no graphics, no tween)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const before = (scene as unknown as { _graphics: unknown[] })._graphics.length;
    renderer.pulseBuildingCompleted({
      defId: 'bld_does_not_exist', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    });
    const after = (scene as unknown as { _graphics: unknown[] })._graphics.length;
    expect(after).toBe(before);
    const tweens = (scene as unknown as { _tweens: TweenConfig[] })._tweens;
    expect(tweens).toHaveLength(0);
  });

  it('onComplete callback removes the pulse from active list and destroys its graphics', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.pulseBuildingCompleted({
      defId: 'bld_farm', position: { x: 1, y: 1 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    });
    const tweens = (scene as unknown as { _tweens: TweenConfig[] })._tweens;
    const pulseGfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics[6]!;
    // run the registered onComplete to simulate tween end
    tweens[0]!.onComplete!();
    expect(pulseGfx.destroy).toHaveBeenCalledTimes(1);
  });

  it('destroy() stops the tween before destroying graphics (DeepSeek 二审 critical)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.pulseBuildingCompleted({
      defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    });
    const tweens = (scene as unknown as { _tweens: Array<TweenConfig & { _tween?: { stop: ReturnType<typeof vi.fn> } }> })._tweens;
    const stopFn = tweens[0]!._tween!.stop;
    renderer.destroy();
    expect(stopFn).toHaveBeenCalledTimes(1);
  });

  it('onComplete fired after destroy is a no-op (destroyed-guard)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.pulseBuildingCompleted({
      defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    });
    const tweens = (scene as unknown as { _tweens: TweenConfig[] })._tweens;
    renderer.destroy();
    // 模拟 tween 引擎在 destroy 之后才触发 onComplete（理论竞态）
    expect(() => tweens[0]!.onComplete!()).not.toThrow();
  });

  it('destroy() while pulses still active destroys them too (no leak)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.pulseBuildingCompleted({
      defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    });
    renderer.pulseBuildingCompleted({
      defId: 'bld_house', position: { x: 1, y: 1 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    });
    const gfx = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics;
    expect(gfx).toHaveLength(8); // 5 paint + 1 viewportMask + 2 pulses
    renderer.destroy();
    // 4 paint + 1 viewportMask + 2 pulse = 7 个 destroy 各被调一次
    for (let i = 0; i < gfx.length; i++) expect(gfx[i]!.destroy).toHaveBeenCalledTimes(1);
  });

  it('pulseBuildingCompleted after destroy() is a silent no-op', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.destroy();
    expect(() => renderer.pulseBuildingCompleted({
      defId: 'bld_farm', position: { x: 0, y: 0 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
    })).not.toThrow();
    const tweens = (scene as unknown as { _tweens: TweenConfig[] })._tweens;
    expect(tweens).toHaveLength(0);
  });
});

describe('MapRenderer.floatTextAtTile (Phase4 Juice)', () => {
  it('creates a rising+fading text and queues an 1100ms tween', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const before = (scene as unknown as { _texts: FakeText[] })._texts.length;
    renderer.floatTextAtTile(2, 3, '粮仓　成', 0xe0b94a);
    const texts = (scene as unknown as { _texts: FakeText[] })._texts;
    expect(texts.length).toBe(before + 1);
    expect(texts[texts.length - 1]!.text).toBe('粮仓　成');
    const tweens = (scene as unknown as { _tweens: TweenConfig[] })._tweens;
    expect(tweens).toHaveLength(1);
    expect(tweens[0]!.duration).toBe(1100);
    expect(tweens[0]!.alpha).toBe(0);
  });

  it('empty text / non-finite coords are silent no-ops', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const before = (scene as unknown as { _texts: FakeText[] })._texts.length;
    renderer.floatTextAtTile(1, 1, '', 0xffffff);
    renderer.floatTextAtTile(Number.NaN, 1, 'x', 0xffffff);
    expect((scene as unknown as { _texts: FakeText[] })._texts.length).toBe(before);
    expect((scene as unknown as { _tweens: TweenConfig[] })._tweens).toHaveLength(0);
  });

  it('onComplete destroys the text; destroy() stops the tween and destroys leftover labels', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.floatTextAtTile(0, 0, 'a', 0xffffff);
    renderer.floatTextAtTile(1, 1, 'b', 0xffffff);
    const tweens = (scene as unknown as { _tweens: Array<TweenConfig & { _tween?: { stop: ReturnType<typeof vi.fn> } }> })._tweens;
    const texts = (scene as unknown as { _texts: FakeText[] })._texts;
    const labelA = texts[texts.length - 2]!;
    // 模拟第一条飘字 tween 结束 → 自销
    tweens[0]!.onComplete!();
    expect(labelA.destroy).toHaveBeenCalledTimes(1);
    // destroy() 停掉剩余 tween 并销毁剩余 label
    const stopFn = tweens[1]!._tween!.stop;
    renderer.destroy();
    expect(stopFn).toHaveBeenCalledTimes(1);
    expect(texts[texts.length - 1]!.destroy).toHaveBeenCalled();
  });

  it('floatTextAtTile after destroy() is a silent no-op', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    renderer.destroy();
    expect(() => renderer.floatTextAtTile(0, 0, 'x', 0xffffff)).not.toThrow();
  });

  it('caps concurrent float labels at 6, dropping the oldest (DeepSeek 复审)', () => {
    const acc = new WorldMapAccessor(makeMap(8, 8));
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, acc);
    const texts = (scene as unknown as { _texts: FakeText[] })._texts;
    const before = texts.length;
    for (let i = 0; i < 9; i++) renderer.floatTextAtTile(i % 8, 0, `t${i}`, 0xffffff);
    // 9 次创建，但活跃上限 6；最早 3 个应被 destroy
    const created = texts.slice(before);
    const destroyedCount = created.filter(t => t.destroy.mock.calls.length > 0).length;
    expect(destroyedCount).toBe(3);
    // destroy() 把剩余 6 个也清掉，无泄漏
    renderer.destroy();
    expect(created.every(t => t.destroy.mock.calls.length > 0)).toBe(true);
  });
});


describe('MapRenderer M1 spatial feedback', () => {
  const building = (defId: string, x: number, y: number, status: import('../../data/schema').BuildingStatus = 'working'): import('../../data/schema').BuildingInstance => ({ defId, position: { x, y }, status, tier: 1, constructionProgress: 100, modifiers: [] });

  it.each([
    ['bld_stone_plaza', 1, 3, COLORS.STONE_GREEN],
    ['bld_quarry', 3, 4, COLORS.CINNABAR],
  ] as const)('tints only covered working housing while placing or relocating %s', (id, width, radius, color) => {
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(24, 24)));
    const gfx = (renderer as unknown as { hoverGfx: ReturnType<typeof makeFakeGraphics> }).hoverGfx;
    const boundary = 2 + width - 1 + radius;
    const buildings = [
      building(id, 14, 12), building('bld_tile_house', boundary, 2),
      building('bld_house', boundary + 1, 4), building('bld_house', 2, 2, 'blueprint'),
      building('bld_farm', 2, 4),
    ];
    renderer.setHoverPreview({ gridX: 2, gridY: 2, w: width, h: width, valid: true,
      defId: id, buildings, ignoreIndex: 0 });
    expect(gfx.fillStyle).toHaveBeenCalledWith(color, 0.28);
    expect(gfx.fillPoints).toHaveBeenCalledTimes(2);
    gfx.clear.mockClear();
    gfx.fillPoints.mockClear();
    renderer.setHoverPreview(null);
    expect(gfx.clear).toHaveBeenCalledOnce();
    expect(gfx.fillPoints).not.toHaveBeenCalled();
    renderer.destroy();
  });

  it('uses working partners and the maximum adjacency multiplier, then clears labels on exit', () => {
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    const buildings = [building('bld_well', 5, 2), building('bld_water_mill', 2, 5), building('bld_well', 2, 2, 'blueprint')];
    renderer.setHoverPreview({ gridX: 2, gridY: 2, w: 3, h: 3, valid: true, defId: 'bld_farm', buildings });
    const texts = (scene as unknown as { _texts: FakeText[] })._texts;
    const label = texts.find(t => t.text.startsWith('+30% 粮'));
    expect(label).toBeDefined();
    expect(texts.some(t => t.text.includes('+50%'))).toBe(false);
    renderer.setHoverPreview(null);
    expect(label!.destroy).toHaveBeenCalledOnce();
    renderer.destroy();
  });

  it('blueprints use translucent art and restore opacity when committed', () => {
    const scene = makeFakeScene(1366, 800, key => key === 'bld_house');
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
    renderer.rerenderBuildings([building('bld_house', 2, 2, 'blueprint')]);
    const image = (scene as unknown as { _images: ReturnType<typeof makeFakeImage>[] })._images.find(im => im.key === 'bld_house')!;
    expect(image.alpha).toBe(0.3);
    renderer.rerenderBuildings([building('bld_house', 2, 2)]);
    expect(image.alpha).toBe(1);
    renderer.destroy();
  });

  it('uses the calibrated artwork as the ground, while retaining blueprint geometry', () => {
    const scene = makeFakeScene(1366, 800, key => key === 'bld_post_road' || key === 'bld_farm');
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    renderer.rerenderBuildings([building('bld_post_road', 2, 2), building('bld_farm', 4, 2)]);
    const images = (scene as unknown as { _images: ReturnType<typeof makeFakeImage>[] })._images;
    const road = images.find(im => im.key === 'bld_post_road')!;
    const field = images.find(im => im.key === 'bld_farm')!;
    expect(road.setOrigin).toHaveBeenLastCalledWith(0.493, 0.800);
    expect(field.setOrigin).toHaveBeenLastCalledWith(0.501, 0.819);
    expect(g.fillPoints).not.toHaveBeenCalled();
    expect(g.fillEllipse).not.toHaveBeenCalled(); // both finished surfaces are already painted
    renderer.rerenderBuildings([building('bld_post_road', 2, 2, 'blueprint')]);
    expect(g.fillPoints).toHaveBeenCalledOnce();
    expect(g.fillEllipse).not.toHaveBeenCalled(); // blueprint uses a diamond, not contact ovals
    renderer.rerenderBuildings([building('bld_post_road', 2, 2, 'constructing')]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    renderer.destroy();
  });

  it('keeps the procedural field shadow for missing art and unfinished art', () => {
    const scene = makeFakeScene(1366, 800, key => key === 'bld_hemp_field' || key === 'bld_mulberry_grove');
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    renderer.rerenderBuildings([
      building('bld_hemp_field', 2, 2), building('bld_mulberry_grove', 5, 2),
      building('bld_farm', 2, 6), building('bld_hemp_field', 5, 6, 'constructing'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(4);
    renderer.destroy();
  });

  it('does not draw an extra shadow under the finished painted market and water mill', () => {
    const scene = makeFakeScene(1366, 800, key =>
      key === 'bld_market' || key === 'bld_water_mill');
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    renderer.rerenderBuildings([building('bld_market', 2, 2), building('bld_water_mill', 6, 2)]);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([building('bld_market', 2, 2, 'constructing'), building('bld_post_road', 6, 2)]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(4);
    renderer.destroy();
  });

  it('omits the extra contact oval only for finished painted riverside courtyards', () => {
    const keys = ['bld_bamboo_garden', 'bld_willow_pavilion', 'bld_brewery'];
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    renderer.rerenderBuildings(keys.map((key, i) => building(key, 2 + i * 3, 2)));
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_bamboo_garden', 2, 2, 'constructing'), building('bld_willow_pavilion', 5, 2, 'blueprint'),
      building('bld_house', 8, 2),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(4);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), new WorldMapAccessor(makeMap(16, 16)));
    missing.rerenderBuildings([building('bld_brewery', 2, 2)]);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(2);
    missing.destroy();
    renderer.destroy();
  });

  it('uses the painted contacts for finished upgraded homes, plaza, and ward arch (with a missing-art road control)', () => {
    const keys = ['bld_tile_house', 'bld_manor', 'bld_stone_plaza', 'bld_ward_arch'];
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    renderer.rerenderBuildings(keys.map((key, i) => building(key, 2 + i * 3, 2)));
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_post_road', 2, 2), building('bld_manor', 5, 2, 'constructing'),
      building('bld_ward_arch', 8, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(4);
    renderer.destroy();
  });

  it('retains only the painted ground for finished civic courtyards with textures', () => {
    const keys = ['bld_well', 'bld_academy', 'bld_ancestor_shrine', 'bld_stele_yard'];
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const world = new WorldMapAccessor(makeMap(20, 20));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    renderer.rerenderBuildings(keys.map((key, i) => building(key, 2 + i * 4, 2)));
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_well', 2, 2, 'constructing'), building('bld_stele_yard', 6, 2, 'blueprint'),
      building('bld_house', 10, 2),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(4);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(keys.map((key, i) => building(key, 2 + i * 4, 2)));
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(8);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted workshops, not their construction or fallback', () => {
    const keys = ['bld_pottery_kiln', 'bld_loom_house', 'bld_charcoal_kiln'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_pottery_kiln', 2, 2, 'constructing'),
      building('bld_charcoal_kiln', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted civic landmarks, not their construction or fallback', () => {
    const keys = ['bld_censor', 'bld_observatory', 'bld_nine_cauldrons'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_censor', 2, 2, 'constructing'),
      building('bld_nine_cauldrons', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted palace, temple and stable, not their construction or fallback', () => {
    const keys = ['bld_palace', 'bld_grand_temple', 'bld_stable'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_palace', 2, 2, 'constructing'),
      building('bld_stable', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted woodcutter, quarry and tin mine, not their construction or fallback', () => {
    const keys = ['bld_woodcutter', 'bld_quarry', 'bld_tin_mine'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_woodcutter', 2, 2, 'constructing'),
      building('bld_tin_mine', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted village school, envoy lodge and granary, not their construction or fallback', () => {
    const keys = ['bld_village_school', 'bld_envoy_lodge', 'bld_granary'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_village_school', 2, 2, 'constructing'),
      building('bld_granary', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted beacon tower, watchtower and imperial guard courtyard, not their construction or fallback', () => {
    const keys = ['bld_beacon_tower', 'bld_watchtower', 'bld_imperial_guard'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_beacon_tower', 2, 2, 'constructing'),
      building('bld_imperial_guard', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted house, relay station and barracks, not their construction or fallback', () => {
    const keys = ['bld_house', 'bld_relay_station', 'bld_barracks'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_house', 2, 2, 'constructing'),
      building('bld_barracks', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('omits the extra ovals for finished painted iron forge, training yard and chariot workshop, not their construction or fallback', () => {
    const keys = ['bld_iron_forge', 'bld_training_ground', 'bld_chariot_works'];
    const world = new WorldMapAccessor(makeMap(20, 20));
    const scene = makeFakeScene(1366, 800, key => keys.includes(key));
    const renderer = new MapRenderer(scene, world);
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const completed = keys.map((key, i) => building(key, 2 + i * 4, 2));
    renderer.rerenderBuildings(completed);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([
      building('bld_iron_forge', 2, 2, 'constructing'),
      building('bld_chariot_works', 6, 2, 'blueprint'),
    ]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings(completed);
    const fallback = (missing as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(fallback.fillEllipse).toHaveBeenCalledTimes(6);
    missing.destroy();
    renderer.destroy();
  });

  it('uses the copper forge painted yard for working contact but keeps construction and missing-art shadows', () => {
    const world = new WorldMapAccessor(makeMap(16, 16));
    const renderer = new MapRenderer(makeFakeScene(1366, 800, key => key === 'bld_smithy'), world);
    const gfx = (r: MapRenderer) =>
      (r as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    const forge = building('bld_smithy', 2, 2);
    renderer.rerenderBuildings([forge]);
    expect(gfx(renderer).fillEllipse).not.toHaveBeenCalled();
    renderer.rerenderBuildings([building('bld_smithy', 2, 2, 'constructing')]);
    expect(gfx(renderer).fillEllipse).toHaveBeenCalledTimes(2);
    const missing = new MapRenderer(makeFakeScene(1366, 800, () => false), world);
    missing.rerenderBuildings([forge]);
    expect(gfx(missing).fillEllipse).toHaveBeenCalledTimes(2);
    missing.destroy();
    renderer.destroy();
  });

  it('positions an inset rectangular illustration at the footprint tip, not the width midpoint', () => {
    const scene = makeFakeScene(1366, 800, k => k === 'bld_training_ground' || k === 'bld_chariot_works');
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    renderer.rerenderBuildings([building('bld_training_ground', 2, 2), building('bld_chariot_works', 2, 2)]);
    const images = (scene as unknown as { _images: ReturnType<typeof makeFakeImage>[] })._images;
    const training = images.find(im => im.key === 'bld_training_ground')!;
    const chariots = images.find(im => im.key === 'bld_chariot_works')!;
    // 4×3 has a 24-pixel X offset between center and un-inset front.
    expect(training.x - chariots.x).toBeCloseTo(24 * (0.17 - 0.14));
    expect(training.y - chariots.y).toBeCloseTo(168 * (0.17 - 0.14) / 2);
    const ground = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    expect(ground.fillPoints).not.toHaveBeenCalled();
    renderer.destroy();
  });

  it('rotates only the relay art and resets the angle when the pooled image is reused', () => {
    const scene = makeFakeScene(1366, 800, k => k === 'bld_relay_station' || k === 'bld_house');
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    renderer.rerenderBuildings([building('bld_relay_station', 2, 2, 'blueprint')]);
    const images = (scene as unknown as { _images: ReturnType<typeof makeFakeImage>[] })._images;
    const sprite = images.find(im => im.key === 'bld_relay_station')!;
    expect(sprite.rotation).toBeCloseTo(-2.5 * Math.PI / 180);
    expect(sprite.alpha).toBe(0.3);
    renderer.rerenderBuildings([building('bld_house', 2, 2)]);
    expect(images.find(im => im.key === 'bld_house')).toBe(sprite);
    expect(sprite.rotation).toBe(0);
    expect(sprite.alpha).toBe(1);
    renderer.destroy();
  });

  it('draws contact shadows only for committed buildings including missing art', () => {
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
    const g = (renderer as unknown as { buildingsGfx: ReturnType<typeof makeFakeGraphics> }).buildingsGfx;
    renderer.rerenderBuildings([building('bld_house', 2, 2, 'blueprint')]);
    expect(g.fillEllipse).not.toHaveBeenCalled();
    expect(g.fillStyle).not.toHaveBeenCalledWith(0xa38b62, 0.94);
    g.fillPoints.mockClear();
    renderer.rerenderBuildings([building('bld_house', 2, 2)]);
    expect(g.fillEllipse).toHaveBeenCalledTimes(2);
    expect(g.fillStyle).toHaveBeenCalledWith(0xa38b62, 0.94);
    expect(g.fillStyle).toHaveBeenCalledWith(0x806b4a, 0.94);
    expect(g.fillStyle).toHaveBeenCalledWith(0x695839, 0.94);
    expect(g.fillPoints).toHaveBeenCalledTimes(5); // fallback, top, two faces, entry step
    expect(g.fillPoints.mock.calls[2]![0][2].y).toBeGreaterThan(g.fillPoints.mock.calls[2]![0][1].y);
    renderer.destroy();
  });

  it('shows only genuine severe shortages and clears them as supply recovers', () => {
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
    const buildings = [building('bld_loom_house', 2, 2), building('bld_loom_house', 5, 5, 'blueprint')];
    const detail = { buildingIndex: 0, logisticsFactor: 1, roadStatus: 'unrestricted' as const, inputSupplyRatio: 0.05, shortageResource: 'hemp' as const, limitingResource: 'hemp' as const, actualOutput: {}, actualConsumption: {} };
    renderer.setProductionDetails(buildings, [detail, { ...detail, buildingIndex: 1 }]);
    const labels = (scene as unknown as { _texts: FakeText[] })._texts.filter(t => t.text.startsWith('缺麻'));
    expect(labels).toHaveLength(1);
    renderer.setProductionDetails(buildings, [{ ...detail, inputSupplyRatio: 1, shortageResource: null }]);
    expect(labels[0]!.destroy).toHaveBeenCalledOnce();
    renderer.destroy();
  });

  it('draws favorable terrain only in build mode and clears it immediately', () => {
    const map = makeMap(12, 12);
    map.tiles[4 * 12 + 4] = { terrain: 'river', buildable: false };
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(map));
    renderer.setHoverPreview({ gridX: 2, gridY: 2, w: 3, h: 3, valid: true, defId: 'bld_farm' });
    const hint = (renderer as unknown as { terrainHintGfx: ReturnType<typeof makeFakeGraphics> }).terrainHintGfx;
    expect(hint.fillPoints).toHaveBeenCalled();
    hint.clear.mockClear();
    renderer.setHoverPreview(null);
    expect(hint.clear).toHaveBeenCalledOnce();
    renderer.destroy();
  });
});


describe('MapRenderer M1 complete hover contract', () => {
  it('roads join both grades, and road, preview, coverage layers share clipping and follow recenter', () => {
    const map = makeMap();
    map.roads = new Array(64).fill(0);
    map.roads[9] = 1;
    map.roads[10] = 2;
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(map));
    renderer.setRoadPreview({ cells: [{ x: 3, y: 1 }], valid: false });
    renderer.setLogisticsCoverage([{ x: 1, y: 1 }]);
    const layers = renderer as unknown as { roadGfx: ReturnType<typeof makeFakeGraphics>; roadPreviewGfx: ReturnType<typeof makeFakeGraphics>; coverageGfx: ReturnType<typeof makeFakeGraphics>; viewportMask: unknown };
    expect(layers.roadGfx.lineBetween).toHaveBeenCalledTimes(2);
    expect(layers.roadGfx.lineStyle.mock.calls).toEqual([[11, 0xb69c72, 1], [15, 0xaaa48f, 1]]);
    expect(layers.roadPreviewGfx.fillPoints).toHaveBeenCalledOnce();
    expect(layers.coverageGfx.fillPoints).toHaveBeenCalledOnce();
    (scene as unknown as { cameras: { main: { width: number } } }).cameras.main.width += 100;
    renderer.recenter();
    for (const g of [layers.roadGfx, layers.roadPreviewGfx, layers.coverageGfx]) {
      expect(g.setMask).toHaveBeenCalledWith(layers.viewportMask);
      expect(g.setPosition).toHaveBeenCalled();
    }
    const roads = layers.roadGfx;
    renderer.destroy();
    expect(roads.destroy).toHaveBeenCalledOnce();
  });
  it('gives a refused road stroke one endpoint cross and removes it on the next valid preview', () => {
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
    const cells = [{ x: 2, y: 1 }, { x: 3, y: 1 }, { x: 4, y: 1 }];
    renderer.setRoadPreview({ cells, valid: false });
    const { roadPreviewGfx: gfx } = renderer as unknown as { roadPreviewGfx: ReturnType<typeof makeFakeGraphics> };
    expect(gfx.fillPoints).toHaveBeenCalledTimes(3);
    const strokes = gfx.lineBetween.mock.calls;
    expect(strokes).toHaveLength(4);
    expect(strokes[0]).toEqual(strokes[2]);
    expect(strokes[1]).toEqual(strokes[3]);
    expect(Math.abs((strokes[0]![2] - strokes[0]![0]) * renderer.getMapZoom())).toBeCloseTo(14);
    gfx.lineBetween.mockClear();
    gfx.clear.mockClear();
    renderer.setRoadPreview({ cells, valid: true });
    expect(gfx.clear).toHaveBeenCalledOnce();
    expect(gfx.lineBetween).not.toHaveBeenCalled();
    renderer.setRoadPreview(null);
    expect(gfx.clear).toHaveBeenCalledTimes(2);
    renderer.destroy();
  });

  it('shows partial supply at 40 percent even without a severe shortage flag', () => {
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
    renderer.setProductionDetails([{ defId: 'bld_loom_house', position: { x: 1, y: 1 }, status: 'working', tier: 2, constructionProgress: 100, modifiers: [] }], [{ buildingIndex: 0, logisticsFactor: 1, roadStatus: 'unrestricted' as const, inputSupplyRatio: 0.4, shortageResource: null, limitingResource: 'hemp', actualOutput: {}, actualConsumption: {} }]);
    expect((scene as unknown as { _texts: FakeText[] })._texts.some(t => t.text === '缺麻')).toBe(true);
    renderer.destroy();
  });

  it('shows an existing farm benefit while placing its well partner', () => {
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(16, 16)));
    renderer.setHoverPreview({ gridX: 5, gridY: 2, w: 2, h: 2, valid: true, defId: 'bld_well', buildings: [{ defId: 'bld_farm', position: { x: 2, y: 2 }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [] }] });
    expect((scene as unknown as { _texts: FakeText[] })._texts.some(t => t.text.includes('+30% 粮'))).toBe(true);
    expect((renderer as unknown as { terrainHintGfx: unknown }).terrainHintGfx).toBeNull();
    const graphics = (scene as unknown as { _graphics: ReturnType<typeof makeFakeGraphics>[] })._graphics;
    expect(graphics.some(g => g.lineBetween.mock.calls.length > 0)).toBe(true);
    renderer.destroy();
  });

  it('labels the same river factor used by production', () => {
    const map = makeMap(12, 12);
    map.tiles[4 * 12 + 4] = { terrain: 'river', buildable: false };
    const scene = makeFakeScene();
    const renderer = new MapRenderer(scene, new WorldMapAccessor(map));
    renderer.setHoverPreview({ gridX: 2, gridY: 2, w: 3, h: 3, valid: true, defId: 'bld_farm' });
    expect((scene as unknown as { _texts: FakeText[] })._texts.some(t => t.text.includes('临河沃土 ×1.35'))).toBe(true);
    renderer.destroy();
  });
});


it('keeps map feedback at fourteen screen pixels as zoom changes', () => {
  const scene = makeFakeScene();
  const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap(80, 80)));
  renderer.setHoverPreview({ gridX: 30, gridY: 30, w: 3, h: 3, valid: true, defId: 'bld_farm' });
  const label = (scene as unknown as { _texts: FakeText[] })._texts.find(t => t.text.includes('地势产出'))!;
  expect(label.setScale).toHaveBeenLastCalledWith(1 / renderer.getMapZoom());
  renderer.setMapZoom(renderer.getMaxZoom());
  expect(label.setScale).toHaveBeenLastCalledWith(1 / renderer.getMapZoom());
  renderer.destroy();
});


it('releases generated ground and detail textures on each settlement renderer replacement', () => {
  const registered = new Set<string>();
  const scene = makeFakeScene(1366, 800, key => registered.has(key));
  const fake = scene as unknown as {
    textures: { createCanvas?: unknown; remove?: (key: string) => void };
    _graphics: ReturnType<typeof makeFakeGraphics>[];
    _images: ReturnType<typeof makeFakeImage>[];
  };
  fake.textures.createCanvas = vi.fn();
  fake.textures.remove = key => { registered.delete(key); };
  const bake = vi.spyOn(groundTexture, 'bakeGroundTexture');
  try {
    for (const town of ['capital', 'mining_town', 'jiangnan_town']) {
      const key = 'ground_' + town;
      const ground = makeFakeImage();
      registered.add(key);
      bake.mockReturnValue({ key, image: ground as unknown as Phaser.GameObjects.Image });
      const map = makeMap();
      map.tiles[28] = { terrain: 'river', buildable: false };
      const renderer = new MapRenderer(scene, new WorldMapAccessor(map));
      for (const graphics of fake._graphics) {
        Object.assign(graphics, { generateTexture: (name: string) => { registered.add(name); } });
      }
      renderer.recenter();
      expect([...registered].some(name => name.startsWith('__terrain_detail_'))).toBe(true);
      renderer.destroy();
      expect(registered.size).toBe(0);
      expect(ground.destroy).toHaveBeenCalledOnce();
      for (const image of fake._images.filter(image => image.key.startsWith('__terrain_detail_'))) {
        expect(image.destroy).toHaveBeenCalledOnce();
      }
    }
  } finally {
    bake.mockRestore();
  }
});

describe('MapRenderer scatter refresh', () => {
  it.each([['rock_boulder', 144], ['tree_mulberry', 101], ['tree_locust', 56],
    ['tree_pine', 41], ['tree_willow', 43], ['bush_shrub', 87]] as const)(
    'aligns the %s art base without moving its logical cell or changing depth', (asset, padding) => {
    const scene = makeFakeScene(1366, 800, key => key === 'scatter_' + asset || key === 'scatter_unpadded_control');
    const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
    const testScene = scene as unknown as { textures: never; _images: ReturnType<typeof makeFakeImage>[] };
    const { x, y } = renderer['isoCenter'](2, 2);
    const emit = (id: string) => renderer['emitScatter'](
      { pool: [id], prob: 1, minScale: 1.5, maxScale: 1.5 },
      { next: () => 0.5 } as never, x, y, testScene.textures,
    );
    emit(asset);
    emit('unpadded_control');
    const [subject, control] = testScene._images.slice(-2);
    expect(subject!.x).toBe(control!.x);
    expect(subject!.y - control!.y).toBeCloseTo(1.5 * 48 * padding / 1024);
    expect(subject!.setScale.mock.calls).toEqual(control!.setScale.mock.calls);
    expect(subject!.setDepth.mock.calls).toEqual(control!.setDepth.mock.calls);
    expect(renderer['scatterCell'].get(subject! as never)).toEqual({ x: 2, y: 2 });
  });

  it.each([['reed_clump', 114], ['grass_tuft', 179]] as const)(
    'anchors the visible base of shoreline %s without changing depth or creating a land cell',
    (id, pad) => {
      const scene = makeFakeScene(1366, 800, key => key === 'scatter_' + id);
      const renderer = new MapRenderer(scene, new WorldMapAccessor(makeMap()));
      const testScene = scene as unknown as { textures: never; _images: ReturnType<typeof makeFakeImage>[] };
      const { x, y } = renderer['isoCenter'](2, 2);
      const rng = { next: () => 0.5 } as never;
      renderer['emitScatter']({ ...RIVER_EDGE }, rng, x, y, testScene.textures, 0.18);
      renderer['emitScatter'](RIVER_EDGE, rng, x, y, testScene.textures, 0.18);
      const [control, bank] = testScene._images.slice(-2);
      expect(bank!.x).toBe(control!.x);
      expect(bank!.y - control!.y).toBeCloseTo(48 * ((RIVER_EDGE.minScale + RIVER_EDGE.maxScale) / 2) * pad / 1024);
      expect(bank!.setScale.mock.calls).toEqual(control!.setScale.mock.calls);
      expect(bank!.setDepth.mock.calls).toEqual(control!.setDepth.mock.calls);
      expect(renderer['scatterCell'].has(bank! as never)).toBe(false);
    },
  );

  it('retains existing scatter on unchanged construction/season, and resyncs changed footprint and assets', () => {
    let artReady = true;
    const map = makeMap();
    for (const tile of map.tiles) tile.terrain = 'forest';
    const scene = makeFakeScene(1366, 800, key => artReady && key.startsWith('scatter_tree_'));
    const renderer = new MapRenderer(scene, new WorldMapAccessor(map));
    const sprites = (scene as unknown as { _images: ReturnType<typeof makeFakeImage>[] })._images;
    const building = (x: number, status: 'constructing' | 'working'): BuildingInstance => ({
      defId: 'bld_farm', position: { x, y: 2 }, status, tier: 1, constructionProgress: 50, modifiers: [],
    });
    const count = sprites.length;
    expect(count).toBeGreaterThan(0);
    renderer.rerenderBuildings([]);
    expect(sprites).toHaveLength(count);
    renderer.rerenderBuildings([building(2, 'constructing')]);
    const placedCount = sprites.length;
    expect(placedCount).toBeGreaterThan(count);
    renderer.setSeasonTint(2, false);
    renderer.rerenderBuildings([building(2, 'working')]);
    expect(sprites).toHaveLength(placedCount);
    expect(sprites[placedCount - 1]!.destroy).not.toHaveBeenCalled();
    expect(sprites[placedCount - 1]!.setTint).toHaveBeenCalledWith(0xf0c070);
    renderer.rerenderBuildings([building(4, 'working')]);
    const movedCount = sprites.length;
    expect(movedCount).toBeGreaterThan(placedCount);
    expect(sprites[placedCount - 1]!.destroy).toHaveBeenCalledOnce();
    expect(sprites[movedCount - 1]!.setTint).toHaveBeenCalledWith(0xf0c070);
    renderer.clearSeasonTint();
    renderer.rerenderBuildings([]);
    const clearedCount = sprites.length;
    expect(clearedCount).toBeGreaterThan(movedCount);
    expect(sprites[clearedCount - 1]!.setTint).not.toHaveBeenCalled();
    artReady = false;
    renderer.rerenderBuildings([]);
    expect(sprites[clearedCount - 1]!.destroy).toHaveBeenCalledOnce();
    artReady = true;
    renderer.rerenderBuildings([]);
    expect(sprites).toHaveLength(clearedCount + count);
  });
});
