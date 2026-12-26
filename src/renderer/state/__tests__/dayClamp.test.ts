// c919-04（c918-11 续）：currentDay tick clamp——到 3600 上界后时间停走；正常局不受影响。
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, STATE_EVENTS } from '../gameStore';
import type { IEventEmitter } from '../gameStore';
import { MAX_SAVE_CURRENT_DAY, serialize, deserialize } from '../saveLoad';
import { TimeSystem, SPEED_MS_PER_DAY } from '../timeSystem';

function makeEmitter(): IEventEmitter {
  return new EventEmitter() as unknown as IEventEmitter;
}

describe('currentDay tick clamp（c919-04 TODO①）', () => {
  it('最后一天完整结算后发一次暂停通知，长帧和后续更新均不空转', () => {
    const store = new GameStore(makeEmitter(), { resources: { people: 10, grain: 100 },
      speed: 1, paused: false, currentDay: MAX_SAVE_CURRENT_DAY - 1 });
    const ticks = vi.spyOn(store, 'tickDay');
    const events: string[] = [];
    store.on(STATE_EVENTS.DAY_TICK, day => events.push(`day:${day}`));
    store.on(STATE_EVENTS.PAUSED_CHANGED, paused => events.push(`paused:${paused}`));
    const clock = new TimeSystem(store);
    clock.update(90 * SPEED_MS_PER_DAY[1]);
    clock.update(90 * SPEED_MS_PER_DAY[1]);
    expect(ticks).toHaveBeenCalledOnce();
    expect(store.getResources().grain).toBeLessThan(100);
    expect(events).toEqual([`day:${MAX_SAVE_CURRENT_DAY}`, 'paused:true']);
    expect(store.isPaused()).toBe(true);
    expect(store.getState().paused).toBe(false);
  });

  it('上限档读入后仍显示停走，切回普通存档可继续推进', () => {
    const store = new GameStore(makeEmitter(), { currentDay: MAX_SAVE_CURRENT_DAY, speed: 1, paused: false });
    const atLimit = serialize(store.getState());
    store.replaceState(deserialize(atLimit));
    store.setPaused(false);
    store.setSpeed(3);
    expect(store.isAtCalendarLimit()).toBe(true);
    expect(store.isPaused()).toBe(true);
    expect(store.getSpeed()).toBe(1);
    store.replaceState(deserialize({ ...atLimit, state: { ...atLimit.state, currentDay: 4 } }));
    expect(store.isAtCalendarLimit()).toBe(false);
    expect(store.isPaused()).toBe(false);
    new TimeSystem(store).update(SPEED_MS_PER_DAY[1]);
    expect(store.getCurrentDay()).toBe(5);
  });

  it('到达 3600 上界后 tickDay 时间停走（护栏与 saveLoad 上界同值）', () => {
    const store = new GameStore(makeEmitter(), { resources: { people: 10, grain: 100 } });
    const inner = store as unknown as { state: { currentDay: number } };
    inner.state.currentDay = 3600;
    store.tickDay();
    expect(store.getState().currentDay).toBe(3600);
  });

  it('正常局（0→1→2）不受 clamp 影响', () => {
    const store = new GameStore(makeEmitter(), { resources: { people: 10, grain: 100 } });
    store.tickDay();
    store.tickDay();
    expect(store.getState().currentDay).toBe(2);
  });
});
