#!/usr/bin/env node
// 写入维出口回归：archive-recall 只读回溯（ADR-0056）
// 约定同本仓库其它测试：mkdtemp 隔离、跑完删、只断言真实行为不臆测。
// 覆盖：
//   A1 --stats 报规模与 reason 分布
//   A2 真实场景命中且高分在前（scene/action/evidence 三元组参与打分）
//   A3 无关查询不命中（nasdaq 不靠"股""票"这种单 gram 撞进来）
//   A4 单 gram 不算命中（只撞"一直"必须 0 条）
//   A5 --since 生效、坏行被跳过不炸
//   A6 --json 输出结构可机读
//   A7 归档文件不存在时优雅退出 0（不是报错）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { archiveItems } from '../src/experience/experience-store.js';

const SCRIPT = new URL('./archive-recall.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let pass = 0;
let fail = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
};
const checkTruthy = (name, v) => { if (v) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}`); } };

const run = (args) => {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') };
  }
};

const state = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-rec-'));
const dir = path.join(state, 'experience');
fs.mkdirSync(dir, { recursive: true });
const rows = [
  { at: Date.parse('2026-12-07T12:00:00+08:00'), reason: 'observe-expired',
    item: { id: 'a1', scene: '他熬夜还嘴硬时', action: '用调侃语气罚他一句早安', evidence: '昨晚那三个色表情我还记着，罚你一句早安', layer: 'observe' } },
  { at: Date.parse('2026-12-12T12:00:00+08:00'), reason: 'observe-merged',
    item: { id: 'a2', scene: '他熬夜时提到独处', action: '用自言自语的逻辑化解质疑', evidence: '是自言自语啊 可我说的每句你都听见了', layer: 'observe' } },
  { at: Date.parse('2026-12-05T12:00:00+08:00'), reason: 'gc',
    item: { id: 'a3', scene: '他一直说失败', action: '一直安慰他直到他睡着', evidence: '一直陪着他', layer: 'observe' } },
];
fs.writeFileSync(path.join(dir, 'archive.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n{坏行不是json\n`, 'utf8');

// A1
const s = run(['--stats', `--state=${state}`]);
checkTruthy('A1 stats 退出 0', s.code === 0);
checkTruthy('A1 报总数 3', /归档 3 条/.test(s.out));
checkTruthy('A1 报 reason 分布', /过期 1/.test(s.out) && /合并 1/.test(s.out) && /配额回收 1/.test(s.out));
checkTruthy('A1 坏行被计数', /坏行 1/.test(s.out));

// A2
const q = run(['熬夜嘴硬 早安', '--k=3', `--state=${state}`]);
checkTruthy('A2 只命中早安那条（另条只撞上"熬夜"1 gram，多词查询不放行）', /命中 1 条/.test(q.out));
checkTruthy('A2 高分在前（早安那条 3gram）', /1\. 0\.\d+ · 3gram/.test(q.out) && !q.out.includes('自言自语'));
checkTruthy('A2 带日期与原因', /2026-12-07 · 过期/.test(q.out));

// A3
const off = run(['nasdaq 股票代码', `--state=${state}`]);
checkTruthy('A3 无关查询 0 命中', /命中 0 条/.test(off.out));

// A4
const single = run(['一直', `--state=${state}`]);
checkTruthy('A4 单 gram 不计命中', /命中 0 条/.test(single.out));

// A5
const since = run(['熬夜', '--since=2026-12-10', `--state=${state}`]);
checkTruthy('A5 since 后只剩 1 条', /命中 1 条/.test(since.out) && /2026-12-12/.test(since.out) && !/2026-12-07/.test(since.out));
const baddate = run(['熬夜', '--since=不是日期', `--state=${state}`]);
check('A5 非法日期退 2', baddate.code, 2);

// A6
const j = run(['熬夜', '--json', `--state=${state}`]);
let parsed = null;
try { parsed = JSON.parse(j.out); } catch {}
checkTruthy('A6 json 可解析', parsed && parsed.ok === true);
check('A6 json matched 数', parsed?.matched, 2);
check('A6 json 条目字段齐', Object.keys(parsed?.items?.[0] || {}).sort().join(','), 'action,date,evidence,grams,id,reason,scene,score,source');

// A7
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-empty-'));
const none = run([`--state=${empty}`]);
checkTruthy('A7 无归档退 0 并提示', none.code === 0 && /还没有 archive.jsonl/.test(none.out));

// A8 分片：archive/archive-YYYY-MM.jsonl 也要能被查到
const shardState = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-shard-'));
const sd = path.join(shardState, 'experience', 'archive');
fs.mkdirSync(sd, { recursive: true });
fs.writeFileSync(path.join(shardState, 'experience', 'archive.jsonl'),
  `${JSON.stringify({ at: Date.parse('2026-12-10T12:00:00+08:00'), reason: 'observe-expired', item: { id: 'cur', scene: '当月这条', action: '留在主文件' } })}\n`, 'utf8');
fs.writeFileSync(path.join(sd, 'archive-2026-11.jsonl'),
  `${JSON.stringify({ at: Date.parse('2026-11-08T12:00:00+08:00'), reason: 'observe-merged', item: { id: 'old', scene: '上个月滚进分片的那条', action: '只看分片才能查到' } })}\n`, 'utf8');
const ss = run(['--stats', `--state=${shardState}`]);
checkTruthy('A8 stats 认出分片 1 条', /主文件 1 · 分片 1/.test(ss.out));
const sq = run(['上个月滚进分片', `--state=${shardState}`]);
checkTruthy('A8 分片条目查得到且标出文件', /archive\/archive-2026-11\.jsonl/.test(sq.out) && /2026-11-08/.test(sq.out));

// A9 内核超限不静默丢：historyMaxEntries=200，写 250 条 → 主 200 + 分片 50，一条不少
const capState = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-cap-'));
const ecfg = { historyMaxEntries: 200 };
const base = Date.parse('2026-12-01T00:00:00+08:00');
const bulk = (from, to) => Array.from({ length: to - from }, (_, k) => ({
  id: `s${from + k}`, scene: `分片容量测试 ${from + k}`, action: '验证超限不丢', createdAt: base + (from + k) * 1000,
}));
archiveItems(capState, bulk(0, 200), { at: base, reason: 'gc', ecfg });
const second = archiveItems(capState, bulk(200, 250), { at: base + 250000, reason: 'gc', ecfg });
const mainLines = fs.readFileSync(path.join(capState, 'experience', 'archive.jsonl'), 'utf8').split('\n').filter(Boolean).length;
let shardLines = 0;
for (const n of fs.readdirSync(path.join(capState, 'experience', 'archive'))) shardLines += fs.readFileSync(path.join(capState, 'experience', 'archive', n), 'utf8').split('\n').filter(Boolean).length;
check('A9 主文件留 200', mainLines, 200);
check('A9 溢出 50 进分片', shardLines, 50);
checkTruthy('A9 返回值报出分片动作', Array.isArray(second?.sharded) && second.sharded.length > 0);
const capStats = JSON.parse(run(['--stats', '--json', `--state=${capState}`]).out);
check('A9 总数 250 一条不少', capStats.total, 250);

fs.rmSync(state, { recursive: true, force: true });
fs.rmSync(empty, { recursive: true, force: true });
fs.rmSync(shardState, { recursive: true, force: true });
fs.rmSync(capState, { recursive: true, force: true });

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
