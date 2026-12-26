#!/usr/bin/env node
// test-diary-audit-log.mjs — 日记「只追加流水 + 快照 + 被覆盖检测」（2026-12-01）
//
// 验的是三件事：
//   1. 每写一次都留一份整篇快照 + 一行流水；
//   2. 有人把日记整篇写回（丢了段落）时，下一次写能发现「sha 对不上」并算出少了哪几段；
//   3. scripts/diary-verify.mjs --restore-missing 能把丢的段落补回来，而且不动原文。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-audit-'));
process.env.QQ_DIARY_DIR = tmp;

const {
  appendSceneDiary, readSceneDay, listDiarySnapshots, readDiaryLog, splitDiarySections, todaySH,
} = await import('../src/scene-diary.js');

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`); }
}

const day = todaySH();
const file = path.join(tmp, `${day}.md`);

console.log('— 1. 写两次：快照与流水 —');
const a = appendSceneDiary('private', '上午跟老大聊到找工作，他说别急，我说我其实有点慌。');
const b = appendSceneDiary('group', '晚上群里在刷屏，我插了一句，被无视了。');
ok(a.ok && b.ok, '两次写入都成功');
ok(fs.existsSync(file), '落在同一个文件里');
ok(splitDiarySections(readSceneDay('home', day)).length === 2, '两段（## HH:MM）');
ok(listDiarySnapshots(day).length === 2, '两次写各留一份快照', `实际 ${listDiarySnapshots(day).length} 份`);
const log1 = readDiaryLog(day);
ok(log1.filter((r) => r.action === 'append').length === 2, '流水里两条 append');
ok(log1.every((r) => /^[0-9a-f]{16}$/.test(String(r.sha || r.expectedSha || r.foundSha || ''))), '流水带 sha');
ok(!log1.some((r) => r.action === 'external-rewrite'), '没人覆盖时不报覆盖');

console.log('— 2. 模拟家里会话「读一遍再整篇写回」，抹掉群聊那段 —');
const rewritten = `# ${day}\n\n## 23:10\n\n上午跟老大聊到找工作，他说别急，我说我其实有点慌。\n`;
fs.writeFileSync(file, rewritten, 'utf8');
const c = appendSceneDiary('private', '快睡了，把今天收个尾。');
ok(c.ok, '覆盖后仍能写');
ok(c.rewrittenByOther === true, '检测到「盘上内容与流水记录不一致」', `rewrittenByOther=${c.rewrittenByOther}`);
ok(Array.isArray(c.missingSections) && c.missingSections.length >= 1, '算出丢了哪几段', JSON.stringify(c.missingSections));
const log2 = readDiaryLog(day);
ok(log2.some((r) => r.action === 'external-rewrite'), '流水里留了 external-rewrite 事件');
ok(!readSceneDay('home', day).includes('被无视了'), '确认群里那段确实没了（前提成立）');

console.log('— 3. diary-verify --restore-missing 把丢的补回来 —');
const r = spawnSync(process.execPath, ['scripts/diary-verify.mjs', day, '--restore-missing'], {
  cwd: path.resolve(import.meta.dirname, '..'),
  env: { ...process.env, QQ_DIARY_DIR: tmp },
  encoding: 'utf8',
});
const out = `${r.stdout || ''}${r.stderr || ''}`;
ok(r.status === 0, '脚本正常退出', out.slice(0, 200));
ok(out.includes('少了') || out.includes('补回'), '报告里有「少了/补回」字样');
const after = readSceneDay('home', day);
ok(after.includes('被无视了'), '丢的群聊段落回来了');
ok(after.includes('上午跟老大聊到找工作'), '原来的段落还在（没被替换）');
ok(after.includes('快睡了，把今天收个尾。'), '覆盖后新写的那段也在');
ok(splitDiarySections(after).length >= 4, '补回后段数增加', `实际 ${splitDiarySections(after).length}`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
