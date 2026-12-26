import { describe, expect, it } from 'vitest';
import { computeOrthogonalRoadPath } from '../roadPath';
import { BuildMode } from '../buildMode';

describe('road input tools', () => {
  it('fills skipped tiles in a horizontal-first L, in either direction', () => {
    expect(computeOrthogonalRoadPath({ x: 3, y: 4 }, { x: 1, y: 2 })).toEqual([
      { x: 3, y: 4 }, { x: 2, y: 4 }, { x: 1, y: 4 }, { x: 1, y: 3 }, { x: 1, y: 2 },
    ]);
    expect(computeOrthogonalRoadPath({ x: 0, y: 0 }, { x: 0, y: 0 })).toEqual([{ x: 0, y: 0 }]);
    expect(computeOrthogonalRoadPath({ x: NaN, y: 0 }, { x: 1, y: 1 })).toEqual([]);
  });
  it('road grades and erase are mutually exclusive with other tools', () => {
    const mode = new BuildMode();
    mode.enterRoad(2);
    expect(mode.isActive()).toBe(true);
    expect(mode.getRoadType()).toBe(2);
    mode.enterEraseRoad();
    expect(mode.getRoadType()).toBe(0);
    mode.enterDemolish();
    expect(mode.isRoad()).toBe(false);
    mode.enterRoad(1);
    mode.cancel();
    expect(mode.getRoadType()).toBeNull();
  });
});
