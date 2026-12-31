import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import { POLICIES, EVENTS, DECREES } from '../../data';
import { BALANCE } from '../../data/balanceConfig';
import { computeScoreCard } from '../../state/scoreCard';
import { ScoreCardPanel, loadBestScore, saveBestScore } from '../ScoreCardPanel';
import { makeFakeContainer, makeFakeGraphics, makeFakeText, makeFakeZone } from './fakeScene';

type FakeZone = ReturnType<typeof makeFakeZone>;

/**
 * P2 终局记分牌面板纯逻辑测试。Phaser 全 mock；localStorage mock 验证历史最高分。
 */






function makeFakeScene() {
  return {
    scale: { width: 1366, height: 800 },
    add: {
      container: vi.fn(makeFakeContainer),
      graphics: vi.fn(makeFakeGraphics),
      text: vi.fn((_x: number, _y: number, contents: string, style: { fontSize: string }) => {
        const text = makeFakeText();
        const font = Number.parseFloat(style.fontSize);
        let wrap = Infinity;
        const measure = () => {
          const units = [...text.text].reduce((n, ch) => n + (ch.codePointAt(0)! < 128 ? 0.6 : 1), 0);
          const width = units * font;
          text.width = Math.min(width, wrap);
          text.height = Math.ceil(font * 1.2) * Math.max(1, Math.ceil(width / wrap));
        };
        text.setText.mockImplementation((value: string) => { text.text = value; measure(); return text; });
        text.setWordWrapWidth.mockImplementation((value: number) => { wrap = value; measure(); return text; });
        text.setText(contents);
        return text;
      }),
      zone: vi.fn(makeFakeZone),
    },
    registry: { get: vi.fn(() => undefined), set: vi.fn() },
  };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { rngSeed: 20260814, resources: { ...BALANCE.startingResources } }, { policies: POLICIES, events: EVENTS, decrees: DECREES });
}

describe('ScoreCardPanel — 终局记分牌', () => {
  it.each([true, false])('完整绘制功业明细和历史区，不重叠（含天下共主：%s）', tianxia => {
    const scene = makeFakeScene();
    const store = makeStore();
    const score = computeScoreCard({
      grade: 5, gradeReached: 5, population: 321, buildingCount: 9,
      allyCount: 1, friendlyCount: 2, subjugatedCount: 1, crisisCount: 1,
      relicsDone: 1, relicsTotal: 2, megaProjectsDone: 1, megaProjectsTotal: 1,
      endgameWavesSurvived: 1, ending: 'gong', tianxia, days: 120,
    });
    vi.spyOn(store, 'getScoreCard').mockReturnValue(score);
    const panel = new ScoreCardPanel(scene as never, store);
    panel.open();
    const texts = scene.add.text.mock.results.map(result => result.value!);
    const title = texts[0]!;
    const total = texts[2]!;
    const best = texts.find(text => text.text.includes('当前最高'))!;
    const [_, body, close] = scene.add.zone.mock.results.map(result => result.value!);
    expect(score.items).toHaveLength(tianxia ? 13 : 12);
    const last = score.items.at(-1)!;
    expect(last).toMatchObject({ label: '存续', points: 12 });
    const rows = score.items.map(item => {
      const index = texts.findIndex(text => text.text === item.label);
      expect(index).toBeGreaterThan(0);
      const row = texts.slice(index, index + 3);
      expect(row.map(text => text.text)).toEqual([item.label, item.valueText, '+' + item.points]);
      return row;
    });
    expect(total.text).toBe('总分　' + rows.reduce((sum, row) => sum + Number(row[2]!.text), 0));
    for (const viewport of [{ width: 1280, height: 720 }, { width: 460, height: 500 }]) {
      scene.scale = viewport;
      panel.layout();
      const pos = (text: (typeof texts)[number]) => text.setPosition.mock.lastCall as [number, number];
      const [titleX, titleY] = pos(title);
      expect(titleX + title.width).toBeLessThan(close!.x);
      expect(titleY).toBeGreaterThanOrEqual(body!.y);
      expect(close!.y + close!.height).toBeLessThan(pos(total)[1]);
      let bottom = pos(total)[1] + total.height;
      for (const [label, value, points] of rows) {
        expect(pos(label!)[1]).toBeGreaterThanOrEqual(bottom);
        expect(pos(label!)[0] + label!.width).toBeLessThanOrEqual(pos(value!)[0]);
        expect(points!.setOrigin).toHaveBeenCalledWith(1, 0);
        expect(pos(value!)[0] + value!.width).toBeLessThanOrEqual(pos(points!)[0] - points!.width);
        expect(pos(points!)[0]).toBeLessThan(body!.x + body!.width);
        bottom = pos(label!)[1] + Math.max(label!.height, value!.height, points!.height);
      }
      expect(pos(best)[1]).toBeGreaterThan(bottom);
      expect(pos(best)[1] + best.height).toBeLessThanOrEqual(body!.y + body!.height);
    }
    panel.destroy();
  });

  it('最佳记录允许零分，之后只被严格更高的分数替换', () => {
    const store = makeStore();
    const score = vi.spyOn(store, 'getScoreCard');
    const card = { total: 0, items: [], verdict: '' };
    score.mockReturnValue(card);
    const records = new Map<string, string>();
    const write = vi.fn((key: string, value: string) => records.set(key, value));
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => records.get(key) ?? null, setItem: write } });
    const panel = new ScoreCardPanel(makeFakeScene() as never, store);
    try {
      panel.open();
      expect(loadBestScore()).toEqual({ total: 0, day: 0 });
      panel.close();
      score.mockReturnValue({ ...card, total: 50 });
      panel.open();
      panel.close();
      score.mockReturnValue(card);
      panel.open();
      expect(loadBestScore()).toEqual({ total: 50, day: 0 });
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      panel.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('打开后显示总分与草创评语（空国起点）', () => {
    const scene = makeFakeScene();
    const store = makeStore();
    const panel = new ScoreCardPanel(scene as never, store);
    panel.open();
    const texts = (scene.add.text as unknown as ReturnType<typeof vi.fn>).mock.results.map(r => r.value);
    const total = texts.find((t: { text: string }) => t.text.startsWith('总分'));
    expect(total).toBeDefined();
    const verdict = texts.find((t: { text: string }) => t.text.includes('草创'));
    expect(verdict).toBeDefined();
    // 历史最高：无 localStorage（node 环境）→ 显示「此为当前最高」
    const best = texts.find((t: { text: string }) => t.text.includes('当前最高'));
    expect(best).toBeDefined();
    panel.destroy();
  });

  it('keeps inner clicks on the score card and fits the click shield after resizing', () => {
    const scene = makeFakeScene();
    scene.scale = { width: 1280, height: 720 };
    const panel = new ScoreCardPanel(scene as never, makeStore());
    const [outside, body, close] = scene.add.zone.mock.results.map(r => r.value as FakeZone);
    expect(body?.setPosition).toHaveBeenLastCalledWith(350, 60);
    expect(body?.setSize).toHaveBeenLastCalledWith(580, 600);

    panel.open();
    const event = { stopPropagation: vi.fn() };
    body?.handlers.pointerdown?.({}, 10, 10, event);
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(true);

    scene.scale = { width: 1440, height: 900 };
    panel.layout();
    expect(body?.setPosition).toHaveBeenLastCalledWith(430, 150);
    expect(outside?.setSize).toHaveBeenLastCalledWith(1440, 900);
    close?.handlers.pointerdown?.({}, 4, 4, event);
    expect(panel.isVisible()).toBe(false);
    panel.open();
    outside?.handlers.pointerdown?.({});
    expect(panel.isVisible()).toBe(false);
    panel.destroy();
  });

  it('store.getScoreCard 返回有效多维条目', () => {
    const store = makeStore();
    const card = store.getScoreCard();
    expect(card.items.length).toBeGreaterThanOrEqual(4);
    expect(card.total).toBeGreaterThanOrEqual(0);
    expect(card.verdict.length).toBeGreaterThan(0);
  });

  it('loadBestScore/saveBestScore：无 localStorage 安全降级', () => {
    expect(loadBestScore()).toBeNull();
    expect(() => saveBestScore({ total: 100, day: 3 })).not.toThrow();
  });
});
