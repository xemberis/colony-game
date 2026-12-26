/**
 * 供应链提示（P1 信息可视化 · 需求因果链）——纯函数、无副作用。
 *
 * 玩家看到「布 -3/日」后该知道怎么办：找哪些建筑产布、它现在能不能建、
 * 还差什么（国格/国策）。给 ProductionPanel 的补阙区提供数据。
 */

import type { BuildingDef, BuildingInstance } from '../data/schema';
import type { BuildingProductionDetail } from './productionSystem';
import { RESOURCE_IDS } from '../data/resourceRegistry';
import type { ResourceId } from '../data/resourceRegistry';

/** 产某资源的一栋建筑。 */
export interface ProducerEntry {
  defId: string;
  name: string;
  /** 单栋日产（取该资源的第一条 output，供「建几栋」的直觉） */
  perDay: number;
}

/**
 * 找出所有产出指定资源的建筑（按单栋日产降序，大产者优先推荐）。
 */
export function producersFor(resource: ResourceId, defs: readonly BuildingDef[]): ProducerEntry[] {
  const out: ProducerEntry[] = [];
  for (const d of defs) {
    const hit = d.output.find(o => o.resource === resource);
    if (!hit) continue;
    out.push({ defId: d.id, name: d.name, perDay: hit.perDay });
  }
  out.sort((a, b) => b.perDay - a.perDay);
  return out;
}


export interface ChainInput {
  resource: ResourceId;
  upstreamCount: number;
  produced: number;
  demand: number;
  /** Shared upstream output must cover all working consumers, not each chain separately. */
  totalDemand: number;
  satisfaction: number;
  suggested: (ProducerEntry & { count: number }) | null;
}
export interface SupplyChainRow {
  defId: string;
  name: string;
  downstreamCount: number;
  inputs: ChainInput[];
  satisfaction: number;
  /** Actual current input supply, including stock reserves, from the production forecast. */
  currentSupplyRatio: number;
}

/** Read-only daily flow view. Stock reserves do not disguise a structural daily deficit.
 * Demand uses full recipes, even when actual production has stopped for lack of inputs.
 * A new building's output is a base-rate estimate; terrain and placement may change it.
 */
export function supplyChainRatios(
  buildings: readonly BuildingInstance[],
  defs: readonly BuildingDef[],
  forecast: readonly BuildingProductionDetail[],
  canBuild: (def: BuildingDef) => boolean = () => true,
): SupplyChainRow[] {
  const lookup = new Map(defs.map(d => [d.id, d]));
  const active = buildings.flatMap((b, i) => {
    const d = b.status === 'working' ? lookup.get(b.defId) : undefined;
    return d ? [{ def: d, index: i }] : [];
  });
  const targets = new Set<ResourceId>(['cloth', 'charcoal', 'bronze', 'rite', 'wine']);
  return defs.filter(d => d.consumes && (d.id === 'bld_pottery_kiln' || d.output.some(o => targets.has(o.resource))))
    .map(d => {
      const downstream = active.filter(b => b.def.id === d.id);
      const downstreamCount = downstream.length;
      const inputs = RESOURCE_IDS.filter(resource => (d.consumes?.[resource] ?? 0) > 0)
        .map((resource): ChainInput => {
          const amount = d.consumes![resource]!;
          const upstream = active.filter(b => b.def.output.some(o => o.resource === resource));
          const produced = upstream.reduce((n, b) => n + (forecast[b.index]?.actualOutput[resource] ?? 0), 0);
          const totalDemand = active.reduce((n, b) => n + (b.def.consumes?.[resource] ?? 0), 0);
          const shortage = Math.max(0, totalDemand - produced);
          const producers = producersFor(resource, defs).filter(p => p.perDay > 0);
          const producer = producers.find(p => canBuild(lookup.get(p.defId)!)) ?? producers[0];
          return {
            resource, upstreamCount: upstream.length, produced, demand: amount * downstreamCount, totalDemand,
            satisfaction: totalDemand > 0 ? Math.min(1, produced / totalDemand) : 1,
            suggested: downstreamCount > 0 && shortage > 1e-9 && producer ? { ...producer, count: Math.ceil((shortage - 1e-9) / producer.perDay) } : null,
          };
        });
      return { defId: d.id, name: d.name, downstreamCount, inputs,
        currentSupplyRatio: downstreamCount > 0 ? downstream.reduce((sum, b) => sum + (forecast[b.index]?.inputSupplyRatio ?? 0), 0) / downstreamCount : 1,
        satisfaction: downstreamCount > 0 ? Math.min(1, ...inputs.map(i => i.satisfaction)) : 1 };
    });
}
