import { describe, expect, it, vi } from 'vitest';
import { TradeRoutePanel } from '../TradeRoutePanel';
import { makeFakeScene, type makeFakeText } from './fakeScene';
import { tradeRoutePage, type TradeRouteActionResult, type TradeRouteDraft, type TradeRoute, type TradeRouteRemovalPreview,
  type TradeRouteFilter } from '../../state/tradeRouteSystem';
import { STATE_EVENTS } from '../../state/gameStore';

function setup(count = 1, unlocked = true) {
  const scene = makeFakeScene({ keyboard: true });
  const route: TradeRoute = { id: 'r1', name: '粮锡线', mode: 'caravan', fromId: 'capital', toId: 'mining_town',
    outboundCargo: [{ resource: 'grain', amount: 20 }], returnCargo: [{ resource: 'tin', amount: 10 }],
    tripDays: 4, daysRemaining: 4, phase: 'outbound', inTransit: { grain: 20 }, paused: false, escorted: false, raidedUntilDay: 20 };
  const routes = Array.from({ length: count }, (_, i) => ({ ...route, id: `r${i + 1}` }));
  const refund: TradeRouteRemovalPreview = { id: 'r1', name: '粮锡线', phase: 'outbound', fromId: 'capital',
    toId: 'mining_town', sourceId: 'capital', local: { grain: 20 }, diverted: {}, fee: { wood: 10, gold: 7 }, shortfall: {} };
  const store = {
    on: vi.fn(), off: vi.fn(), getCurrentDay: () => 10, hasPauseHolders: vi.fn(() => false),
    getSettlements: () => ['capital', 'mining_town', 'jiangnan_town'].map(id => ({ id, name: id, unlocked: id === 'capital' || unlocked,
      localStockpile: { grain: 9998.5 }, buildings: [], worldMap: { tiles: [{ terrain: 'river' }] } })),
    getTradeRoutePage: (filter: TradeRouteFilter, page: number, size: number) => tradeRoutePage(routes, filter, page, size),
    getCapitalGrainSupply: vi.fn(() => unlocked ? { id: 'jiangnan_town', name: '江南桑渔邑', available: 125,
      existing: 2, paused: 1, incoming: 17, amount: 40, ration: 38 } : null),
    getTradeRoutes: () => routes, createTradeRoute: vi.fn((_draft: TradeRouteDraft) => true), rerouteTradeRoute: vi.fn(() => true),
    previewTradeRoute: vi.fn((_draft: TradeRouteDraft, _id: string | null): TradeRouteActionResult =>
      ({ ok: true, route, stockDeltas: {}, resourceDeltas: {} })),
    toggleTradeRoutePause: vi.fn(() => true), toggleEscort: vi.fn(() => true), clearRaidWithMilitary: vi.fn(() => true),
    spendDiplomacyInfluence: vi.fn(() => ({ ok: true })), removeTradeRoute: vi.fn(() => true),
    previewTradeRouteRemoval: vi.fn((id: string) => ({ ...refund, id })),
  };
  const panel = new TradeRoutePanel(scene as never, store as never);
  const texts = () => (scene.texts as ReturnType<typeof makeFakeText>[]).filter(t => !t.destroy.mock.calls.length);
  const click = (label: string): void => {
    const text = texts().slice().reverse().find(t => t.text === label);
    expect(text, label).toBeDefined();
    text!.handlers.pointerup?.();
  };
  panel.show();
  return { scene, store, panel, click, texts, routes, refund };
}

describe('TradeRoutePanel', () => {
  it('closes the backdrop only on the same primary gesture, even after reopening', () => {
    const { scene, panel } = setup();
    const backdrop = scene.add.zone.mock.results[0]!.value.handlers;
    const press = { button: 0, downTime: 1 };
    backdrop.pointerup?.(press);
    expect(panel.isVisible()).toBe(true);
    const right = { button: 2, downTime: 2 };
    backdrop.pointerdown?.(right);
    backdrop.pointerup?.(right);
    expect(panel.isVisible()).toBe(true);
    backdrop.pointerdown?.(press);
    backdrop.pointerout?.(press);
    backdrop.pointerup?.(press);
    expect(panel.isVisible()).toBe(true);
    backdrop.pointerdown?.(press);
    panel.hide();
    panel.show();
    backdrop.pointerup?.(press);
    expect(panel.isVisible()).toBe(true);
    backdrop.pointerdown?.(press);
    backdrop.pointerup?.(press);
    expect(panel.isVisible()).toBe(false);
  });

  it('restores a new draft on cancelling a reroute, but never carries a draft to another save', async () => {
    const { click, panel, store } = setup();
    const initial = store.previewTradeRoute.mock.lastCall![0];
    panel.openGrainSupply();
    const supply = store.previewTradeRoute.mock.lastCall![0];
    expect(supply).not.toEqual(initial);
    click('改道重建');
    click('取消改道');
    expect(store.previewTradeRoute.mock.lastCall).toEqual([supply, null]);
    click('改道重建');
    store.on.mock.calls.find(([event]) => event === STATE_EVENTS.STATE_REPLACED)![1]();
    await Promise.resolve();
    expect(store.previewTradeRoute.mock.lastCall).toEqual([initial, null]);
    expect(store.rerouteTradeRoute).not.toHaveBeenCalled();
    expect(store.createTradeRoute).not.toHaveBeenCalled();
  });

  it('opens a priced grain draft without purchasing or overwriting an existing reroute', () => {
    const { store, panel, click, routes, texts } = setup();
    store.previewTradeRoute.mockReturnValue({
      ok: true, route: { ...routes[0]!, inTransit: { grain: 40 } }, stockDeltas: {}, resourceDeltas: {},
    });
    panel.openGrainSupply();
    expect(store.createTradeRoute).not.toHaveBeenCalled();
    expect(texts().some(t => t.text.includes('循环运粮，未预留本邑用粮'))).toBe(true);
    expect(texts().some(t => t.text.includes('满运每8日送粮40，约5/日 · 王都口粮38/日'))).toBe(true);
    expect(texts().some(t => t.text.includes('已有2条供粮线 · 暂停1 · 在运粮17'))).toBe(true);
    click('创建商路');
    expect(store.createTradeRoute).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'caravan', fromId: 'jiangnan_town', toId: 'capital',
      outboundCargo: [{ resource: 'grain', amount: 40 }], returnCargo: [],
    }));
    click('改道重建');
    panel.openGrainSupply();
    expect(store.previewTradeRoute.mock.lastCall?.[1]).toBe('r1');
    expect(store.rerouteTradeRoute).not.toHaveBeenCalled();
  });

  it('presets and custom selectors submit both manifests with unlocked endpoints', () => {
    const { click, store, texts } = setup(0);
    click('预设：王都 ↔ 江南');
    click('创建商路');
    expect(store.createTradeRoute).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'canal', fromId: 'jiangnan_town', toId: 'capital', outboundCargo: [{ resource: 'cloth', amount: 20 }, { resource: 'hemp', amount: 20 }], returnCargo: [{ resource: 'wood', amount: 20 }, { resource: 'stone', amount: 20 }] }));
    click('返程货物：木 ›');
    texts().filter(t => t.text === '+5').slice(-1)[0]!.handlers.pointerup?.();
    click('创建商路');
    expect(store.createTradeRoute.mock.lastCall?.[0]).toMatchObject({ mode: 'canal', returnCargo: [{ resource: 'wood', amount: 20 }, { resource: 'stone', amount: 25 }] });
    click('预设：王都 ↔ 矿邑');
    click('创建商路');
    expect(store.createTradeRoute.mock.lastCall?.[0]).toMatchObject({ mode: 'caravan', fromId: 'mining_town', toId: 'capital', outboundCargo: [{ resource: 'tin', amount: 20 }, { resource: 'stone', amount: 15 }], returnCargo: [{ resource: 'grain', amount: 30 }] });
  });

  it('opens the tin draft without creating it and focuses an existing replacement when available', () => {
    const empty = setup(0);
    empty.panel.openMiningSupply();
    expect(empty.store.previewTradeRoute.mock.lastCall?.[0]).toMatchObject({
      fromId: 'mining_town', toId: 'capital', outboundCargo: [{ resource: 'tin', amount: 20 }, { resource: 'stone', amount: 15 }],
    });
    expect(empty.store.createTradeRoute).not.toHaveBeenCalled();

    const existing = setup(8);
    for (const route of existing.routes.slice(0, 7)) route.returnCargo = [];
    existing.routes[7]!.name = '定向补锡';
    const initial = existing.store.previewTradeRoute.mock.lastCall?.[0];
    existing.panel.openMiningSupply();
    expect(existing.texts().some(t => t.text.includes('定向补锡'))).toBe(true);
    expect(existing.store.previewTradeRoute.mock.lastCall?.[0]).toEqual(initial);
    expect(existing.store.createTradeRoute).not.toHaveBeenCalled();
  });

  it('illustrates the mining manifest at 720p and reuses stop textures when showing real return progress', () => {
    const { scene, panel, routes, texts } = setup(0);
    scene.scale = { width: 1280, height: 720 };
    scene.textures = { exists: () => true };
    scene.add.image = vi.fn(() => ({
      width: 300, height: 250,
      setPosition: vi.fn().mockReturnThis(), setScale: vi.fn().mockReturnThis(), setVisible: vi.fn().mockReturnThis(),
    }));
    panel.openMiningSupply();
    expect(scene.add.image.mock.calls.map((args: unknown[]) => args[2])).toEqual(['bld_tin_mine', 'bld_granary']);
    expect(texts().some(t => t.text === '粮锡补给预览 · 驿车 · 单程 4 日')).toBe(true);
    expect(texts().some(t => t.text === '去程 → 锡20、石15')).toBe(true);
    routes.push({
      id: 'tin1', name: '矿邑粮锡线', mode: 'caravan', fromId: 'mining_town', toId: 'capital',
      outboundCargo: [{ resource: 'tin', amount: 20 }], returnCargo: [{ resource: 'grain', amount: 30 }],
      tripDays: 4, daysRemaining: 2, phase: 'return', inTransit: { grain: 30 }, paused: false, escorted: false, raidedUntilDay: null,
    });
    panel.layout();
    expect(texts().some(t => t.text === '粮锡补给 · 返程 · 驿车')).toBe(true);
    expect(texts().some(t => t.text === '预计还需 2 日　·　粮30')).toBe(true);
    expect(scene.add.image).toHaveBeenCalledTimes(2);
    scene.scale.height = 540;
    panel.layout();
    expect(texts().some(t => t.text.startsWith('粮锡补给'))).toBe(false);
  });

  it('uses a new tin draft when an unrelated reroute is parked and restores that edit on closing', () => {
    const { panel, store, routes, click, texts } = setup();
    routes[0]!.returnCargo = [{ resource: 'stone', amount: 10 }];
    panel.layout();
    click('改道重建');
    texts().find(t => t.text === '+5')!.handlers.pointerup?.();
    const parked = store.previewTradeRoute.mock.lastCall![0];
    panel.hide();

    panel.openMiningSupply();
    expect(store.previewTradeRoute.mock.lastCall?.[1]).toBeNull();
    expect(texts().some(t => t.text === '确认改道')).toBe(false);
    click('创建商路');
    expect(store.createTradeRoute).toHaveBeenCalledOnce();
    expect(store.rerouteTradeRoute).not.toHaveBeenCalled();
    panel.hide();
    panel.show();
    expect(store.previewTradeRoute.mock.lastCall).toEqual([parked, 'r1']);
  });

  it('parks a reroute while focusing an existing tin supplier and discards parked drafts on save replacement', async () => {
    const { panel, store, click, texts } = setup();
    click('改道重建');
    panel.hide();
    panel.openMiningSupply();
    expect(texts().some(t => t.text === '确认改道')).toBe(false);
    store.on.mock.calls.find(([event]) => event === STATE_EVENTS.STATE_REPLACED)![1]();
    await Promise.resolve();
    panel.hide();
    panel.show();
    expect(store.previewTradeRoute.mock.lastCall?.[1]).toBeNull();
  });

  it('locks creation for locked endpoints and over-capacity cargo', () => {
    const locked = setup(0, false);
    locked.click('创建商路');
    expect(locked.store.createTradeRoute).not.toHaveBeenCalled();
    const open = setup(0);
    for (let i = 0; i < 5; i++) {
      const plus = open.texts().filter(t => t.text === '+5').slice(-2)[0]!;
      plus.handlers.pointerup?.();
    }
    open.click('创建商路');
    expect(open.store.createTradeRoute).not.toHaveBeenCalled();
    expect(open.texts().some(t => t.text.includes('去程超载 5'))).toBe(true);
    expect(locked.texts().some(t => t.text.includes('请先开辟两端的城邑'))).toBe(true);
  });

  it('previews a partial shipment and explains why a route cannot be funded', () => {
    const { store, texts, click, panel, routes } = setup();
    expect(texts().some(t => t.text.includes('20/40 · 粮20'))).toBe(true);
    store.previewTradeRoute.mockReturnValueOnce({
      ok: true, route: { ...routes[0]!, inTransit: { grain: 7 } }, stockDeltas: {}, resourceDeltas: {},
    });
    panel.layout();
    expect(texts().some(t => t.text.includes('首程可装 7/20') && t.text.includes('出发仓货物不足'))).toBe(true);
    store.previewTradeRoute.mockReturnValueOnce({ ok: false, reason: 'insufficient_resources' });
    panel.layout();
    expect(texts().some(t => t.text.includes('王都的建路木材或钱不足'))).toBe(true);
    click('创建商路');
    expect(store.createTradeRoute).not.toHaveBeenCalled();
  });

  it('coalesces route event bursts and clears the prior save’s reroute id', async () => {
    const { store, panel, click } = setup();
    const notify = (key: string) => store.on.mock.calls.find(([event]) => event === key)![1]();
    click('改道重建');
    expect(store.previewTradeRoute.mock.lastCall?.[1]).toBe('r1');
    const redraw = vi.spyOn(panel, 'layout');
    for (let i = 0; i < 30; i++) notify(STATE_EVENTS.TRADE_ROUTE_CHANGED);
    notify(STATE_EVENTS.TRADE_ROUTE_DELIVERED);
    notify(STATE_EVENTS.DAY_TICK);
    await Promise.resolve();
    expect(redraw).toHaveBeenCalledOnce();
    notify(STATE_EVENTS.STATE_REPLACED);
    await Promise.resolve();
    expect(store.previewTradeRoute.mock.lastCall?.[1]).toBeNull();
    expect(redraw).toHaveBeenCalledTimes(2);
    notify(STATE_EVENTS.TRADE_ROUTE_CHANGED);
    panel.destroy();
    await Promise.resolve();
    expect(redraw).toHaveBeenCalledTimes(2);
  });

  it('route actions dispatch their route id, mediation and atomic reroute', () => {
    const { click, store, panel, texts } = setup();
    click('暂停'); click('派护航'); click('军力清剿'); click('外交斡旋');
    expect(store.toggleTradeRoutePause).toHaveBeenCalledWith('r1');
    expect(store.toggleEscort).toHaveBeenCalledWith('r1');
    expect(store.clearRaidWithMilitary).toHaveBeenCalledWith('r1');
    expect(store.spendDiplomacyInfluence).toHaveBeenCalledOnce();
    click('改道重建'); click('确认改道');
    expect(store.rerouteTradeRoute).toHaveBeenCalledWith('r1', expect.objectContaining({ fromId: 'capital', toId: 'mining_town', outboundCargo: [{ resource: 'grain', amount: 20 }], returnCargo: [{ resource: 'tin', amount: 10 }] }));
    click('删除');
    expect(store.removeTradeRoute).not.toHaveBeenCalled();
    click('确认删除');
    expect(store.removeTradeRoute).toHaveBeenCalledWith('r1', expect.objectContaining({ local: { grain: 20 } }));
    panel.hide();
    texts().slice().reverse().find(t => t.text === '派护航')!.handlers.pointerup?.();
    expect(store.toggleEscort).toHaveBeenCalledOnce();
  });

  it('checks room again after a change, cancels on Escape and drops a prior save’s confirmation', async () => {
    const { scene, panel, store, refund, click, texts } = setup();
    click('删除');
    expect(texts().some(t => t.text.includes('木10、钱7'))).toBe(true);
    refund.shortfall = { wood: 3 };
    panel.layout();
    click('更新明细');
    expect(texts().some(t => t.text.includes('王都还需腾出  木3'))).toBe(true);
    click('确认删除');
    expect(store.removeTradeRoute).not.toHaveBeenCalled();
    click('取消删除');
    click('删除');
    const escape = scene.input.keyboard.on.mock.calls.find((call: unknown[]) => call[0] === 'keydown-ESC')[1];
    escape();
    expect(panel.isVisible()).toBe(true);
    expect(texts().some(t => t.text === '确认删除')).toBe(false);
    refund.shortfall = {};
    click('删除');
    const oldConfirm = texts().find(t => t.text === '确认删除')!;
    store.on.mock.calls.find(([event]) => event === STATE_EVENTS.STATE_REPLACED)![1]();
    await Promise.resolve();
    oldConfirm.handlers.pointerup?.();
    expect(store.removeTradeRoute).not.toHaveBeenCalled();
    expect(texts().some(t => t.text === '删除')).toBe(true);
  });

  it('keeps labels across daily redraws and cannot apply an earlier pointer press to the next page', () => {
    const { scene, panel, click, store, texts } = setup(8);
    scene.scale.height = 500;
    panel.layout();
    const before = scene.add.text.mock.calls.length;
    for (let i = 0; i < 60; i++) panel.layout();
    expect(scene.add.text).toHaveBeenCalledTimes(before);
    const pause = texts().find(t => t.text === '暂停')!;
    pause.handlers.pointerdown?.({});
    click('下一页');
    pause.handlers.pointerup?.({});
    expect(store.toggleTradeRoutePause).not.toHaveBeenCalled();
    pause.handlers.pointerdown?.({});
    pause.handlers.pointerup?.({});
    expect(store.toggleTradeRoutePause).toHaveBeenCalledWith('r2');
  });

  it('shows waiting/full warehouse states and paginates a short viewport', () => {
    const { panel, scene, routes, texts, click } = setup(8);
    scene.scale.width = 880; scene.scale.height = 500;
    routes[0]!.raidedUntilDay = null; routes[0]!.inTransit = {};
    panel.layout();
    expect(texts().some(t => t.text.includes('等待出发仓货物'))).toBe(true);
    expect(texts().some(t => t.text.includes('/ 8 页'))).toBe(true);
    click('下一页'); expect(texts().some(t => t.text.includes('2 / 8 页'))).toBe(true);
    routes[1]!.raidedUntilDay = null; routes[1]!.daysRemaining = 0;
    panel.layout();
    expect(texts().some(t => t.text.includes('mining_town需腾出 粮20'))).toBe(true);
    click('待卸 1');
    expect(texts().some(t => t.text.includes('1 / 1 页 · 1 条'))).toBe(true);
    click('缺货 1');
    expect(texts().some(t => t.text.includes('等待出发仓货物'))).toBe(true);
    routes[0]!.outboundCargo = [];
    panel.layout();
    expect(texts().some(t => t.text.includes('没有符合条件的商路'))).toBe(true);
    click('全部 8');
    expect(texts().some(t => t.text.includes('按计划空载'))).toBe(true);
  });

  it('Escape closes, and destroy removes every event listener and keyboard callback', () => {
    const { panel, scene, store } = setup();
    const keyboard = scene.input.keyboard;
    const escape = keyboard.on.mock.calls.find((call: unknown[]) => call[0] === 'keydown-ESC')[1];
    const stopPropagation = vi.fn();
    store.hasPauseHolders.mockReturnValueOnce(true);
    escape({ stopPropagation });
    escape({ stopPropagation, repeat: true });
    expect(panel.isVisible()).toBe(true);
    escape({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(panel.isVisible()).toBe(false);
    panel.destroy();
    expect(store.off.mock.calls).toEqual(store.on.mock.calls);
    expect(store.off).toHaveBeenCalledWith(STATE_EVENTS.TRADE_ROUTE_RAIDED, expect.any(Function));
    expect(keyboard.off).toHaveBeenCalledWith('keydown-ESC', escape);
    panel.show(); expect(panel.isVisible()).toBe(false);
  });
});
