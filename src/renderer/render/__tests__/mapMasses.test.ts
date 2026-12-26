import { expect, it } from 'vitest';
import { generateMap } from '../../state/mapGen';
import { WorldMapAccessor } from '../../state/worldMap';
import { findRiverBends, bendShoulder, highlandFacets } from '../mapMasses';

it('keeps every diagonal transition on the production 80-square map without changing terrain', () => {
  const raw = generateMap({ width: 80, height: 80, seed: 50165 });
  const acc = new WorldMapAccessor(raw);
  const before = JSON.stringify(raw);
  const bends = findRiverBends(80, 80, (x, y) => acc.getTile(x, y)?.terrain);
  expect(bends.length).toBeGreaterThan(0);
  for (const b of bends) {
    expect(acc.getTile(b.dx === 1 ? b.x - 1 : b.x, b.y - 1)?.terrain).toBe('river');
    expect(acc.getTile(b.dx === 1 ? b.x : b.x - 1, b.y)?.terrain).toBe('river');
  }
  expect(JSON.stringify(raw)).toBe(before);
});

it('finds both kinds of diagonal turn on the production 32-square seed 42 without editing cells', () => {
  const raw = generateMap({ width: 32, height: 32, seed: 42 });
  const acc = new WorldMapAccessor(raw);
  const before = JSON.stringify(raw);
  const bends = findRiverBends(32, 32, (x, y) => acc.getTile(x, y)?.terrain);
  expect(bends).toHaveLength(13);
  expect(bends).toEqual(expect.arrayContaining([{ x: 19, y: 4, dx: 1 }, { x: 21, y: 10, dx: -1 }]));
  expect(acc.isBuildable(19, 4, 1, 1)).toBe(false);
  expect(JSON.stringify(raw)).toBe(before);
});

it('does not bridge straight channels, jumps or solid water, but keeps local turns beside branches', () => {
  expect(findRiverBends(3, 3, (x) => x === 1 ? 'river' : 'plain')).toEqual([]);
  expect(findRiverBends(3, 2, (x,y) => x === y * 2 ? 'river' : 'plain')).toEqual([]);
  expect(findRiverBends(3, 3, () => 'river')).toEqual([]);
  const water = new Set(['0,0', '1,1', '3,0', '3,1', '3,2', '4,1']);
  expect(findRiverBends(5, 4, (x,y) => water.has(`${x},${y}`) ? 'river' : 'plain')).toContainEqual({ x: 1, y: 1, dx: 1 });
});

it('shades uplands with shared samples and fixed directional contrast, not every plain cell', () => {
  const f = highlandFacets(7, 7, (x, y) => x >= 2 && x < 5 && y >= 2 && y < 5 ? 'mountain' : 'plain');
  expect(f.size).toBe(9);
  const left = f.get(3 * 7 + 2)!;
  const right = f.get(3 * 7 + 4)!;
  expect(left[3]).toBeGreaterThan(right[1]);
  expect([...f.values()].flat().every(v => Number.isFinite(v) && v > 0.65 && v < 1.40)).toBe(true);
});

it('keeps a broad plateau flat instead of raising a pyramid in every cell', () => {
  const f = highlandFacets(12, 12, () => 'mountain');
  expect(new Set(f.get(6 * 12 + 6))).toEqual(new Set([1.09]));
  expect(f.get(6 * 12 + 6)).toEqual(f.get(5 * 12 + 5));
});


it('rounds both dry shoulders without layering on the wet diamonds', () => {
  for (const side of [-1, 1] as const) for (const vertical of [true, false]) {
    const p = bendShoulder(vertical, side, 1);
    const across = (n: {x:number;y:number}) => side * (vertical ? n.x : n.y);
    const along = (n: {x:number;y:number}) => vertical ? n.y : n.x;
    const slope = vertical ? 2 : 0.5;
    expect(p.every(n => across(n) >= slope * Math.abs(along(n)))).toBe(true);
    expect(across(p[4]!)).toBeGreaterThan(0);
    expect(across(p[0]!)).toBe(slope * Math.abs(along(p[0]!)));
    expect(Math.hypot(p[p.length - 1]!.x, p[p.length - 1]!.y)).toBe(0);
  }
});
