#!/usr/bin/env node
// 现查提示（2026-12-11 晚）：离线验证，不打网络。
//
// 判的是四件事：
//   ① 只有"翻旧账"线索才提，当下指代（刚才/现在）不算；
//   ② 本轮已经注入过经验就不提（重复劳动）；
//   ③ 冷却与日上限真的拦得住；
//   ④ 提了就落一行账，面板能算"提了之后她真去查了吗"。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  recallNudge, detectCue, resetRecallNudgeState, readNudgeStats, resolveRecallNudgeConfig,
  RECALL_NUDGE_DEFAULTS
} from '../src/experience/experience-recall-nudge.js';
import { memoryMetrics, healthOf } from '../src/experience/experience-metrics.js';
import { recordRecall } from '../src/experience/experience-metrics.js';

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' —— ' + extra : ''}`); }
}
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-'));
  fs.mkdirSync(path.join(d, 'experience'), { recursive: true });
  return d;
}

// ① 线索识别
{
  ok(detectCue('上次说的那家店叫什么来着') === '上次', '「上次」能识别');
  ok(detectCue('你还记得我答应过什么吗') === '还记得', '「还记得」能识别');
  ok(detectCue('刚才那个笑话好冷') === '', '当下指代（刚才）不算翻旧账');
  ok(detectCue('') === '', '空文本不报错');
}

// ② 只有没注入过才提
{
  resetRecallNudgeState();
  const dir = tmp();
  const hit = await recallNudge({ stateDir: dir, key: 'group:1', recent: '上次说的事', hits: 2 });
  ok(hit === '', '已注入过经验 → 一个字都不提');
  const none = await recallNudge({ stateDir: dir, key: 'group:1', recent: '上次说的事', hits: 0 });
  ok(none.includes('qq_learn_recall'), '没注入 + 有线索 → 提一句现查');
  ok(!fs.readFileSync(path.join(dir, 'experience', 'recall-nudge.jsonl'), 'utf8').includes('"hits"'), '账本里只记判定，不记全文');
}

// ③ 冷却与日上限
{
  resetRecallNudgeState();
  const dir = tmp();
  const at = 1_700_000_000_000;
  const a = await recallNudge({ stateDir: dir, key: 'group:2', recent: '还记得上次', at });
  const b = await recallNudge({ stateDir: dir, key: 'group:2', recent: '还记得上次', at: at + 60_000 });
  ok(a.length > 0 && b === '', '同一会话 30 分钟冷却生效');
  const c = await recallNudge({ stateDir: dir, key: 'group:2', recent: '还记得上次', at: at + 31 * 60_000 });
  ok(c.length > 0, '过了冷却又能提');

  resetRecallNudgeState();
  let fired = 0;
  const dir2 = tmp();
  for (let i = 0; i < RECALL_NUDGE_DEFAULTS.maxPerDay + 5; i++) {
    const s = await recallNudge({ stateDir: dir2, key: `group:${i}`, recent: '上次', at: at + i * 60_000 });
    if (s) fired++;
  }
  ok(fired === RECALL_NUDGE_DEFAULTS.maxPerDay, `日上限 ${RECALL_NUDGE_DEFAULTS.maxPerDay} 拦得住（实际 ${fired}）`);
}

// ④ 配置能关、能调概率
{
  resetRecallNudgeState();
  const dir = tmp();
  const off = resolveRecallNudgeConfig({ experience: { recallNudge: false } });
  ok(off.enabled === false, '配置 false 时整个关掉');
  ok(await recallNudge({ stateDir: dir, key: 'k', recent: '上次', cfg: { experience: { recallNudge: false } } }) === '', '关掉后不提也不记账');
  const p0 = resolveRecallNudgeConfig({ experience: { recallNudge: { prob: 0 } } });
  ok(p0.prob === 0 && await recallNudge({ stateDir: dir, key: 'k2', recent: '上次', cfg: { experience: { recallNudge: { prob: 0 } } } }) === '', 'prob=0 时一次都不提');
  // 2026-12-12：被节流挡掉的要留一行 fired:false —— 它是分母，不是提示。
  const rows = readNudgeStats(dir);
  ok(rows.length === 1 && rows[0].fired === false && rows[0].why === 'prob', '被挡下记一行 fired:false（why=prob）', JSON.stringify(rows));
}

// ④b 没场面时不记账（cue 没命中 = 不需要现查，不该进分母）
{
  resetRecallNudgeState();
  const dir = tmp();
  await recallNudge({ stateDir: dir, key: 'k3', recent: '今天天气不错' });
  await recallNudge({ stateDir: dir, key: 'k3', recent: '上次那个', hits: 3 });
  ok(readNudgeStats(dir).length === 0, '无 cue / 已注入 → 一行都不记');
}

// ⑤ 面板能把"提了 → 真去查"算出来
{
  resetRecallNudgeState();
  const dir = tmp();
  const at = 1_700_100_000_000;
  await recallNudge({ stateDir: dir, key: 'group:3', recent: '上次那个', at });
  recordRecall(dir, { via: 'tool', n: 1, at: at + 60_000 });     // 提示后 1 分钟真查了
  await recallNudge({ stateDir: dir, key: 'group:4', recent: '上回那份', at: at + 3600_000 });
  recordRecall(dir, { via: 'tool', n: 0, at: at + 3600_000 + 3 * 3600_000 }); // 隔 3 小时，不算这条的功劳
  const m = memoryMetrics(dir);
  ok(m.nudge.fired === 2, '面板数到 2 次提示', String(m.nudge.fired));
  ok(m.nudge.converted === 1, '只有 15 分钟内那次算转化', String(m.nudge.converted));
  ok(m.proactive.calls === 2, '主动查询次数独立统计');
}

// ⑥ 提示了却没人查 → 报警（这条是这轮的真实问题）
{
  resetRecallNudgeState();
  const dir = tmp();
  const at = 1_700_200_000_000;
  for (let i = 0; i < 12; i++) await recallNudge({ stateDir: dir, key: `g${i}`, recent: '上次', at: at + i * 3600_000 });
  const h = healthOf(memoryMetrics(dir));
  ok(h.alerts.some((a) => a.code === 'nudge-ignored' && a.level === 'warn'), '提示 12 次、转化 0 → warn');
}

// ⑦ 口径修正（2026-12-12）：主动查询 0 次不能无条件 warn，要看分母
{
  resetRecallNudgeState();
  const dir = tmp();
  // 50 轮注入记录，但一条提示账本都没有 → 没量到场面
  const fsx = fs;
  const p = path.join(dir, 'experience', 'inject-stats.jsonl');
  const rows = Array.from({ length: 60 }, (_, i) => JSON.stringify({ at: 1_700_300_000_000 + i, expHits: 0 })).join('\n') + '\n';
  fsx.writeFileSync(p, rows, 'utf8');
  const m1 = memoryMetrics(dir);
  ok(m1.nudge.eligible === 0, '没有场面时 eligible=0');
  const h1 = healthOf(m1);
  ok(!h1.alerts.some((a) => a.code === 'no-proactive' && a.level === 'warn'), '没场面 → 不再 warn（旧口径会误报）');
  ok(h1.alerts.some((a) => a.code === 'no-occasion'), '改成 info：明说没量到场合');

  // 有 12 次场面（cue 命中）但她一次没查 → 这才是真 warn
  const dir2 = tmp();
  fsx.writeFileSync(path.join(dir2, 'experience', 'inject-stats.jsonl'), rows, 'utf8');
  for (let i = 0; i < 12; i++) {
    await recallNudge({ stateDir: dir2, key: `s${i}`, recent: '上次说的', at: 1_700_400_000_000 + i * 3600_000 });
  }
  const m2 = memoryMetrics(dir2);
  ok(m2.nudge.eligible === 12 && m2.nudge.fired === 12 && m2.nudge.suppressed === 0, `12 次场面全提（${JSON.stringify(m2.nudge)}）`);
  const h2 = healthOf(m2);
  ok(h2.alerts.some((a) => a.code === 'no-proactive' && a.level === 'warn'), '有场面 + 0 次查询 → warn');
}

console.log(`\n现查提示：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);