// StoryBar 订阅与解绑、沙盒模式隐藏、章节目标及朝议间隔。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { STATE_EVENTS } from '../../state/gameStore';
import { UNIFY_RENOWN_THRESHOLD } from '../../state/storyDriver';
import { StoryBar } from '../StoryBar';

type AnyRec = Record<string, any>;

function makeStub(): any {
  const proxy: any = new Proxy(function () {}, {
    get: (_t, p) => {
      if (p === Symbol.iterator) return function* () {};
      if (p === Symbol.toPrimitive) return () => 0;
      if (p === 'length') return 0;
      return proxy;
    },
    apply: () => proxy,
  });
  return proxy;
}

const CHAPTERS = [
  { title: '序章 · 统一天下', advanceAfterDays: 3 },
  { title: '第一章 · 起势', advanceGoal: { kind: 'story_events', eventIds: ['ev1', 'ev2'] } },
  { title: '终章' },
];

vi.mock('../../data/storyChapters', () => ({
  chapterAt: (n: number) => CHAPTERS[n] ?? CHAPTERS[0],
}));

function makeBar(mode: 'story' | 'sandbox', flags: AnyRec) {
  const ons: Array<[string, () => void]> = [];
  const offs: string[] = [];
  const store: AnyRec = {
    getMode: () => mode,
    getStoryFlags: () => ({ chapter: 0, powerAxis: 0, resourceAxis: 0, ending: null, storyEventsTriggered: [], chapterStartDay: 0, ...flags }),
    getCurrentDay: () => 10,
    getLastEventDay: () => 7,
    getPendingEventId: () => null,
    on: vi.fn((ev: string, fn: () => void) => ons.push([ev, fn])),
    off: vi.fn((ev: string) => offs.push(ev)),
  };
  const setTexts: string[] = [];
  const scene: AnyRec = { scale: { width: 1366 } };
  scene.add = new Proxy({}, {
    get: (_t, p) => (..._a: unknown[]) => {
      const el: AnyRec = {
        add: vi.fn(), destroy: vi.fn(), clear: vi.fn(), fillStyle: vi.fn(), fillRect: vi.fn(), lineStyle: vi.fn(),
        strokeRect: vi.fn(), lineBetween: vi.fn(), fillPoints: vi.fn(),
        setPosition: vi.fn(), setDepth: () => el, setOrigin: () => el, setScrollFactor: () => el,
        setText: (t: string) => { setTexts.push(t); },
        setVisible: (v: boolean) => { (el as AnyRec).__visible = v; return el; },
      };
      (el as AnyRec).__visible = true;
      Object.defineProperty(el, 'setText', {
        value: (t: string) => { setTexts.push(t); },
      });
      // container.setVisible 记录可见性
      if (!('__visible' in el)) (el as AnyRec).__visible = true;
      return el;
    },
  });
  const bar = new StoryBar(scene as never, store as never);
  // 取 container 的可见性（setVisible 捕获）
  const containerVisible = (bar as AnyRec).container?.__visible;
  return { bar, ons, offs, store, setTexts, containerVisible };
}

describe('StoryBar characterization（c920-06）', () => {
  it('构造订阅章节、日期、载入和事件处理通知', () => {
    const { ons } = makeBar('story', {});
    const evs = ons.map(([e]) => e);
    for (const ev of [STATE_EVENTS.STORY_CHAPTER_CHANGED, STATE_EVENTS.STORY_NARRATION, STATE_EVENTS.STORY_UNIFIED,
      STATE_EVENTS.DAY_TICK, STATE_EVENTS.STATE_REPLACED, STATE_EVENTS.EVENT_TRIGGERED,
      STATE_EVENTS.EVENT_RESOLVED, STATE_EVENTS.STORY_ENDING]) {
      expect(evs).toContain(ev);
    }
    expect(ons.length).toBe(8);
  });

  it('沙盒模式：getMode 非 story → container 隐藏', () => {
    const { containerVisible } = makeBar('sandbox', {});
    expect(containerVisible).toBe(false);
  });

  it('故事模式：refresh 出章节名与序章文案（带真实信誉/邻邦时展示统一进度）', () => {
    const { setTexts } = makeBar('story', { chapter: 0 });
    expect(setTexts.some(t => t.includes('序章 · 统一天下'))).toBe(true);
    expect(setTexts.some(t => t.includes('权 中立'))).toBe(true);
    expect(setTexts.some(t => t.includes('资 均衡'))).toBe(true);

    const { store, ons, setTexts: texts2 } = makeBar('story', { chapter: 0 });
    store.getPlayerRenown = () => 65;
    store.getNpcCountries = () => [
      { stance: 70 }, { stance: 60 }, { stance: 10 }, { stance: -10 }, { stance: 0 },
    ];
    ons.find(([name]) => name === STATE_EVENTS.DAY_TICK)![1]();
    expect(texts2.at(-1)).toContain(`信誉 65/${UNIFY_RENOWN_THRESHOLD}`);
    expect(texts2.at(-1)).toContain('归附 2/3 邦');
  });

  it('朝议在暂停时提交也会即时刷新，下一件按真实结算起点倒计时', () => {
    const flags = { chapter: 1, storyEventsTriggered: [] as string[], ending: null as string | null };
    const { store, ons, setTexts } = makeBar('story', flags);
    const fire = (event: string) => ons.find(([name]) => event === name)![1]();
    expect(setTexts.at(-1)).toContain('最早在 5 日后');
    store.getPendingEventId = () => 'ev1';
    fire(STATE_EVENTS.EVENT_TRIGGERED);
    expect(setTexts.at(-1)).toContain('待处理');
    store.getPendingEventId = () => null;
    flags.storyEventsTriggered.push('ev1');
    fire(STATE_EVENTS.EVENT_RESOLVED);
    expect(setTexts.at(-1)).toBe('本章 1/2 事 · 下一件朝议最早在 15 日后');
    store.getLastEventDay = () => 10;
    store.getCurrentDay = () => 11;
    fire(STATE_EVENTS.DAY_TICK);
    expect(setTexts.at(-1)).toContain('最早在 14 日后');
    flags.storyEventsTriggered.push('ev2');
    fire(STATE_EVENTS.EVENT_RESOLVED);
    expect(setTexts.at(-1)).toContain('推进一日进入下章');
    flags.ending = 'done';
    fire(STATE_EVENTS.STORY_ENDING);
    expect(setTexts.at(-1)).toBe('终局已定');
  });

  it('读档后不承诺超出日历上限的朝议', () => {
    const { store, ons, setTexts } = makeBar('story', { chapter: 1 });
    const reload = ons.find(([name]) => name === STATE_EVENTS.STATE_REPLACED)![1];
    store.getCurrentDay = () => 3599;
    store.getLastEventDay = () => 3598;
    reload();
    expect(setTexts.at(-1)).toContain('日历剩余时间不足');
    store.getCurrentDay = () => 3600;
    reload();
    expect(setTexts.at(-1)).toContain('日历已达上限');
  });

  it('destroy 只反注册一次，且覆盖全部订阅', () => {
    const { bar, ons, offs } = makeBar('story', { chapter: 0 });
    bar.destroy();
    expect([...offs].sort()).toEqual(ons.map(([name]) => name).sort());
    bar.destroy();
    expect(offs.length).toBe(ons.length);
  });
});
