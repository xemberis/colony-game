import type Phaser from 'phaser';
import { RESOURCE_LABEL } from '../data/resourceRegistry';
import { SETTLEMENT_DEFS } from '../data/settlements';
import type { GameStore } from '../state/gameStore';
import { WAREHOUSE_GOODS, type WarehouseCell } from '../state/warehouseLedger';
import { COLORS_HEX, FONTS } from './palette';
import { bindPanelClick } from './panelClick';

const TOWNS = Object.values(SETTLEMENT_DEFS);
const MODES = ['库存', '余仓', '在途'] as const;
type Mode = typeof MODES[number];

// Phaser redraws the canvas and uploads the text texture on every setColor.
function paint(label: Phaser.GameObjects.Text, text: string, color: string): void {
  if (label.text !== text) label.setText(text);
  if (label.style?.color !== color) label.setColor(color);
}

function quantity(n: number): string {
  // 9999 - 9998.95 is a hair below 0.05. Ignore subtraction noise for
  // hundredths without ever rounding a partial crate up to a whole one.
  const cents = Math.round(n * 100) / 100;
  if (Math.abs(n - cents) < 1e-10 && Math.floor(cents) === Math.floor(n)) n = cents;
  if (n > 0 && n < 0.01) return '<0.01';
  if (n === cents) return String(n);
  return String(Math.floor(n * 100) / 100);
}

function cellLabel(cell: WarehouseCell, mode: Mode): string {
  if (mode === '库存') return quantity(cell.stock) + (cell.room < 0 ? ' 超储' : cell.room === 0 ? ' 满' : '');
  if (mode === '余仓') return cell.room < 0 ? '超储 ' + quantity(-cell.room) : quantity(cell.room);
  if (!cell.incoming && !cell.paused) return '—';
  return `${cell.incoming} / ${cell.paused}${cell.shortfall ? ' 缺' + cell.shortfall : ''}`;
}

/** A read-only comparison. Opening or changing a column never switches the active map. */
export class WarehouseView {
  private readonly root: Phaser.GameObjects.Container;
  private readonly buttons: Phaser.GameObjects.Text[];
  private readonly national: Phaser.GameObjects.Text;
  private readonly columns: Phaser.GameObjects.Text[];
  private readonly rows: Phaser.GameObjects.Text[][];
  private readonly note: Phaser.GameObjects.Text;
  private readonly advice: Phaser.GameObjects.Text;
  private readonly routes?: Phaser.GameObjects.Text;
  private mode: Mode = '库存';
  private readonly cancelPress?: () => void;

  constructor(scene: Phaser.Scene, parent: Phaser.GameObjects.Container, private readonly store: GameStore,
    onRoutes?: () => void) {
    this.root = scene.add.container(0, 0).setVisible(false);
    parent.add(this.root);
    const label = (x: number, y: number, value = '', originX = 0, action = false) => {
      const item = scene.add.text(x, y, value, {
        ...FONTS.small, color: COLORS_HEX.PAPER,
        ...(action ? { backgroundColor: '#5D4037', padding: { x: 12, y: 7 } } : {}),
      } as Phaser.Types.GameObjects.Text.TextStyle).setOrigin(originX, 0);
      this.root.add(item);
      if (action) item.setInteractive({ useHandCursor: true });
      return item;
    };
    this.buttons = MODES.map((mode, i) => {
      const tab = label(i * 86, 0, mode, 0, true);
      tab.on('pointerdown', (_p: unknown, _x: number, _y: number, e?: Phaser.Types.Input.EventData) => {
        e?.stopPropagation();
        if (this.root.visible && this.mode !== mode) {
          this.mode = mode;
          this.show();
        }
      });
      return tab;
    });
    this.national = label(566, 7, '', 1);
    label(8, 52, '物资').setColor(COLORS_HEX.LACQUER_LABEL);
    const center = (index: number) => 144 + index * 168;
    this.columns = TOWNS.map((_, i) => label(center(i), 52, '', 0.5));
    const stripes = scene.add.graphics().fillStyle(0x5D4037, 0.38);
    this.root.add(stripes);
    this.rows = WAREHOUSE_GOODS.map((id, index) => {
      const y = 84 + index * 29;
      if (index % 2 === 0) stripes.fillRect(0, y - 5, 570, 28);
      label(8, y, RESOURCE_LABEL[id]);
      return TOWNS.map((_, i) => label(center(i), y, '', 0.5));
    });
    this.note = label(4, 412).setColor(COLORS_HEX.LACQUER_MUTED);
    this.advice = label(4, 440);
    if (onRoutes) {
      this.routes = label(566, 468, '查看漕运 ›', 1, true);
      this.cancelPress = bindPanelClick(this.routes, () => {
        if (this.root.visible && this.routes?.visible) onRoutes();
      });
    }
  }

  layout(x: number, y: number): void { this.root.setPosition(x, y); }
  hide(): void { this.cancelPress?.(); this.root.setVisible(false); }
  reset(): void { this.mode = '库存'; this.cancelPress?.(); }

  show(): void {
    this.root.setVisible(true);
    const ledger = this.store.getWarehouseLedger();
    const active = this.store.getActiveSettlementId();
    const funds = this.store.getTreasuryResources();
    this.national.setText(`全国人口 ${funds.people ?? 0}　名望 ${funds.influence ?? 0}`);
    this.buttons.forEach((tab, i) => {
      const selected = this.mode === MODES[i];
      paint(tab, (selected ? '✓ ' : '') + MODES[i], selected ? COLORS_HEX.LACQUER_FOCUS : COLORS_HEX.PAPER);
    });
    let blocked = 0;
    let carrying = false;
    let first = '';
    TOWNS.forEach((town, i) => {
      const current = town.id === active;
      const goods = ledger.get(town.id);
      paint(this.columns[i]!, (current ? '◆ ' : '') + town.name + (goods ? '' : ' · 未开辟'),
        current ? COLORS_HEX.LACQUER_FOCUS : COLORS_HEX.LACQUER_LABEL);
      WAREHOUSE_GOODS.forEach((id, row) => {
        const cell = goods?.[id];
        if (cell?.incoming) carrying = true;
        const warn = cell && (this.mode === '在途' ? cell.shortfall > 0 : cell.room <= 0);
        paint(this.rows[row]![i]!, cell ? cellLabel(cell, this.mode) : '—',
          warn ? COLORS_HEX.LACQUER_ALERT : goods ? COLORS_HEX.PAPER : COLORS_HEX.LACQUER_MUTED);
        if (cell?.shortfall) {
          blocked++;
          first ||= `${town.name}收${RESOURCE_LABEL[id]}需再腾出 ${cell.shortfall} 仓位`;
        }
      });
    });
    this.note.setText(this.mode === '库存' ? '◆ 为当前城邑。物资分仓存放，库存不含在途货物。'
      : this.mode === '余仓' ? '各项单独计算余仓。超储物资仍可使用，商路按整件入仓。'
      : '按目的地列出 在运 / 已暂停，含待卸货物。「缺」表示还需腾出的仓位。');
    paint(this.advice, blocked ? `若在运货物现在到达，${first}${blocked > 1 ? '，共 ' + blocked + ' 项不足' : ''}。`
      : carrying ? '现有仓位能接收全部在运货物。暂停货物另计。'
      : ledger.size > 1 ? '当前没有正在运送的货物。暂停货物可在「在途」查看。' : '晋升邦国后开辟山野矿邑，可建立商路。',
      blocked ? COLORS_HEX.LACQUER_ALERT : COLORS_HEX.PAPER_DIM);
    this.routes?.setVisible(ledger.size > 1);
  }
}
