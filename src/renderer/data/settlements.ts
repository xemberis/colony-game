import type { WorldMap } from './mapSchema';
import type { BuildingInstance } from './schema';
import type { ResourceBag } from './resourceRegistry';

export type SettlementId = 'capital' | 'mining_town' | 'jiangnan_town';
export type SettlementBiome = 'heartland' | 'mining' | 'jiangnan';

export interface SettlementState {
  id: SettlementId;
  name: string;
  biome: SettlementBiome;
  unlocked: boolean;
  worldMap: WorldMap;
  buildings: BuildingInstance[];
  localStockpile: ResourceBag;
  productionCarry: ResourceBag;
  populationCarry?: number;
}

export interface SettlementDef {
  id: SettlementId;
  name: string;
  biome: SettlementBiome;
  biomeName: string;
  grade: number;
  productionMul: Readonly<ResourceBag>;
}

export const SETTLEMENT_DEFS: Readonly<Record<SettlementId, SettlementDef>> = {
  capital: {
    id: 'capital', name: '王都', biome: 'heartland', biomeName: '中原沃土', grade: 0,
    // Keep the established single-city economy (720-day sandbox baseline).
    productionMul: {},
  },
  mining_town: {
    id: 'mining_town', name: '山野矿邑', biome: 'mining', biomeName: '铜锡之乡', grade: 2,
    productionMul: { tin: 1.6, stone: 1.6, bronze: 1.6, grain: 0.65 },
  },
  jiangnan_town: {
    id: 'jiangnan_town', name: '江南桑渔邑', biome: 'jiangnan', biomeName: '水乡沃野', grade: 3,
    productionMul: { hemp: 1.6, cloth: 1.6, grain: 1.6, tin: 0.5, stone: 0.5 },
  },
};
