import { describe, expect, it } from 'vitest';
import { bankProfile, surfaceStyle, terrainRelief, visualNoise, fieldRows, wallContact, wallNeighborPairs, waterStreak, FIELD_COLORS } from '../terrainDetail';

describe('terrain detail', () => {
  it('keeps three crop patterns inset and provides four seasonal soil colors', () => {
    const patterns = ['bld_farm', 'bld_hemp_field', 'bld_mulberry_grove'].map(id => fieldRows(2, 3, id));
    expect(new Set(patterns.map(p => p.length)).size).toBe(3);
    for (const points of patterns) expect(points.flat().every(p => p.x > 0 && p.x < 2 && p.y > 0 && p.y < 3)).toBe(true);
    expect(new Set(FIELD_COLORS).size).toBe(4);
  });

  it('joins adjoining wall ends and turns, but excludes gaps, overlap and diagonal contact', () => {
    const wall = { x: 0, y: 0, width: 5, height: 1 };
    expect(wallContact(wall, { ...wall, x: 5 })).toEqual([{ x: 5, y: 0 }, { x: 5, y: 1 }]);
    expect(wallContact(wall, { x: 4, y: 1, width: 1, height: 5 })).toEqual([{ x: 4, y: 1 }, { x: 5, y: 1 }]);
    for (const b of [{ ...wall, x: 6 }, { ...wall, x: 1 }, { ...wall, x: 5, y: 1 }]) expect(wallContact(wall, b)).toBeUndefined();
  });

  it('indexes a long wall chain with one candidate per adjacent pair', () => {
    const walls = Array.from({ length: 1000 }, (_, i) => ({ x: i * 5, y: 0, width: 5, height: 1 }));
    const pairs = wallNeighborPairs(walls);
    expect(pairs).toHaveLength(999);
    expect(pairs.every(([a, b]) => b === a + 1)).toBe(true);
    expect(wallNeighborPairs([{ x: 0, y: 0, width: 5, height: 1 }, { x: 5, y: 1, width: 5, height: 1 }])).toEqual([]);
  });
  it('shares a continuous seam on both sides and keeps its corner endpoints', () => {
    expect(bankProfile(4, 7, 0, 0)).toEqual(bankProfile(5, 7, 2, 0));
    expect(bankProfile(4, 7, 1, 0)).toEqual(bankProfile(4, 8, 3, 0));
    const seam = bankProfile(4, 7, 0, 0);
    expect(seam[0]).toEqual({ x: 5, y: 7 });
    expect(seam[4]).toEqual({ x: 5, y: 8 });
    expect(bankProfile(4, 7, 0, 0.32).every(p => p.x > 4 && p.x < 5)).toBe(true);
    expect(bankProfile(4, 7, 0, -0.15).every(p => p.x > 5 && p.x < 6)).toBe(true);
  });

  it('aligns straight channels to either axis without forcing a current on pools and forks', () => {
    for (let i = 0; i < 28; i++) for (let n = 0; n < 3; n++) {
      const [x0, x1] = waterStreak(i, 7, n, 0b0101);
      const [y0, y1] = waterStreak(i, 7, n, 0b1010);
      const open = waterStreak(i, 7, n, 0);
      expect(x1.x).toBeGreaterThan(x0.x);
      expect(x1.y).toBe(x0.y);
      expect(y1.y).toBeGreaterThan(y0.y);
      expect(y1.x).toBe(y0.x);
      for (const mask of [0b0011, 0b0111, 0b1111]) expect(waterStreak(i, 7, n, mask)).toEqual(open);
      expect([x0, x1, y0, y1, ...open].every(p => p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1)).toBe(true);
    }
  });

  it('is deterministic, varies across land and preserves bounded contrast', () => {
    expect(visualNoise(8, 9, 41)).toBe(visualNoise(8, 9, 41));
    expect(visualNoise(8, 9, 41)).not.toBe(visualNoise(9, 9, 41));
    for (let i = 0; i < 80; i++) {
      const value = terrainRelief(i, 79 - i, 'forest');
      expect(value).toBeGreaterThan(0.90);
      expect(value).toBeLessThan(1.10);
    }
    expect(surfaceStyle.plain.scale).toBeLessThan(0.5);
    expect(surfaceStyle.river.opacity).toBeLessThan(surfaceStyle.plain.opacity);
  });
});
