#!/usr/bin/env node
/**
 * 薄转发壳（2026-12-18）：比对逻辑已经收进 scripts/spec-gate.mjs，管家与守护两份 spec 共用一套，
 * 不复制第二份逻辑（复制粘贴闸也会拦）。这里保留原命令名，因为 pre-commit、verify 与
 * scripts/test-butler-spec.mjs 都在按这个名字调；换成直连 spec-gate 会把这三处一起改，没必要。
 *
 * 参数照旧：--butler <file> 等价于 spec-gate 的 --source <file>（负向测试用）。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = ['scripts/spec-gate.mjs', '--spec', path.join(ROOT, 'docs', 'butler-checks.spec.json')];
const pass = [];
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--butler') { pass.push('--source', process.argv[++i]); continue; }
  if (a === '--spec') { ++i; continue; } // 只跑管家这份，外部传的 spec 忽略
  pass.push(a);
}
const r = spawnSync(process.execPath, [...args, ...pass], { cwd: ROOT, stdio: 'inherit' });
process.exitCode = r.status === null ? 1 : r.status;