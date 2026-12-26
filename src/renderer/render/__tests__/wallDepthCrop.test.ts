import { describe, expect, it } from 'vitest';
import { wallDepthCrop } from '../wallDepthCrop';

describe('local 5×1 wall / 2×2 house ordering', () => {
  it('leaves isolated and already correctly ordered walls alone', () => {
    expect(wallDepthCrop(11, 15, [])).toBeNull();
    expect(wallDepthCrop(11, 15, [{ x: 14, y: 16 }, { x: 14, y: 13 }, { x: 11, y: 17 }])).toBeNull();
  });
  it('places the wall sections on opposite sides of the relevant house depths', () => {
    expect(wallDepthCrop(11, 15, [{ x: 11, y: 16 }, { x: 14, y: 16 }, { x: 15, y: 13 }]))
      .toEqual({ frontLeft: 30.75, rearRight: 32.25 });
  });
  it('is relative to the wall and touches only the appropriate half', () => {
    expect(wallDepthCrop(18, 7, [{ x: 22, y: 5 }])).toEqual({ frontLeft: 31, rearRight: 31.25 });
    expect(wallDepthCrop(18, 7, [{ x: 18, y: 8 }])).toEqual({ frontLeft: 29.75, rearRight: 31 });
  });
  it('keeps the existing order for a house straddling the left end', () => {
    expect(wallDepthCrop(11, 15, [{ x: 10, y: 16 }, { x: 15, y: 13 }])).toBeNull();
  });
});
