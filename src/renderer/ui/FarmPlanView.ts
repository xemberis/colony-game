import type Phaser from 'phaser';
import { getBuildingDef } from '../data/buildingRegistry';
import type { BuildingDef } from '../data/schema';
import type { GameStore } from '../state/gameStore';
import { formatRate } from '../state/productionSystem';
import { COLORS_HEX, FONTS } from '../../shared/palette';

const FARM = getBuildingDef('bld_farm')!;
const signed = (n: number) => (n > 0 ? '+' : '') + formatRate(n);
const runway = (days: number | null) => days === null ? '收支持平或有余'
  : days <= 0 ? '已见底' : `约 ${days} 日见底`;

/** 国计的只读试算页。由父面板统一刷新和销毁，只有“选址”会改变建造工具。 */
export class FarmPlanView {
  private readonly group: Phaser.GameObjects.Container;
  private readonly line: Phaser.GameObjects.Text[] = [];
  private readonly decrease: Phaser.GameObjects.Text;
  private readonly increase: Phaser.GameObjects.Text;
  private readonly build: Phaser.GameObjects.Text;
  private requested?: number;
  private count = 0;
  private active = false;

  constructor(scene: Phaser.Scene, parent: Phaser.GameObjects.Container, private readonly store: GameStore,
    private readonly select?: (def: BuildingDef) => void) {
    this.group = scene.add.container(0, 0);
    parent.add(this.group);
    // 高度以最小支持视口为准，试算与实账分区显示。
    for (const y of [0, 34, 64, 112, 143, 187, 273, 301, 340, 430, 455]) {
      const heading = y === 0 || y === 187 || y === 340;
      const text = scene.add.text(0, y, '', {
        ...(heading ? FONTS.body : FONTS.small), color: heading ? COLORS_HEX.GOLD : COLORS_HEX.PAPER,
      });
      this.line.push(text);
      this.group.add(text);
    }
    const button = (x: number, y: number, label: string, action: () => void) => {
      const text = scene.add.text(x, y, label, {
        ...FONTS.body, color: COLORS_HEX.PAPER, backgroundColor: COLORS_HEX.WOOD_LIGHT, padding: { x: 12, y: 6 },
      }).setInteractive({ useHandCursor: true });
      text.on('pointerdown', (_p: unknown, _x: number, _y: number, e?: Phaser.Types.Input.EventData) => {
        e?.stopPropagation();
        if (this.active) action();
      });
      this.group.add(text);
      return text;
    };
    this.decrease = button(0, 220, '− 1 块', () => { this.requested = Math.max(0, this.count - 1); this.show(); });
    this.increase = button(96, 220, '+ 1 块', () => { this.requested = this.count + 1; this.show(); });
    button(196, 220, '按缺口重算', () => { this.reset(); this.show(); });
    this.build = button(0, 376, '选址建农田', () => {
      // 弹窗不暂停游戏。按钮按下时再次验证单块成本，仍由地图确认、扣费。
      const plan = this.store.getFarmPlan(1);
      if (!this.count || !this.select || plan.missingWood || plan.missingLabor ||
          this.store.getBuildingUnlockInfo(FARM).state !== 'buildable') {
        this.show();
        return;
      }
      this.select(FARM);
    });
  }

  layout(x: number, y: number): void { this.group.setPosition(x, y); }
  reset(): void { this.requested = undefined; }
  hide(): void { this.active = false; this.group.setVisible(false); }

  show(): void {
    this.group.setVisible(true);
    this.active = true;
    const p = this.store.getFarmPlan(this.requested);
    this.count = p.count;
    this.decrease.setAlpha(p.count ? 1 : .45);
    const needs = p.needs.unmet.length ? '尚缺' + p.needs.unmet.join('、') : '需求已满足';
    const suggestion = p.needed === null ? '当前产量不足，先恢复生产'
      : p.needed ? `按现有缺口约需 ${p.needed} 块` : '当前无需补田';
    const gaps: string[] = [];
    if (p.missingWood) gaps.push(`木 ${p.missingWood}`);
    if (p.missingLabor) gaps.push(`闲置劳力 ${p.missingLabor}`);
    const unlock = this.store.getBuildingUnlockInfo(FARM);
    const affordable = p.availableWood >= (FARM.cost.wood ?? 0) && p.idleLabor >= (FARM.cost.people ?? 0);
    const canStart = this.select && p.count > 0 && affordable && unlock.state === 'buildable';
    const rows = [
      `存粮 ${formatRate(p.stock)}　每日净变 ${signed(p.net)}　${runway(p.daysLeft)}`,
      `日产 ${formatRate(p.produced)}　居民口粮 ${formatRate(p.charge)}　建筑用粮 ${formatRate(p.workshops)}`,
      this.store.getActiveSettlementId() === 'capital' ? '居民口粮在王都按整粮扣除。建筑产耗的小数结转到次日。'
        : '本邑只计本地产耗。居民口粮由王都承担。',
      `已开工 ${p.pending} 块田，全部建成后每日净变 ${signed(p.settledNet)}。未开工蓝图不计。`,
      `普通田约产 ${formatRate(p.output)} 粮/日　农户出力 ${Math.round(p.needs.factor * 100)}%（${needs}）`,
      `再建 ${p.count} 块田　${suggestion}`,
      `共需木 ${p.wood}，占劳 ${p.labor}　可用木 ${p.availableWood}，闲置劳力 ${p.idleLabor}`,
      unlock.state !== 'buildable' ? unlock.reason : gaps.length ? '整批还缺 ' + gaps.join('、')
        : p.count ? '材料和劳力足够。请在地图上逐块确认选址。' : '试算没有新增用料。',
      `全部建成后每日净变约 ${signed(p.after)}　${runway(p.daysAfter)}`,
      '按当前人口、耗粮与库存估算。普通田按运输通畅、无地形与邻接加成算。',
      '实际产量随选址变化。试算不扣料，不含商路调拨、突发事件与施工等待。',
    ];
    rows.forEach((text, i) => this.line[i]!.setText(text));
    this.line[7]!.setColor(gaps.length ? COLORS_HEX.LACQUER_ALERT : COLORS_HEX.PAPER);
    this.line[8]!.setColor(p.after < -1e-9 ? COLORS_HEX.LACQUER_ALERT : COLORS_HEX.LACQUER_POSITIVE);
    this.build.setText(canStart ? '选址建农田　按住 Shift 可连建' : p.count ? '暂不能开工' : '增加数量后可选址');
    if (canStart) this.build.setInteractive({ useHandCursor: true }).setAlpha(1);
    else this.build.disableInteractive().setAlpha(.6);
  }
}
