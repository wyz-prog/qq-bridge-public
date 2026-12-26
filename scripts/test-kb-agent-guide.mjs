#!/usr/bin/env node
/**
 * 判据：kb-library.mjs agent-guide 直接解析 runbook 卡，单一真源、不硬编码。
 * 先红后绿 + 反向：删掉某段 → 该区块归零（证明真解析而非拷贝第二份）。
 * verify: node scripts/test-kb-agent-guide.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KB = path.join(os.homedir(), '.workbuddy', 'kb', 'kb-library.mjs');
const RUNBOOK = path.join(
  os.homedir(), '.workbuddy', 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal',
  'knowledge', '00b-Agent与检索', '副卡-Agent资料使用runbook.md'
);

function run(args) {
  const r = spawnSync(process.execPath, [KB, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `命令失败：${String(r.stderr).slice(0, 240)}`);
  return r.stdout;
}

// ① 正向：四区块 + 命令都在
const out = JSON.parse(run(['agent-guide', '--json']));
for (const k of ['entrypoints', 'triggers', 'workflow', 'boundaries', 'profiles', 'commands']) {
  assert.ok(out[k], `缺字段 ${k}`);
}
assert.ok(out.entrypoints.length >= 5, `入口至少 5 个 Agent，实得 ${out.entrypoints.length}`);
assert.ok(out.workflow.length >= 5, `流程至少 5 步，实得 ${out.workflow.length}`);
assert.ok(out.boundaries.length >= 4, `边界至少 4 条，实得 ${out.boundaries.length}`);
assert.ok(Array.isArray(out.triggers.use) && out.triggers.use.length >= 1, '触发须分出「查」');
assert.ok(Array.isArray(out.triggers.skip) && out.triggers.skip.length >= 1, '触发须分出「不查」');
assert.ok(out.profiles.length >= 5, `画像至少 5 类，实得 ${out.profiles.length}`);
for (const p of out.profiles) {
  assert.ok(p.agent && p.situation && p.usage && p.pitfall, `画像缺字段：${p.agent}`);
}

// ② 反向：删掉「边界」段 → boundaries 归零（证明不是硬编码副本）
const md = fs.readFileSync(RUNBOOK, 'utf8');
const stripped = md.replace(/^## 边界[^\n]*\n[\s\S]*?(?=^## )/m, '');
assert.notEqual(stripped, md, '反向夹具：边界段应被删掉');
const tmp = path.join(os.tmpdir(), 'agent-guide-test.md');
fs.writeFileSync(tmp, stripped, 'utf8');
try {
  const out2 = JSON.parse(run(['agent-guide', '--json', `--file=${tmp}`]));
  assert.equal(out2.boundaries.length, 0, '反向：删段后 boundaries 应归零');
  assert.ok(out2.workflow.length >= 5, '反向：删边界不应影响流程段');
} finally {
  fs.unlinkSync(tmp);
}

// ② 反向 B：删掉一个 ### 画像 → profiles 少一个（证明按节解析而非硬编码）
// 画像已拆到独立卡（2026-12-07）：反向夹具改为喂「主卡 + 删掉一段的画像卡」
const profileFile = path.join(path.dirname(RUNBOOK), '副卡-Agent定制画像.md');
const pf = fs.readFileSync(profileFile, 'utf8');
const noProfile = pf.replace(/^### L3 裁决层[^\n]*\n[\s\S]*?(?=^### |^## )/m, '');
assert.notEqual(noProfile, pf, '反向夹具：画像卡的小节应被删掉');
const tmp2 = path.join(os.tmpdir(), 'agent-guide-profile-test.md');
fs.writeFileSync(tmp2, noProfile, 'utf8');
fs.writeFileSync(path.join(os.tmpdir(), 'agent-guide-test.md'), md, 'utf8');
try {
  const out3 = JSON.parse(run(['agent-guide', '--json', `--file=${tmp2}`]));
  assert.equal(out3.profiles.length, out.profiles.length - 1, '反向：删画像小节后 profiles 应少一个');
} finally {
  fs.unlinkSync(tmp2);
}

// ③ 人读模式非空、命令表出现
const human = run(['agent-guide']);
assert.ok(human.includes('Agent') && human.includes('入口'), '人读模式应含标题与入口段');

console.log(`PASS agent-guide 入口 ${out.entrypoints.length} · 画像 ${out.profiles.length} · 流程 ${out.workflow.length} · 边界 ${out.boundaries.length} · 反向 2/2 红`);
