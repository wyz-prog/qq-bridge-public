// 验证 A 方案的两条提示不重复：老大软化提示只管冲突，不再说「软一点」；
// 而最深档语气负责「软/完全松弛」。两者职责分开。
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { buildIntimacyToneLine, resolveIntimacyEmotionConfig } from '../src/intimacy-emotion-lib.js';
import { bridgeSource, cutFunction } from './lib/bridge-source.mjs';

// eslint-disable-next-line no-unused-vars
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = bridgeSource();
// 2026-12-27：老写法是「从 2 空格缩进的定义行起、到下一个 \n  function 止」。
// bridgeSource() 是把全部 src 模块拼成一个串，函数搬进 src/bridge-build-soft-for-owner-line.js
// 之后这个结束锚会一路吃穿文件边界，把下一个文件的 `export function …` 也切进来，
// vm 里直接 Illegal return statement（不是锚点漂移提示，是个看不懂的语法错）。
// 改用花括号配对切完整函数体：搬到哪都跟着走，切不完整就报 null。
const fnSrc = cutFunction(src, 'buildSoftForOwnerLine');
if (!fnSrc || !/function buildSoftForOwnerLine\s*\(key,\s*st\)/.test(fnSrc)) {
  console.error('切取 buildSoftForOwnerLine 失败，锚点漂移（应在 src/bridge-build-soft-for-owner-line.js 的 key, st 版）');
  process.exit(1);
}

let pass = 0;
const check = (name, cond) => { assert.ok(cond, name); pass++; console.log('✓ ' + name); };

function run(ownerQQ, lastAgo) {
  const key = 'private:<qq-id>';
  const st = { recentMessages: [{ isSelf: false, time: Date.now() - lastAgo }] };
  const ctx = vm.createContext({
    cfg: { ownerQQ },
    Date,
    log: () => {},
    st
  });
  vm.runInContext(fnSrc + '\nglobalThis.__line = buildSoftForOwnerLine("' + key + '", st);', ctx);
  return { ctx, st, key };
}

// 老大 + 30 分钟内互动 → 注入冲突提示
const { ctx } = run('<qq-id>', 1000);
const soft = ctx.__line;
check('老大会话注入提示', !!soft && soft.length > 0);
check('不再说「软一点」（避免与交心档重复）', !soft.includes('软一点'));
check('保留冲突保护「别追打」', soft.includes('别追打'));
check('保留「关系比输赢重要」', soft.includes('关系比输赢重要'));

// 非老大会话 → 不注入
const other = run('999999', 1000);
check('非老大会话不注入', other.ctx.__line === '');

// 超时未互动 → 不注入
const stale = run('<qq-id>', 31 * 60 * 1000);
check('30 分钟无互动不注入', !stale.ctx.__line);

// 交心档语气自己负责「软」
const tone = buildIntimacyToneLine(90, { owner: true }, resolveIntimacyEmotionConfig({ socialV2: {} }));
check('老大最深档语气含「松弛」', tone.includes('松弛'));
check('老大最深档语气含「完全松弛」', tone.includes('完全松弛'));

console.log('A 方案提示分工验证：全部通过（' + pass + ' 项）');
