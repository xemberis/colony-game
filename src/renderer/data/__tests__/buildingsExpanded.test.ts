import { describe, it, expect } from 'vitest';
import { BUILDINGS } from '../buildings';

describe('B-6 building expansion', () => {
  it('total buildings  = 43', () => {
    expect(BUILDINGS).toHaveLength(43);
  });

  it('all buildings have unique IDs', () => {
    const ids = BUILDINGS.map(b => b.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('new military buildings exist', () => {
    const militaryIds = ['bld_training_ground', 'bld_stable', 'bld_chariot_works', 'bld_city_wall', 'bld_imperial_guard', 'bld_watchtower'];
    for (const id of militaryIds) {
      expect(BUILDINGS.find(b => b.id === id)).toBeDefined();
    }
  });

  // 2026-06-20 回归守护：进阶军事/科技/礼制建筑必须由对应国策门控，否则只看国格会"提前解锁"。
  it('advanced gated buildings require a policy prereq (no grade-only unlock)', () => {
    const mustGate: Record<string, string> = {
      bld_training_ground: 'pol_militia',
      bld_stable: 'pol_militia',
      bld_chariot_works: 'pol_chariot_corps',
      bld_imperial_guard: 'pol_imperial',
      bld_grand_temple: 'pol_imperial',
      bld_observatory: 'pol_school',
      bld_relay_station: 'pol_post_road',
    };
    for (const [id, pol] of Object.entries(mustGate)) {
      const def = BUILDINGS.find(b => b.id === id);
      expect(def, id).toBeDefined();
      expect(def!.upgradeRequires, id).toContain(pol);
    }
  });

  it('new civil buildings exist', () => {
    const civilIds = ['bld_granary', 'bld_relay_station'];
    for (const id of civilIds) {
      expect(BUILDINGS.find(b => b.id === id)).toBeDefined();
    }
  });

  it('new ritual buildings exist', () => {
    const ritualIds = ['bld_censor', 'bld_grand_temple', 'bld_observatory', 'bld_nine_cauldrons'];
    for (const id of ritualIds) {
      expect(BUILDINGS.find(b => b.id === id)).toBeDefined();
    }
  });

  it('tier 4 buildings require high resources', () => {
    const tier4 = BUILDINGS.filter(b => b.tier === 4);
    expect(tier4.length).toBeGreaterThanOrEqual(3);
    for (const b of tier4) {
      const totalCost = Object.values(b.cost).reduce((s, v) => s + (v ?? 0), 0);
      expect(totalCost).toBeGreaterThan(100);
    }
  });

  it('all buildings have valid cost (no negative)', () => {
    for (const b of BUILDINGS) {
      for (const v of Object.values(b.cost)) {
        expect(v).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('grand_temple produces rite', () => {
    const temple = BUILDINGS.find(b => b.id === 'bld_grand_temple')!;
    expect(temple.output).toContainEqual({ resource: 'rite', perDay: 2 });
  });
});

describe('charcoal production chain', () => {
  it('connects wood through a buildable kiln to both furnace consumers', () => {
    const kiln = BUILDINGS.find(b => b.id === 'bld_charcoal_kiln')!;
    expect(kiln.upgradeRequires).toEqual([]);
    expect(kiln.consumes).toEqual({ wood: 12 });
    expect(kiln.output).toEqual([{ resource: 'charcoal', perDay: 2 }]);
    for (const id of ['bld_pottery_kiln', 'bld_iron_forge']) {
      expect(BUILDINGS.find(b => b.id === id)!.consumes!.charcoal).toBeGreaterThan(0);
    }
  });
});

describe('住宅、酿坊与造景', () => {
  it.each([
    ['bld_stone_plaza', 1, { stone: 12 }, 8, 3],
    ['bld_willow_pavilion', 2, { wood: 15, stone: 10 }, 14, 4],
    ['bld_ward_arch', 1, { wood: 10, stone: 15 }, 12, 4],
    ['bld_bamboo_garden', 2, { wood: 12, stone: 8 }, 12, 4],
  ] as const)('%s 一日完工，不占劳力', (id, side, cost, value, radius) => {
    const def = BUILDINGS.find(b => b.id === id)!;
    expect(def).toMatchObject({
      constructionTime: 1, size: { width: side, height: side }, elegance: { value, radius },
    });
    expect(def.cost).toEqual(cost);
    expect(def.upkeep).toEqual({});
  });

  it('酿坊用粮酿醪，住宅升级链同时保留王宫分支', () => {
    const byId = (id: string) => BUILDINGS.find(b => b.id === id)!;
    expect(byId('bld_brewery')).toMatchObject({
      tier: 2, classType: 'worker', cost: { people: 3 }, size: { width: 2, height: 2 },
      consumes: { grain: 3 }, output: [{ resource: 'wine', perDay: 2 }, { resource: 'gold', perDay: 3 }],
    });
    expect(byId('bld_relay_station').output).toEqual([{ resource: 'gold', perDay: 2 }]);
    expect(byId('bld_house').upgradesTo).toEqual(expect.arrayContaining(['bld_tile_house', 'bld_palace']));
    expect(byId('bld_tile_house')).toMatchObject({
      tier: 2, housingCapacity: 14, upgradesTo: ['bld_manor'], output: [{ resource: 'gold', perDay: 2 }],
    });
    expect(byId('bld_tile_house').upgradeCost).toEqual({ grain: 10, cloth: 5 });
    expect(byId('bld_manor').upgradeCost).toEqual({ cloth: 10, rite: 2, wine: 2 });
    expect(byId('bld_manor')).toMatchObject({
      tier: 3, housingCapacity: 12, output: [{ resource: 'gold', perDay: 4 }, { resource: 'influence', perDay: 0.5 }],
    });
  });
});
