import type { GameStore } from './gameStore';
import type { BuildingDef } from '../data/schema';
import { canPlace, canPlaceFootprint } from './placementSystem';
import type { PlacementResult } from './placementSystem';

/**
 * BuildMode：UI 层"选中建筑 → 点击地块放置"状态机。
 *
 * 设计：
 *   - 放置、拆除、移建三种工具互斥；放置可切换为蓝图
 *   - 不持有 hover 位置（hover 是 GameScene 的 pointer 实时计算结果，不在状态里）
 *   - 不直接操作 graphics — 暴露纯逻辑 API，订阅者（GameScene/UIScene）自己重画
 *   - 事件驱动：选中变化 / 取消都通过 EventEmitter 广播，UI 多处可订阅
 *
 * 存活范围：随 game 生命周期。GameScene reload 不丢状态（用户中途切换地图没必要清空选中）。
 */


export type BuildModeListener = (def: BuildingDef | null) => void;

/**
 * 试探性放置检查（不会真放置，仅用于 hover 预览的 valid/invalid）。
 *
 * 真正的轻量 wrapper：调用 store 的 zero/shallow-copy getter，无 structuredClone 开销，
 * 可以在 pointermove 60Hz 热路径上每帧安全调用。
 *
 * 返回 PlacementResult：
 *   - { ok: true } → hover 显绿框
 *   - { ok: false, reason } → hover 显红框 + tooltip 用 reason 显示原因
 */
export function checkBuildAt(
  store: GameStore,
  def: BuildingDef,
  gridX: number,
  gridY: number,
  blueprint = false,
): PlacementResult {
  const map = store.getWorldMap();
  const dim = map.getDimensions();
  if (blueprint) return canPlaceFootprint(store.getBuildings(), def, gridX, gridY, dim, map);
  // canPlace 内部对 NaN/Infinity 已有 isOutOfBounds 防御
  const placement = canPlace(
    store.getConstructionResources(),
    store.getBuildings(),
    def,
    gridX,
    gridY,
    { width: dim.width, height: dim.height },
    map,
  );
  if (!placement.ok) return placement;
  return store.hasLaborForPlacement(def.cost.people ?? 0)
    ? placement
    : { ok: false, reason: 'insufficient_labor' };
}

type BuildTool =
  | { kind: 'place'; def: BuildingDef | null; blueprint: boolean }
  | { kind: 'demolish' }
  | { kind: 'road_dirt' | 'road_stone' | 'road_erase'; type: 0 | 1 | 2 }
  | { kind: 'relocate'; index: number | null };

export class BuildMode {
  private tool: BuildTool = { kind: 'place', def: null, blueprint: false };
  private continuous = false;
  private listeners: Set<BuildModeListener> = new Set();

  getRoadType(): 0 | 1 | 2 | null {
    return 'type' in this.tool ? this.tool.type : null;
  }

  isRoad(): boolean { return this.getRoadType() !== null; }

  enterRoad(type: 1 | 2): void { this.setRoadTool(type); }

  enterEraseRoad(): void { this.setRoadTool(0); }

  private setRoadTool(type: 0 | 1 | 2): void {
    if (this.getRoadType() === type) return;
    this.tool = { kind: type === 0 ? 'road_erase' : type === 1 ? 'road_dirt' : 'road_stone', type };
    this.continuous = false;
    this.emit();
  }

  getSelected(): BuildingDef | null {
    return this.tool.kind === 'place' ? this.tool.def : null;
  }

  isBlueprint(): boolean {
    return this.tool.kind === 'place' && this.tool.blueprint;
  }

  /** 可先选蓝图再选建筑，也可切换当前选中建筑的放置方式。 */
  setBlueprint(enabled: boolean): void {
    if (this.isBlueprint() === enabled) return;
    this.tool = { kind: 'place', def: this.getSelected(), blueprint: enabled };
    this.emit();
  }

  isDemolish(): boolean {
    return this.tool.kind === 'demolish';
  }

  enterDemolish(): void {
    if (this.isDemolish()) return;
    this.tool = { kind: 'demolish' };
    this.continuous = false;
    this.emit();
  }

  getRelocateIndex(): number | null {
    return this.tool.kind === 'relocate' ? this.tool.index : null;
  }

  isRelocating(): boolean {
    return this.tool.kind === 'relocate';
  }

  enterRelocate(index: number | null = null): void {
    if (index !== null && (!Number.isSafeInteger(index) || index < 0)) return;
    if (this.isRelocating() && this.getRelocateIndex() === index) return;
    this.tool = { kind: 'relocate', index };
    this.continuous = false;
    this.emit();
  }

  isContinuous(): boolean {
    return this.continuous;
  }

  setContinuous(enabled: boolean): void {
    if (this.tool.kind !== 'place' || this.continuous === enabled) return;
    this.continuous = enabled;
    this.emit();
  }

  select(def: BuildingDef): void {
    if (this.getSelected() === def) return;
    this.tool = { kind: 'place', def, blueprint: this.isBlueprint() };
    this.emit();
  }

  cancel(): void {
    if (!this.isActive() && !this.continuous && !this.isBlueprint()) return;
    this.tool = { kind: 'place', def: null, blueprint: false };
    this.continuous = false;
    this.emit();
  }

  isActive(): boolean {
    return this.tool.kind !== 'place' || this.tool.def !== null;
  }

  /** 订阅 selected 变化。返回 unsubscribe。 */
  onChange(fn: BuildModeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    // 复制集合再迭代，防御 listener 在回调内 unsubscribe 导致迭代错乱
    for (const fn of [...this.listeners]) {
      try {
        fn(this.getSelected());
      } catch (err) {
        console.error('[BuildMode] listener threw:', err);
      }
    }
  }
}
