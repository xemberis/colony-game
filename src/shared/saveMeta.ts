/** 开局时的展示信息。旧档没有此项，读档时也不据此重复应用身份加成。 */
export interface Founding {
  countryName: string;
  identity: 'lord_minor' | 'exile_prince' | 'elected_leader';
}

export const VALID_COUNTRY_NAME = /^[一-鿿]{1,3}$/;

export function readFounding(value: unknown): Founding | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { countryName, identity } = value as Partial<Founding>;
  if (typeof countryName !== 'string' || !VALID_COUNTRY_NAME.test(countryName)) return undefined;
  if (identity !== 'lord_minor' && identity !== 'exile_prince' && identity !== 'elected_leader') return undefined;
  return { countryName, identity };
}

export interface SaveMeta {
  slot: string;
  savedAt: number;
  currentDay: number | null;
  countryName?: string;
  mode?: 'sandbox' | 'story';
  /** 主档缺失，备份存在但尚未校验。 */
  backupOnly?: true;
}

/** 槽位预览与当前局共用相同口径，不复制地图，也不把存档正文交给列表。 */
export interface SaveProgress {
  countryName?: string;
  identity?: Founding['identity'];
  mode: 'sandbox' | 'story';
  currentDay: number;
  people: number;
  grain: number;
  /** 仅用于选择存档时的提示，不随游戏状态写回。 */
  usedTownCopy?: true;
}

export function summarizeSave(state: {
  founding?: Founding; mode: SaveProgress['mode']; currentDay: number;
  resources: { people?: number; grain?: number };
}): SaveProgress {
  return {
    ...readFounding(state.founding), mode: state.mode, currentDay: Math.floor(state.currentDay),
    people: state.resources.people ?? 0, grain: state.resources.grain ?? 0,
  };
}

export type SaveGeneration = { savedAt: number } & (
  | { status: 'ready'; hash: string; progress: SaveProgress }
  | { status: 'damaged' | 'unreadable' | 'newer' }
);

export type SaveSource = 'primary' | 'backup';
export interface SaveSlotPreview {
  primary: SaveGeneration | null;
  backup: SaveGeneration | null;
  /** 包含主档和备份的内容摘要。任一文件无法完整读取或来自更高版本时禁止覆盖。 */
  revision: string | null;
}

export type SaveWriteResult = boolean | 'changed';
