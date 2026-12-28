#!/usr/bin/env node
/**
 * C-2 情绪域外移判据：updateEmotionForMessage / buildEmotionLine 逐字节搬到
 * src/emotion-domain.js，bridge.js 原位只留薄包装。
 *
 * 判据设计（沿用 B-2/B-3）：
 *   · T1 新模块存在且导出工厂
 *   · T2 bridge.js 两处薄包装保留原名、只转调工厂
 *   · T3 函数体不再留在 bridge.js（去掉包装后正则不再命中逻辑锚点）
 *   · T4 逐字节指纹：模块内函数还原签名后 SHA256 与抽取前源码一致
 *   · T5 工厂 68 项依赖齐全，且没有把假依赖（a/k/t/v/m）带进去
 *   · T6 at/now 行为判据跟着实现走，仍然 5/5（修复不被外移吞掉）
 *   · T7 全量 node --check
 *
 * 用法：node scripts/test-slim-layer3-emotion.mjs （失败退出码 1）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = path.join(ROOT, 'src', 'bridge.js');
const modulePath = path.join(ROOT, 'src', 'emotion/emotion-domain.js');
const bridge = fs.readFileSync(bridgePath, 'utf8').replace(/\r\n/g, '\n');
const sha = (s) => createHash('sha256').update(s).digest('hex');

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + (e?.message ?? e)); fail++; }
}
function eq(a, b, label) { if (a !== b) throw new Error(`${label}: 期望 ${JSON.stringify(b)}，实得 ${JSON.stringify(a)}`); }

const FUNCS = ['updateEmotionForMessage', 'buildEmotionLine'];
const EXPECTED_MODULE_SHA = 'afc602e45b7027117453eac496e2d5da60a962fc24562135221d189d341912b7';
const ORIGINAL_BODY_SHA = {
  // 2026-12-11 C10：normLine 改读 impression-trait.visibleTraitTexts（traits 已对象化）。
  // 2026-12-16：C9/C10 落地（既`记忆情绪标签 / 印象带证据 / 经历召回`）改了 updateEmotionForMessage
  // 的打标段，指纹随之更新——这是有意改动，不是漂移；buildEmotionLine 未动、指纹保持原值。
  // 2026-12-28 #206：两函数内纯群/私聊前缀判断迁到 venueOf（isOwnerPrivateKey 身份点保留），
  // 模块指纹与两函数体指纹随之重算——有意改动，不是漂移。
  updateEmotionForMessage: 'e79d01a19ef3c7c7d16adc32c6a55892b1c60f9a1efb5c51e9dcaa54ed5d98e3',
  buildEmotionLine: '29ca16cfd802da26537c6bb66c2718795425d64698aae87cbb212cd266042dfd',
};

ok('T1 新模块存在且导出 createEmotionDomain', () => {
  if (!fs.existsSync(modulePath)) throw new Error('src/emotion/emotion-domain.js 不存在');
  const m = fs.readFileSync(modulePath, 'utf8');
  if (!/export function createEmotionDomain\s*\(deps\)/.test(m)) throw new Error('未导出 createEmotionDomain');
  eq(sha(m), EXPECTED_MODULE_SHA, '模块指纹');
});

ok('T2 bridge.js 两处薄包装保留原名且只转调工厂', () => {
  for (const fn of FUNCS) {
    const re = new RegExp(`function ${fn}\\([^)]*\\)\\s*\\{[^{}]*getEmotionDomain\\(\\)\\.${fn}\\([^{}]*\\)`, 's');
    if (!re.test(bridge)) throw new Error(fn + ' 不是薄包装');
    const all = [...bridge.matchAll(new RegExp(`function ${fn}\\s*\\(`, 'g'))];
    eq(all.length, 1, fn + ' 定义处数');
  }
});

ok('T3 函数体已离开 bridge.js', () => {
  if (bridge.includes('const curAt = Date.now();')) throw new Error('归因逻辑仍在 bridge.js');
  if (bridge.includes('buildRelationStanceLine(') && bridge.includes('function buildEmotionLine')) {
    // 仅当函数体还在时才可能是完整实现；薄包装不会含该调用
    const i = bridge.indexOf('function buildEmotionLine');
    if (bridge.slice(i, i + 400).includes('buildRelationStanceLine')) throw new Error('buildEmotionLine 函数体仍在');
  }
});

ok('T4 逐字节指纹：模块内函数与抽取前原文一致', () => {
  const m = fs.readFileSync(modulePath, 'utf8').replace(/\r\n/g, '\n');
  for (const fn of FUNCS) {
    const hit = new RegExp(`function ${fn}\\(`).exec(m);
    if (!hit) throw new Error(fn + ' 不在模块里');
    const i = hit.index;
    // 从签名起配对大括号，取完整函数文本
    let j = m.indexOf('{', i), d = 0;
    for (; j < m.length; j++) {
      if (m[j] === '{') d++;
      else if (m[j] === '}') { d--; if (d === 0) { j++; break; } }
    }
    const text = m.slice(i, j);
    eq(sha(text), ORIGINAL_BODY_SHA[fn], fn + ' 逐字节指纹');
  }
});

ok('T5 工厂依赖齐全且无假依赖', () => {
  const m = fs.readFileSync(modulePath, 'utf8');
  const block = m.match(/const \{\n\s+([\s\S]*?),\n\s+\} = deps;/);
  if (!block) throw new Error('找不到 deps 解构块');
  const deps = block[1].split(/,\s*/).map((x) => x.trim()).filter(Boolean);
  eq(deps.length, 68, '依赖数');
  for (const bad of ['a', 'k', 't', 'v', 'm']) {
    if (deps.includes(bad)) throw new Error('假依赖被注入：' + bad);
  }
  for (const need of ['outreachNoteFor', 'emotionStore', 'peopleEmotion', 'cfg', 'log']) {
    if (!deps.includes(need)) throw new Error('缺依赖：' + need);
  }
});

ok('T6 at/now 行为判据仍 5/5（跟着实现走）', () => {
  // 复用专门判据：它会自动从 emotion-domain.js 切真实归因块
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test-emotion-at-now.mjs')], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('at/now 判据红：\n' + (r.stdout || '').slice(-600));
  if (!/RESULT 5 PASS \/ 0 FAIL/.test(r.stdout || '')) throw new Error('at/now 判据结果异常');
});

ok('T7 全量语法检查', () => {
  for (const f of ['src/bridge.js', 'src/emotion/emotion-domain.js']) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(f + ' 语法错：' + (r.stderr || '').slice(0, 300));
  }
});

console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
