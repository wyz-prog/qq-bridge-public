#!/usr/bin/env node
// 改库前信任复核（2026-12-12）：离线验证，不碰真实 state、不打网络。
//
// 判的是四件事：
//   ① 判定方向别反了：够可信就放行，越改越可疑才拦；
//   ② 「新证据更可信」要能放行并抬升——不然低信任条目永远翻不了身；
//   ③ 低信任原条不能被反复强化洗白（这是这条规则存在的全部理由）；
//   ④ 记账写失败不许把正常写入拖死。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addExperience, loadExperiences } from '../src/experience/experience-lib.js';
import { trustOf, reviewUpdate, appendTrustReview, readTrustReviews, trustReviewStats, resolveTrustReviewConfig, TRUST_REVIEW_DEFAULTS } from '../src/experience/experience-trust.js';

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' —— ' + extra : ''}`); }
}

function tmpState() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-review-'));
  fs.mkdirSync(path.join(d, 'experience'), { recursive: true });
  return d;
}

const item = (trust, extra = {}) => ({ id: 'x1', scene: '群友问服务器为什么卡', action: '先看路由再怀疑带宽', source: { kind: 'chat', trust }, ...extra });

// ── ① 信任读取：有就取，没有按 unknown 算 ──
{
  ok(trustOf(item(0.9)) === 0.9, '有 trust 就取它');
  ok(trustOf({ source: { kind: 'web' } }) === 0.3, '只有 kind 时按该 kind 默认值', String(trustOf({ source: { kind: 'web' } })));
  ok(trustOf({}) === 0.5, '完全没标来源按 unknown 0.5');
  ok(trustOf(item(2)) === 1, '越界 clamp 到 1');
}

// ── ② 三种判定：apply / apply+demote / queue ──
{
  ok(reviewUpdate({ before: item(0.9), incomingSource: { kind: 'web' } }).action === 'apply', '原条够可信 → 直接改');
  const up = reviewUpdate({ before: item(0.3), incomingSource: { kind: 'user' } });
  ok(up.action === 'apply' && up.incomingTrust > up.beforeTrust, '新证据更可信 → 放行且理由说清抬升');
  const demote = reviewUpdate({ before: item(0.45), incomingSource: { kind: 'web' } });
  ok(demote.action === 'apply+demote', '原条偏低又没新证据 → 改完降级', demote.action);
  const queue = reviewUpdate({ before: item(0.3), incomingSource: { kind: 'web' } });
  ok(queue.action === 'queue', '原条很脏又没新证据 → 只进队列', queue.action);
  ok(queue.reason.includes('不动'), 'queue 的理由要说清原条没动');
}

// ── ③ 配置可调，但越界要夹住 ──
{
  const c = resolveTrustReviewConfig({ trustReview: { minTrust: 5, quarantineBelow: -1, keep: 0 } });
  ok(c.minTrust === 1 && c.quarantineBelow === 0 && c.keep === 1, '配置越界被夹到合法区间', JSON.stringify(c));
  ok(resolveTrustReviewConfig({}).minTrust === TRUST_REVIEW_DEFAULTS.minTrust, '不传就用默认');
}

// ── ④ 记账：有界、坏行跳过、统计能算 ──
{
  const d = tmpState();
  appendTrustReview(d, { id: 'a', action: 'queue', beforeTrust: 0.3, incomingTrust: 0.3, reason: 'r' });
  appendTrustReview(d, { id: 'b', action: 'apply+demote', beforeTrust: 0.45, incomingTrust: 0.4, reason: 'r' });
  fs.appendFileSync(path.join(d, 'experience', 'trust-review.jsonl'), '{坏行\n', 'utf8');
  const rows = readTrustReviews(d, { limit: 10 });
  ok(rows.length === 2, '坏行被跳过，不影响好行', String(rows.length));
  const st = trustReviewStats(d);
  ok(st.queued === 1 && st.demoted === 1 && st.pending === 1, '统计分开算 queued / demoted / pending', JSON.stringify(st));
  ok(st.days !== null, '待处理最老一条的年龄能算出来');
}

// ── ⑤ 端到端：低信任条目不许靠反复强化洗白 ──
{
  const d = tmpState();
  const first = addExperience(d, { scene: '群友说某站长年卡顿', action: '直接在群里说它不行', outcome: 'bad', layer: 'observe', source: { kind: 'web', ref: 'http://x' } });
  ok(first.ok === true, '低信任首写能进库（落 observe）', JSON.stringify(first.error || ''));
  const id = first.item?.id;
  ok(loadExperiences(d).items.find((i) => i.id === id)?.layer === 'observe', '低信任首写被压到 observe');

  // 同场景同做法再来一次（同样的低信任来源）→ 应该被复核队列拦住，而不是 +0.15 权重
  const again = addExperience(d, { scene: '群友说某站长年卡顿', action: '直接在群里说它不行', outcome: 'bad', layer: 'observe', source: { kind: 'web', ref: 'http://x' } });
  ok(again.ok === false && again.needReview === true, '第二次同来源写入被复核队列拦下', JSON.stringify(again));
  const after = loadExperiences(d).items.find((i) => i.id === id);
  ok(after.weight === first.item.weight, '原条权重没被改动', `${first.item.weight} → ${after.weight}`);
  ok(readTrustReviews(d).some((r) => r.action === 'queue' && r.id === id), '复核队列里留下了这条的账');

  // 换成更高信任的来源（管理员当面确认）→ 放行，并抬升来源
  const better = addExperience(d, { scene: '群友说某站长年长年卡顿', action: '直接在群里说它不行', outcome: 'bad', layer: 'observe', source: { kind: 'user', ref: '当面确认' } });
  ok(better.ok === true, '更可信的新证据能推进这条', JSON.stringify(better));
}

// ── ⑥ 账本写不进去也不许把写入拖死 ──
{
  // 2026-12-12：原来写的是 '/srv/\不存在的盘\\x'——那是 Windows 专用路径，
  // 在 Linux CI 上它只是个普通相对文件名，mkdir -p 一建就成功，于是"记账失败"根本没发生，
  // 断言反过来红。判据不能只在 Windows 成立：这里改成"父路径是一个普通文件"，
  // 任何平台 mkdir 都会报 ENOTDIR，才是真正写不进去。
  const logs = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-block-'));
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'x');
  const row = appendTrustReview(path.join(blocker, 'x'), { id: 'z', action: 'queue' }, { log: (m) => logs.push(m) });
  ok(row === null && logs.length === 1, '记账失败只留日志，不抛');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── ⑦ 裁决入口：--approve 抬信任并清待处理，--reject 压信任并留标记 ──
{
  // 起两个真 CLI 子进程，验完整个闭环：排队 → 裁决 → 账本里不再待处理。
  const { execFileSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-cli-'));
  const base = { scene: '私聊 415 报错', action: '检查 content-type 头', outcome: 'ok', evidence: 'e' };
  addExperience(dir, { ...base, source: { kind: 'web', ref: '某个博客' } });
  const second = addExperience(dir, { ...base, source: { kind: 'web', ref: '另一个博客' } });
  ok(second.needReview === true, '前置：低信任条目二次写入被排队');
  ok(trustReviewStats(dir).pending === 1, '前置：面板看到 1 条待处理');

  const id = loadExperiences(dir, {}).items[0].id;
  const run = (...args) => execFileSync(process.execPath, [path.join(process.cwd(), 'scripts', 'trust-review.mjs'), '--state', dir, ...args], { encoding: 'utf8' });

  const out = run('--json');
  const parsed = JSON.parse(out);
  ok(parsed.pending.length === 1 && parsed.state.pending === 1, 'list --json 给出待处理明细');

  run('--approve', id);
  const after = loadExperiences(dir, {}).items[0];
  ok(trustOf(after) >= 0.6, 'approve 把信任抬到 0.6 以上', `实际 ${trustOf(after)}`);
  ok(!after.needsReview, 'approve 清掉 needsReview');
  ok(trustReviewStats(dir).pending === 0, 'approve 后队列不再待处理');

  run('--reject', id);
  const rejected = loadExperiences(dir, {}).items[0];
  ok(trustOf(rejected) <= 0.3, 'reject 把信任压到 0.3 以下', `实际 ${trustOf(rejected)}`);
  ok(rejected.needsReview === true, 'reject 留 needsReview 标记');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗' : '✓'} 信任复核 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);