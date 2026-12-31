/**
 * A4 双字面量对账（c930-26 遗留承继；设计稿=docs/insights/colony-migration-deserialize-dualwrite-design-20260924.md §A4）
 *
 * 不变量：serialize() 的 state 保存键集 ＝ deserialize() 的 gameState 恢复键集 − 豁免清单。
 * 2027-01-01：用语法树纳入条件 spread（founding、功业波数、populationTrend）及后置恢复；未知 spread 拒绝穷举。
 * 目的：任何 GameState 非运行时键进存档面（serialize）却漏兜底面（deserialize）⇒ 旧档 undefined
 * 事故形态（设计稿 §A4 原话），当场红。
 *
 * 豁免清单（**禁止静默扩容**，新豁免必须注来历）：
 *   paused —— deserialize 侧的运行时初值、不在 serialize 的 state 面
 *   （c927-22 设计稿 §二 census 原判；paused 由 GameScene 每帧写、不落盘）。
 *   c1023-14：lastTickTimestamp 死字段删除（全仓无写入者，serialize 本就不落盘）——
 *   豁免清单随笔收窄为 1 键（历史双键豁免自此退役）。
 *
 * 计数漂移注：设计稿 §A4 记「现值 49/51」（9/24 快照：deserialize 非运行时 49 / serialize 51）；
 * 本班现取 serialize=58、deserialize=59（−1 豁免＝58 非运行时；v12 聚落 +2，v13 商路 +1）⇒ 两面非运行时键集**相等**，
 * 较设计稿时代 deserialize 侧 +1（9/24 后新字段两侧同步进、lastTickTimestamp 出清），对账不变量成立。
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as ts from 'typescript';

const SAVELOAD_PATH = resolve(__dirname, '../../src/renderer/state/saveLoad.ts');

/** 豁免清单（运行时键；来历见文件头注，扩容须注来历）。c1023-14：lastTickTimestamp 出列。 */
const EXEMPT_RUNTIME_KEYS = ['paused'] as const;

/** 设计稿时代计数（9/24 快照，漂移说明用；现值断言在用例内）。 */
const DESIGN_SNAPSHOT = { serialize: 51, deserializeNonRuntime: 49 } as const;

/** Read property names, including optional object spreads. Unknown spreads fail closed. */
function extractTopLevelKeys(src: string, fnAnchor: string, blockAnchor: string): string[] {
  const file = ts.createSourceFile('saveLoad.ts', src, ts.ScriptTarget.Latest, true);
  const functionName = fnAnchor.replace('export function ', '');
  const fn = file.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === functionName);
  expect(fn, `锚点 ${fnAnchor} 应在盘`).toBeDefined();
  let object: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (blockAnchor === 'state: {' && ts.isPropertyAssignment(node)
      && ts.isIdentifier(node.name) && node.name.text === 'state'
      && ts.isObjectLiteralExpression(node.initializer)) object = node.initializer;
    if (blockAnchor === 'const gameState: GameState = {' && ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name) && node.name.text === 'gameState'
      && node.initializer && ts.isObjectLiteralExpression(node.initializer)) object = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(fn!);
  expect(object, `块锚点 ${blockAnchor} 应在 ${fnAnchor} 之后`).toBeDefined();
  const keys = (node: ts.Expression): string[] => {
    if (ts.isParenthesizedExpression(node)) return keys(node.expression);
    if (ts.isConditionalExpression(node)) return [...keys(node.whenTrue), ...keys(node.whenFalse)];
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return keys(node.right);
    if (!ts.isObjectLiteralExpression(node)) throw new Error(`无法穷举的存档 spread: ${node.getText(file)}`);
    return node.properties.flatMap(property => {
      if (ts.isSpreadAssignment(property)) return keys(property.expression);
      if ((ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
        && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) return [property.name.text];
      throw new Error(`无法穷举的存档属性: ${property.getText(file)}`);
    });
  };
  const result = keys(object!);
  // Some optional historical fields are restored after the initial object has been validated.
  if (blockAnchor === 'const gameState: GameState = {') {
    const collectWrites = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isPropertyAccessExpression(node.left) && ts.isIdentifier(node.left.expression)
        && node.left.expression.text === 'gameState' && !result.includes(node.left.name.text)) {
        result.push(node.left.name.text);
      }
      ts.forEachChild(node, collectWrites);
    };
    collectWrites(fn!);
  }
  return result;
}

function loadLiterals(src: string) {
  return {
    serializeKeys: extractTopLevelKeys(src, 'export function serialize', 'state: {'),
    deserializeKeys: extractTopLevelKeys(src, 'export function deserialize', 'const gameState: GameState = {'),
  };
}

describe('A4 双字面量对账（serialize state ↔ deserialize gameState）', () => {
  const src = readFileSync(SAVELOAD_PATH, 'utf8');
  const { serializeKeys, deserializeKeys } = loadLiterals(src);

  it('含条件保存及后置恢复共 58 个保存键、59 个恢复键', () => {
    expect(serializeKeys).toHaveLength(58);
    expect(deserializeKeys).toHaveLength(59);
    expect(DESIGN_SNAPSHOT.serialize).toBe(51); // 设计稿快照为 9/24 时点；现值 52＝c1007-30 字段迁移 +1（漂移注）
  });

  it('A4 核心不变量：deserialize − 豁免清单 ＝ serialize 键集（集合相等）', () => {
    const nonRuntime = new Set(deserializeKeys.filter((k) => !EXEMPT_RUNTIME_KEYS.includes(k as never)));
    const serSet = new Set(serializeKeys);
    const onlyInSerialize = [...serSet].filter((k) => !nonRuntime.has(k));
    const onlyInDeserialize = [...nonRuntime].filter((k) => !serSet.has(k));
    expect({ onlyInSerialize, onlyInDeserialize }).toEqual({ onlyInSerialize: [], onlyInDeserialize: [] });
  });

  it('豁免清单键确在 deserialize 侧（运行时初值面）且不在 serialize 面（豁免语义自证）', () => {
    for (const k of EXEMPT_RUNTIME_KEYS) {
      expect(deserializeKeys, k).toContain(k);
      expect(serializeKeys, k).not.toContain(k);
    }
  });

  it('两字面量键名零重复（同键写两次会让对账失真）', () => {
    const dup = (arr: string[]) => arr.filter((k, i) => arr.indexOf(k) !== i);
    expect(dup(serializeKeys)).toEqual([]);
    expect(dup(deserializeKeys)).toEqual([]);
  });

  it('条件保存字段漏写或改名仍会被核心不变量抓住', () => {
    const field = '...(state.endgameWavesSurvived ? { endgameWavesSurvived: state.endgameWavesSurvived } : {}),';
    expect(src).toContain(field);
    const dropped = loadLiterals(src.replace(field, ''));
    expect(dropped.deserializeKeys.filter(k => k !== 'paused' && !dropped.serializeKeys.includes(k)))
      .toEqual(['endgameWavesSurvived']);
    const renamed = loadLiterals(src.replace('endgameWavesSurvived: state.endgameWavesSurvived', 'wavesTypo: state.endgameWavesSurvived'));
    expect(renamed.serializeKeys).toContain('wavesTypo');
    expect(renamed.deserializeKeys.filter(k => k !== 'paused' && !renamed.serializeKeys.includes(k)))
      .toEqual(['endgameWavesSurvived']);
    const trendDropped = loadLiterals(src.replace('gameState.populationTrend = {', 'gameState.trendTypo = {'));
    expect(trendDropped.serializeKeys.filter(k => !trendDropped.deserializeKeys.includes(k))).toEqual(['populationTrend']);
    expect(() => loadLiterals(src.replace(field, '...unknownState,'))).toThrow('无法穷举的存档 spread');
  });

  it('变异自证：serialize 键名改写 ⇒ 不变量当场红（内存副本，零触盘）', () => {
    const mutated = src.replace('resources: state.resources,', 'resourcesX: state.resources,');
    expect(mutated).not.toBe(src); // 变异确实生效
    const m = loadLiterals(mutated);
    const nonRuntime = new Set(m.deserializeKeys.filter((k) => !EXEMPT_RUNTIME_KEYS.includes(k as never)));
    const serSet = new Set(m.serializeKeys);
    expect([...serSet].filter((k) => !nonRuntime.has(k))).toEqual(['resourcesX']); // 改名后原键在 serialize 侧失踪=红名现场
  });
});
