// c918-18（T48 前置 P2 系列）：MilitaryPanel 远征配粮展示钉桩。
// store 以 mock 对象注入（面板消费面：getDeployableSoldiers/getAvailableUnitTypesForUi/
// getGenerals/computeCurrentMilitaryPower/launchExpedition/getResources 等），scene 全 fake。
//
// c927-75（夹具批一）：🔴 本件此前 **4 例全是 store／纯函数的数据层测试，一个面板实例都没建过**
// （c924-18 §E2 否证：`grep -cE 'new [A-Z][A-Za-z]*Panel'` 旧值 0 ⇒ "面板 handlers 真路径"无宿主可挂）。
// 本班立**首次实例化**的夹具（共享 fakeScene 版 scene，见 makePanelScene），并补 2 例冒烟：
// 一条检构造面与 handlers 登记面，一条走 zone handler 本体验证开／关／还时停。原 4 例一字未动。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../../state/gameStore';
import type { IEventEmitter } from '../../state/gameStore';
import type { WorldMap } from '../../data/mapSchema';
import { EXPEDITION_DAYS, UNIT_DEFS } from '../../data/military';
import { computeGrainCost } from '../../state/militarySystem';
import { MilitaryPanel } from '../MilitaryPanel';
import { COLORS_HEX } from '../palette';
import { makeFakeGraphics, makeFakeScene, makeFakeText } from './fakeScene';

// ---- 夹具层（c927-75）-----------------------------------------------------

/**
 * fakeScene 版 scene：MilitaryPanel 比共享件覆盖的面多两项——`add.image`（将领立绘）与
 * `textures.exists/get`（立绘尺寸）。**本班不动共享件**（动它＝31 枚消费件同笔），故在文件内补面。
 * 立绘默认走 `exists → false` 的兜底分支（本仓无纹理注册表夹具，属在册事实，不假造）。
 */
function makePanelScene() {
  const scene = makeFakeScene({ tweens: true });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const add = scene.add as unknown as Record<string, any>;
  add.graphics = vi.fn(() => {
    const g = makeFakeGraphics() as Record<string, unknown>;
    g.setAlpha = g.setAlpha ?? vi.fn().mockReturnThis();
    return g;
  });
  add.text = vi.fn((x: number, y: number, init?: string) => {
    const t = makeFakeText() as unknown as Record<string, unknown>;
    if (typeof init === 'string') t.text = init; // Phaser Text 语义：第三参＝初始文本
    t.setScale = t.setScale ?? vi.fn().mockReturnThis();
    t.setLineSpacing = t.setLineSpacing ?? vi.fn().mockReturnThis();
    void x; void y;
    return t;
  });
  add.image = vi.fn(() => {
    const t = makeFakeText() as unknown as Record<string, unknown>;
    t.setDisplaySize = vi.fn().mockReturnThis();
    t.setTexture = vi.fn().mockReturnThis();
    t.setScale = vi.fn().mockReturnThis();
    return t;
  });
  (scene as unknown as Record<string, unknown>).textures = {
    exists: vi.fn(() => false),
    get: vi.fn(() => ({ getSourceImage: () => ({ width: 32, height: 32 }), source: { width: 32, height: 32 } })),
  };
  return scene;
}

function makeRig() {
  const scene = makePanelScene();
  const store = makeStore();
  const panel = new MilitaryPanel(scene as never, store);
  const internals = panel as unknown as Record<string, any>;
  return { scene, store, panel, internals };
}

function allPlainMap(): WorldMap {
  const tiles = [];
  for (let i = 0; i < 16 * 16; i++) tiles.push({ terrain: 'plain' as const, buildable: true });
  return { width: 16, height: 16, tiles, resourceNodes: [], seed: 0 };
}

function makeStore(): GameStore {
  const ee = new EventEmitter() as unknown as IEventEmitter;
  return new GameStore(ee, { worldMap: allPlainMap() }, { policies: [], decrees: [] });
}

describe('MilitaryPanel 配粮与军力展示（数据层口径）', () => {
  let store: GameStore;

  beforeEach(() => {
    store = makeStore();
  });

  it('EXPEDITION_DAYS 四目标齐备且 max ≥ min（intercept 允许 0 日即返）', () => {
    const targets = Object.entries(EXPEDITION_DAYS);
    expect(targets.length).toBeGreaterThanOrEqual(4);
    for (const [name, span] of targets) {
      expect(span.max).toBeGreaterThanOrEqual(span.min);
      void name;
    }
  });

  it('computeGrainCost：出兵越多耗粮越多（线性正比）', () => {
    const units10 = { militia: 10 };
    const units50 = { militia: 50 };
    const c10 = computeGrainCost(units10, EXPEDITION_DAYS.raid.max);
    const c50 = computeGrainCost(units50, EXPEDITION_DAYS.raid.max);
    expect(c50).toBeGreaterThan(c10);
    expect(c10).toBeGreaterThan(0);
  });

  it('初始编制：无可遣之兵（未建兵营未转兵）→ 面板给出「先转农为兵」引导而非报错', () => {
    expect(store.getDeployableSoldiers()).toBe(0);
  });

  it('初始军力：computeCurrentMilitaryPower 确定性（两次调用同值、非负）', () => {
    const p1 = store.computeCurrentMilitaryPower();
    const p2 = store.computeCurrentMilitaryPower();
    expect(p1).toBe(p2);
    expect(p1).toBeGreaterThanOrEqual(0);
    void UNIT_DEFS;
  });
});

// ---- c927-75 夹具批一：首次实例化之后的构造面与真路径开关 ----
// 上面 4 例是 c918-18 的**数据层**账（describe 标题自述"数据层口径"），本班一字未动。
// 面板实例在这件里此前不存在 ⇒ 以下两例是本仓 MilitaryPanel 的**第一批**面板级断言。
describe('MilitaryPanel 夹具批一（c927-75）：真构造与真路径开关', () => {
  it('冒烟：首次实例化不抛、初始隐藏，overlay 与 close 两枚 zone 的 pointerup 真登记，六路 store 监听真接上', () => {
    const { store, panel, internals } = makeRig();
    // 构造面：初始隐藏（container 的 visible 由共享 makeFakeContainer 记值，isVisible() 直读该字段）
    expect(panel.isVisible()).toBe(false);
    expect(internals.container.visible).toBe(false);
    expect(internals.title.text).toBe('军务');
    // 交互面：两枚 zone 上的 pointerup 是**生产代码**写进 fakeScene handlers 表的闭包
    expect(typeof internals.overlayZone.handlers.pointerup).toBe('function');
    expect(typeof internals.closeZone.handlers.pointerup).toBe('function');
    // 订阅面：六路事件各一条（destroy 时逐路 off）
    for (const evt of [STATE_EVENTS.MILITARY_CHANGED, STATE_EVENTS.GENERALS_CHANGED,
      STATE_EVENTS.EXPEDITION_RESOLVED, STATE_EVENTS.DEFENSE_ALERT,
      STATE_EVENTS.RESOURCES_CHANGED, STATE_EVENTS.DAY_TICK]) {
      expect(store.listenerCount(evt)).toBe(1);
    }

    // open()：layout ＋ refresh **真跑**（fake scene 撑得住才到这一步），并起时停
    panel.open();
    expect(panel.isVisible()).toBe(true);
    expect(internals.container.visible).toBe(true);
    expect(store.isPaused()).toBe(true);
    expect(String(internals.body.text).length).toBeGreaterThan(0); // refresh 写进正文＝展示链真跑通
    expect(internals.closeZone.setSize).toHaveBeenLastCalledWith(32, 32); // layout 的 ✕ 命中区常量
  });

  it('keeps the target and moves its controls when an open panel is resized', () => {
    const { scene, store, panel, internals } = makeRig();
    const makeZone = scene.add.zone;
    scene.add.zone = (x: number, y: number, w: number, h: number) =>
      makeZone().setPosition(x, y).setSize(w, h);
    store.startNewGameNpcs(7);
    panel.open();
    const find = (text: string) => internals.dynBtns.find((entry: { txt: { text: string } }) => entry.txt.text === text);
    find('▶').zone.handlers.pointerup();
    const old = find('◀');
    const target = internals.targetIdx;
    const day = store.getCurrentDay();
    const res = store.getResources();

    scene.scale.width += 160;
    scene.scale.height += 180;
    panel.layout();
    const next = find('◀');
    expect([next.zone.x - old.zone.x, next.zone.y - old.zone.y]).toEqual([80, 90]);
    expect(old.zone.destroy).toHaveBeenCalledOnce();
    expect(internals.targetIdx).toBe(target);
    expect(store.hasPauseHolder('military')).toBe(true);
    expect(store.getCurrentDay()).toBe(day);
    expect(store.getResources()).toEqual(res);
  });

  it('真路径：点 ✕ zone 的 pointerup → 面板关闭并释放时停；关闭态重放不复活也不多还；遮罩 zone 同效', () => {
    const { store, panel, internals } = makeRig();

    // 反向对照放最前：未开就点 ✕ ⇒ close() 早退，既不开面板也不动时停（判据非恒绿）
    internals.closeZone.handlers.pointerup();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);

    panel.open();
    expect(store.isPaused()).toBe(true);

    internals.closeZone.handlers.pointerup(); // ← 真 handler，不经 panel.close() 后门
    expect(panel.isVisible()).toBe(false);
    expect(internals.container.visible).toBe(false);
    expect(store.isPaused()).toBe(false);

    // 重放：还时停不能被还得第二次（holder 已释放 ⇒ isPaused 保持 false），也不能将面板弄开
    internals.closeZone.handlers.pointerup();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);

    // 遮罩那条腿（MilitaryPanel.ts:61）：同一段 close 语义，另一次真登记
    panel.open();
    expect(panel.isVisible()).toBe(true);
    internals.overlayZone.handlers.pointerup();
    expect(panel.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
  });
});

// ---- c930-16 立绘面收口（本地可控 textures，共享件零改动）----
describe('c930-16 立绘面收口（本地可控 textures）', () => {
  it('centers portraits without stretching and uses readable text on the dark gallery', () => {
    const { scene, store, panel, internals } = makeRig();
    (scene as unknown as Record<string, unknown>).textures = {
      exists: vi.fn((k: string) => k.startsWith('portrait_')),
      get: vi.fn(() => ({ getSourceImage: () => ({ width: 720, height: 1280 }) })),
    };
    // 主班修复（TS2322）：原类型 Record<string, ReturnType<typeof vi.fn>> 与 vi.fn(() => im)
    // 推得的 Mock<[], Record<string, unknown>> 不兼容。本处只用 add.image 换一个替身，
    // 放宽成可调用签名即可，断言面（下方 extras 检查）不受影响。
    const addAny = (scene as unknown as { add: Record<string, (...args: unknown[]) => unknown> }).add;
    const makeImage = vi.fn(() => {
      const im: Record<string, ReturnType<typeof vi.fn>> = {};
      for (const meth of ['setOrigin', 'setScale', 'setVisible', 'setDepth', 'setPosition', 'destroy']) {
        im[meth] = vi.fn().mockReturnThis();
      }
      im.setScale = vi.fn().mockReturnThis();
      return im;
    });
    addAny.image = makeImage;
    store.addResource('gold', 40);
    expect(store.recruitGeneral('gen_pei_shao')).toBe(true);
    panel.open();
    const instance = makeImage.mock.results[0]?.value;
    expect(instance?.setOrigin).toHaveBeenCalledWith(0.5, 0.5);
    expect(instance?.setScale).toHaveBeenCalledWith(75 / 1280);
    expect(internals.extras).toContain(instance);

    const addText = (scene.add as unknown as { text: ReturnType<typeof vi.fn> }).text;
    const label = addText.mock.calls.find(([, , text]) => text === '裴绍');
    const stats = addText.mock.calls.find(([, , text]) => typeof text === 'string' && text.startsWith('指15'));
    expect(label?.[3]).toMatchObject({ color: COLORS_HEX.PAPER });
    expect(stats?.[3]).toMatchObject({ color: COLORS_HEX.PAPER_DIM });
  });

  it('按 ESC 关闭军务面板并释放时停，destroy 对称解绑；无兵时提示点顶栏「民」募兵', () => {
    const { scene, store, panel } = makeRig();
    const kbHandlers: Record<string, () => void> = {};
    const kbOff = vi.fn((ev: string) => { delete kbHandlers[ev]; });
    (scene as unknown as Record<string, unknown>).input = {
      keyboard: {
        on: vi.fn((ev: string, fn: () => void) => { kbHandlers[ev] = fn; }),
        off: kbOff,
      },
    };
    panel.destroy();
    const p2 = new MilitaryPanel(scene as never, store);
    p2.open();
    expect(p2.isVisible()).toBe(true);
    expect(store.isPaused()).toBe(true);
    const bodyText = (p2 as unknown as { body: { text: string } }).body.text;
    expect(bodyText).toContain('点顶栏「民」可募兵');
    kbHandlers['keydown-ESC']?.();
    expect(p2.isVisible()).toBe(false);
    expect(store.isPaused()).toBe(false);
    p2.destroy();
    expect(kbOff).toHaveBeenCalledWith('keydown-ESC', expect.any(Function));
  });

  it('出征目标区渲染预估战力与胜算（无兵提示募兵，有兵显示预估出征战力、胜算词及军粮约需）', () => {
    const { scene, store, panel } = makeRig();
    store.startNewGameNpcs(7);
    const addText = (scene.add as unknown as { text: ReturnType<typeof vi.fn> }).text;

    panel.open();
    const textsEmpty = addText.mock.calls.map(c => String(c[2] ?? ''));
    expect(textsEmpty.some(t => t.includes('需先募兵'))).toBe(true);

    // 注入可调遣兵力后刷新，确认展示预估出征战力、胜算判断与军粮预估
    addText.mockClear();
    const st = store.getState();
    store.replaceState({
      ...st,
      populationClasses: { ...st.populationClasses, soldier: 25 },
    });
    panel.close();
    panel.open();
    const textsArmed = addText.mock.calls.map(c => String(c[2] ?? ''));
    expect(textsArmed.some(t => t.includes('预估出征战力') && /(胜算较高|势均力敌|敌强我弱)/.test(t))).toBe(true);
    expect(textsArmed.some(t => t.includes('军粮约需'))).toBe(true);
  });

  it('skips redundant rebuild on unrelated resource changes but rebuilds on military or layout changes', () => {
    const { scene, store, panel, internals } = makeRig();
    store.startNewGameNpcs(7);
    panel.open();
    const initialPrevBtn = internals.dynBtns.find((entry: { txt: { text: string } }) => entry.txt.text === '◀');
    expect(initialPrevBtn).toBeDefined();

    // Unrelated resource change fires RESOURCES_CHANGED -> must NOT destroy/recreate controls.
    store.addResource('wood', 15);
    expect(initialPrevBtn.zone.destroy).not.toHaveBeenCalled();

    // Switching target DOES change rendered state -> must rebuild.
    const nextBtn = internals.dynBtns.find((entry: { txt: { text: string } }) => entry.txt.text === '▶');
    nextBtn.zone.handlers.pointerup();
    expect(initialPrevBtn.zone.destroy).toHaveBeenCalledOnce();

    // Soldier change updates rendered body & odds text.
    const st = store.getState();
    store.replaceState({
      ...st,
      populationClasses: { ...st.populationClasses, soldier: 20 },
    });
    internals.refresh();
    expect(String(internals.body.text)).toContain('可调遣兵 20');

    // Layout resize rebuilds controls at new position.
    const beforeResize = internals.dynBtns.find((entry: { txt: { text: string } }) => entry.txt.text === '◀');
    scene.scale.width += 100;
    panel.layout();
    expect(beforeResize.zone.destroy).toHaveBeenCalledOnce();
  });
});
