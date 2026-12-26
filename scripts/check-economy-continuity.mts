/** Same-seed economy check. No local storage, disk saves, offline income or wall-clock inputs. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'eventemitter3';
import { GameStore } from '../src/renderer/state/gameStore';
import { generateMap } from '../src/renderer/state/mapGen';
import { MAX_CALENDAR_DAY } from '../src/renderer/state/calendar';
import { serialize, deserialize } from '../src/renderer/state/saveLoad';
import { getBuildingDef } from '../src/renderer/data/buildingRegistry';
import { totalPopulation } from '../src/renderer/data/populationClass';

const seed = 20261212;
function city(supplied: boolean): GameStore {
  const worldMap = generateMap({ width: 24, height: 24, seed });
  worldMap.tiles = worldMap.tiles.map(() => ({ terrain: 'plain', buildable: true }));
  worldMap.resourceNodes = [];
  const store = new GameStore(new EventEmitter(), {
    rngSeed: seed, worldMap, tutorialStepId: null,
    resources: { people: supplied ? 45 : 20, grain: supplied ? 500 : 0, wood: 500, stone: 500, gold: 500 },
  });
  store.startNewGameNpcs(seed);
  const names: string[] = supplied
    ? [...Array(6).fill('farm'), 'well', 'house', 'woodcutter'] : Array(4).fill('woodcutter');
  names.forEach((name, i) => {
    const def = getBuildingDef('bld_' + name);
    assert(def);
    assert(store.placeBuilding(def, (i % 7) * 3, Math.floor(i / 7) * 3, worldMap).ok, name);
  });
  return store;
}

function economy(store: GameStore) {
  const { total, idle, laborGap, cap, classes, grainCharge, shortageDays, dailyRaw, reason } = store.getPopulationStatus();
  const day = store.getCurrentDay();
  const stock = store.getResources();
  assert.equal(totalPopulation(classes), total, 'census mismatch on day ' + day);
  assert(Object.values(stock).every(value => Number.isFinite(value) && value >= 0), 'stock on day ' + day);
  return { day, stock, total, idle, laborGap, cap, classes, grainCharge, shortageDays, dailyRaw, reason, grade: store.getGrade() };
}

function checkpoint(store: GameStore) {
  const { populationCarry, productionCarry, buildings, crisisActive, crisisRecoverDays } = store.getState();
  return { ...economy(store), populationCarry, productionCarry, buildings, crisisActive, crisisRecoverDays };
}

for (const supplied of [true, false]) {
  const uninterrupted = city(supplied);
  const resumed = city(supplied);
  let restores = 0;
  for (let day = 1; day <= MAX_CALENDAR_DAY; day++) {
    uninterrupted.tickDay();
    resumed.tickDay();
    assert.deepEqual(economy(resumed), economy(uninterrupted), 'before restore, day ' + day);
    // 89 is coprime to the 30-day season. Include the early shortage and the last playable day.
    if (day !== 40 && day !== MAX_CALENDAR_DAY && day % 89 !== 0) continue;
    const json = JSON.stringify(serialize(resumed.getState()));
    resumed.replaceState(deserialize(JSON.parse(json)));
    restores++;
    assert.deepEqual(checkpoint(resumed), checkpoint(uninterrupted), 'after restore, day ' + day);
    if (!supplied && day === 40) assert(economy(resumed).laborGap > 0, 'insufficient staffing case not exercised');
  }
  const end = economy(resumed);
  assert.equal(end.day, MAX_CALENDAR_DAY);
  console.log(supplied ? 'supplied' : 'shortage', {
    day: end.day, restores, people: end.total, laborGap: end.laborGap, grain: end.stock.grain,
  });
}
