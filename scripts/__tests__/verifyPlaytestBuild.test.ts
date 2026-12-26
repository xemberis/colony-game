import { afterEach, expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../verify-playtest-build.mjs', import.meta.url));
const roots: string[] = [];

function fixtures(a: string, b: string) {
  const root = mkdtempSync(join(tmpdir(), 'colony-build-test-'));
  roots.push(root);
  const tested = join(root, '已测试 0.10.0.exe');
  const outgoing = join(root, '发给朋友.exe');
  writeFileSync(tested, a);
  writeFileSync(outgoing, b);
  return { tested, outgoing };
}

function run(...paths: string[]) {
  return spawnSync(process.execPath, [script, ...paths], { encoding: 'utf8' });
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    unlinkSync(join(root, '已测试 0.10.0.exe'));
    unlinkSync(join(root, '发给朋友.exe'));
    rmdirSync(root);
  }
});

test('accepts a renamed copy of identical bytes and reports the hash', () => {
  const { tested, outgoing } = fixtures('build A', 'build A');
  const received = run(tested, outgoing);
  expect(received.status).toBe(0);
  expect(received.stdout).toContain('两份文件一致');
  expect(received.stdout.match(/[0-9a-f]{64}/g)).toHaveLength(2);
});

test('rejects different builds even if their byte lengths match', () => {
  const { tested, outgoing } = fixtures('build A', 'build B');
  const received = run(tested, outgoing);
  expect(received.status).toBe(1);
  expect(received.stderr).toContain('并非同一个构建');
});

test('fails clearly when a candidate file is missing', () => {
  const { tested, outgoing } = fixtures('build A', 'build A');
  const received = run(tested, outgoing + '.exe');
  expect(received.status).toBe(2);
  expect(received.stderr).toContain('ENOENT');
});
