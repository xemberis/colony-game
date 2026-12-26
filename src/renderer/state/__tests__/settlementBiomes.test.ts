import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SETTLEMENT_DEFS } from '../../data/settlements';
import type { BuildingDef, BuildingInstance } from '../../data/schema';
import { generateMap } from '../mapGen';
import { computeProductionTick } from '../productionSystem';

describe('settlement biomes', () => {
  it('keeps the default map identical to explicit heartland', () => {
    const opts = { width: 32, height: 32, seed: 42 };
    const original = generateMap(opts);
    // Captured from the pre-M4 generator, including the ordered resource nodes.
    expect(createHash('sha256').update(JSON.stringify(original)).digest('hex'))
      .toBe('ab8c38b1fd2ac0d14ff9fbc60799b514983a2a94f5f585959596fb1a7cbe39ea');
    expect(generateMap({ ...opts, biome: 'heartland' })).toEqual(original);
  });

  it.each([42, 123, 2026])('creates distinct deterministic terrain for seed %s', seed => {
    const opts = { width: 48, height: 48, seed };
    const capital = generateMap(opts);
    const mining = generateMap({ ...opts, biome: 'mining' });
    const jiangnan = generateMap({ ...opts, biome: 'jiangnan' });
    const count = (map: typeof capital, terrain: string) => map.tiles.filter(t => t.terrain === terrain).length;
    expect(mining).toEqual(generateMap({ ...opts, biome: 'mining' }));
    expect(jiangnan).toEqual(generateMap({ ...opts, biome: 'jiangnan' }));
    expect(count(mining, 'hills')).toBeGreaterThan(count(capital, 'hills'));
    expect(count(mining, 'plain')).toBeLessThan(count(capital, 'plain'));
    expect(mining.resourceNodes.filter(n => n.kind === 'stone_node').length)
      .toBeGreaterThan(capital.resourceNodes.filter(n => n.kind === 'stone_node').length);
    expect(count(jiangnan, 'plain')).toBeGreaterThan(count(capital, 'plain'));
    expect(count(jiangnan, 'river')).toBe(count(capital, 'river') * 2);
    expect(jiangnan.resourceNodes.some(n => n.kind === 'stone_node')).toBe(false);
    expect(jiangnan.resourceNodes.filter(n => n.kind === 'river_node').length)
      .toBeGreaterThan(capital.resourceNodes.filter(n => n.kind === 'river_node').length);
  });

  it('scales each local output while preserving inputs, upkeep, and default outputs', () => {
    const def: BuildingDef = {
      id: 'test_local', name: 'test', category: '民生', tier: 1, cost: {}, constructionTime: 1,
      size: { width: 1, height: 1 }, output: [
        { resource: 'tin', perDay: 20 }, { resource: 'grain', perDay: 20 }, { resource: 'wood', perDay: 20 },
      ], upkeep: { gold: 3 }, consumes: { charcoal: 2 }, assetKey: 'test',
      upgradeRequires: [], badgeRules: [], description: '', descPlain: '',
    };
    const building: BuildingInstance = {
      defId: def.id, position: { x: 0, y: 0 }, status: 'working', tier: 1,
      constructionProgress: 100, modifiers: [],
    };
    const context = { resources: { charcoal: 2 } };
    const baseline = computeProductionTick([building], () => def, [], {}, () => 1, context);
    const local = computeProductionTick([building], () => def, [], {}, () => 1, {
      ...context, settlementBiomeMul: SETTLEMENT_DEFS.mining_town.productionMul,
    });
    expect(baseline.deltas.tin).toBe(20);
    expect(local.deltas).toMatchObject({ tin: 32, grain: 13, wood: 20, gold: -3, charcoal: -2 });
    expect(local.buildingDetails[0]!.actualOutput.tin).toBe(32);
  });
});
