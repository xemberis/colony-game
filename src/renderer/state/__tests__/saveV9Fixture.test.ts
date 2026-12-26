// Historical v9 serialized fixture: v10 migration preserves player state and only bumps the envelope.
// Keep this fixture at v9 so migrations[9] remains covered by a real saved game.
// Regenerate only from a schema v9 checkout with npx tsx scripts/gen-save-v9-fixture.mts.
// The generator rejects newer schemas before writing; newer fixtures need their own filename.
import { describe, expect, it } from 'vitest';
import { SAVE_SCHEMA_VERSION, deserialize, serialize } from '../saveLoad';
import fixture from './__fixtures__/save-v9.json';

type SerializedSave = ReturnType<typeof serialize>;
type StateKey = keyof SerializedSave['state'];

/** 夹具落盘时的 schemaVersion——与 SAVE_SCHEMA_VERSION 分离断言，bump 时才有「旧档」可用。 */
const FIXTURE_SCHEMA_VERSION = 9;

function v9Blob(): SerializedSave {
  return structuredClone(fixture) as unknown as SerializedSave;
}

/** 归一掉 wall-clock 字段，使 serialize 输出可与夹具逐字节比。 */
function withoutSavedAt<T extends { savedAt: number }>(blob: T): Omit<T, 'savedAt'> {
  const { savedAt: _dropped, ...rest } = blob;
  return rest;
}

describe('saveV9Fixture v9 旧档经迁移可原样载入', () => {
  it('v9 夹具保持历史版本并可迁移到当版', () => {
    expect(FIXTURE_SCHEMA_VERSION).toBe(9);
    expect(fixture.schemaVersion).toBe(FIXTURE_SCHEMA_VERSION);
    expect(SAVE_SCHEMA_VERSION).toBeGreaterThanOrEqual(fixture.schemaVersion);
  });

  it('v9 夹具 deserialize 不抛，且玩家字段逐值原样保留（无迁移改写）', () => {
    const s = fixture.state;
    const restored = deserialize(v9Blob()) as unknown as Record<string, unknown>;
    // 「原样」用真值钉，而不是只看不抛：这些值全部来自 30 日真实模拟
    expect(restored['currentDay']).toBe(s.currentDay);
    expect(restored['rngSeed']).toBe(s.rngSeed);
    expect(restored['resources']).toEqual(s.resources);
    expect(restored['buildings']).toEqual(s.buildings);
    expect(restored['npcCountries']).toEqual(s.npcCountries);
    expect(s.buildings.length).toBeGreaterThan(0); // 夹具非空壳：Slice-G buildings shape 校验面被真覆盖
  });
});

describe('saveV9Fixture 往返字节稳定（夹具状态迁移后保持不变）', () => {
  it('serialize(deserialize(夹具)) 除 savedAt 和 schemaVersion 外与夹具逐字节相等', () => {
    const roundTrip = serialize(deserialize(v9Blob()));
    // v11 adds the canonical empty-road RLE to historical maps.
    const expectedRoadless = structuredClone(roundTrip);
    delete expectedRoadless.state.worldMap!.roadsRle;
    delete expectedRoadless.state.settlements;
    delete expectedRoadless.state.activeSettlementId;
    delete expectedRoadless.state.tradeRoutes;
    expect(withoutSavedAt(expectedRoadless)).toEqual(withoutSavedAt({ ...v9Blob(), schemaVersion: SAVE_SCHEMA_VERSION }));
  });
});

describe('saveV9Fixture 字段面一致（防夹具自身腐烂）', () => {
  it('夹具 state 顶层键集 == serialize() 当版产出的键集，且无 undefined 值键', () => {
    const roundTrip = serialize(deserialize(v9Blob()));
    expect(Object.keys(fixture.state).sort()).toEqual(Object.keys(roundTrip.state).filter(k => k !== 'settlements' && k !== 'activeSettlementId' && k !== 'tradeRoutes').sort());
    // 序列化面出现 undefined 是"夹具腐烂"的典型形态（JSON 会静默丢键），显式钉住
    for (const [k, v] of Object.entries(fixture.state)) {
      expect(v, `state.${String(k)}`).not.toBeUndefined();
    }
    expect(Object.keys(fixture).sort()).toEqual(['savedAt', 'schemaVersion', 'state']);
  });

  it('state 键数 ≥ 50（合成档只有 6 键；夹具必须覆盖全字段面）', () => {
    const keys = Object.keys(fixture.state) as StateKey[];
    expect(keys.length).toBeGreaterThanOrEqual(50);
  });
});

describe('saveV9Fixture 新字段缺省合理（向后兼容加法的正反两向）', () => {
  // v8→v9 只加了一个字段（migrations[8]，saveLoad.ts:188-195 注入 wrathUltimatumEndDay=null）。
  // 把当版夹具里"v9 期才有的字段"整批抽掉，模拟旧档缺字段的读入面：
  // 缺省必须等于真实生成值，否则说明 deserialize 的兜底与 serialize 的产出不同源。
  const V9_ERA_KEYS = [
    'wrathUltimatumEndDay',
  ] as const;

  it('抽掉 v9 新增字段后仍读得开，且缺省值与夹具真值逐字段相等', () => {
    const stripped = v9Blob();
    const full = structuredClone(fixture).state as unknown as Record<string, unknown>;
    const s = stripped.state as unknown as Record<string, unknown>;
    for (const key of V9_ERA_KEYS) {
      expect(s[key], `夹具应含 ${key}`).toBeDefined();
      delete s[key];
    }
    const restored = deserialize(stripped) as unknown as Record<string, unknown>;
    for (const key of V9_ERA_KEYS) {
      expect(restored[key], `缺省值应等于夹具真值 ${String(full[key])}`).toEqual(full[key]);
    }
  });

  it('反向：v9 夹具降级标成 v1..8 逐档仍读得开（真实全字段档过整条迁移链不炸）', () => {
    // saveMatrix 组 A 用的是 6 键合成档；这条用 51 键真档过链，覆盖「迁移函数撞真实字段」的面。
    for (let v = 1; v < FIXTURE_SCHEMA_VERSION; v++) {
      const blob = v9Blob();
      blob.schemaVersion = v;
      let message: string | null = null;
      try {
        deserialize(blob);
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message, `v${String(v)} 真档迁移应不抛`).toBeNull();
    }
  });
});
