// 判据：自有时间线影子模式（src/plan/plan-shadow.js）
// 口径：影子只读、只记，不许影响唤醒；判据就把这条钉死。
//   S1 没有动作 → no-focus，不参与"能不能省"
//   S2 有动作但没 declared 时长 → unplanned（这正是现在缺 until 的证据）
//   S3 动作没到预计终点 + 自主类唤醒 → inside，且 wouldSkip
//   S4 同样情形但有人说话 → inside，但 wouldSkip=false（有人说话永远该回）
//   S5 过了预计终点还在跑 → overrun（该 nudge 收尾的证据）
//   S6 动作已结束 → done
//   S7 读不到 focus.json → null，不抛
//   S8 recordWake 落盘可读回，异常路径不抛
//   S9 summarize 的分类与省唤醒率
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFocus, judgeWake, recordWake, summarize } from '../src/plan/plan-shadow.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const now = Date.parse('2026-12-10T22:00:00+08:00');
const focus = { title: '点歌', activity: 'write_playground', startedAt: now - 10 * 60000, expectedMs: 15 * 60000, expectedEndAt: now + 5 * 60000, endedAt: 0 };

ok('S1 没有动作', judgeWake({ reason: 'proactiveCheck', focus: null, now }).state === 'no-focus');
ok('S2 有动作没时长', judgeWake({ reason: 'proactiveCheck', focus: { ...focus, expectedEndAt: 0 }, now }).state === 'unplanned');
const s3 = judgeWake({ reason: 'proactiveCheck', focus, now });
ok('S3 打断且可省', s3.state === 'inside' && s3.wouldSkip === true && s3.remainingMs === 5 * 60000, JSON.stringify(s3));
const s4 = judgeWake({ reason: 'atMention', focus, now });
ok('S4 有人说话不参与省', s4.state === 'inside' && s4.wouldSkip === false, JSON.stringify(s4));
ok('S5 拖了 → overrun', judgeWake({ reason: 'proactiveCheck', now: now + 30 * 60000, focus }).state === 'overrun');
ok('S6 已结束 → done', judgeWake({ reason: 'proactiveCheck', now, focus: { ...focus, endedAt: now - 1000 } }).state === 'done');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-'));
ok('S7 读不到 focus.json', readFocus(tmp) === null);

fs.mkdirSync(path.join(tmp, 'autonomous'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'autonomous', 'focus.json'), JSON.stringify({ title: '点歌', activity: 'x', startedAt: focus.startedAt, expectedMs: focus.expectedMs }), 'utf8');
ok('S7b 读得到并推出终点', (readFocus(tmp) || {}).expectedEndAt === focus.expectedEndAt);

const e1 = recordWake({ stateDir: tmp, reason: 'proactiveCheck', now });
const e2 = recordWake({ stateDir: tmp, reason: 'atMention', now });
// 2026-12-16：e3 的 40 分钟改成 30 分钟，并同步改分类期望。
// 变化原因：12-16 起 recordWake 会先 sweepStaleFocus 替超点 >10 分钟的旧动作结账
// （写 endedAt），所以"拖到 30 分钟"的那条在记账时已经是 done，不再是 overrun。
// overrun 本身仍由 S5（直接调 judgeWake）与 S10（fresh/stale）覆盖，覆盖没丢。
const e3 = recordWake({ stateDir: tmp, reason: 'proactive', now: now + 30 * 60000 });
ok('S8 三条记录落盘', [e1, e2, e3].every(Boolean));
const lines = fs.readFileSync(path.join(tmp, 'autonomous', 'plan-shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
ok('S8b 记录字段齐', lines.length === 3 && lines[0].state === 'inside' && lines[0].wouldSkip === true && lines[0].leftMin === 5, JSON.stringify(lines[0]));
ok('S8c 关掉不落盘', recordWake({ stateDir: tmp, reason: 'proactive', now, cfg: { socialV2: { planShadow: { enabled: false } } } }) === null);
ok('S8d 异常路径不抛', recordWake({ stateDir: 'Z:/并不存在的盘/x', reason: 'x', now }) === null);

const sum = summarize(lines);
ok('S9 分类正确', sum.total === 3 && sum.inside === 2 && sum.byState?.done === 1, JSON.stringify(sum));
ok('S9b 省唤醒率只算自主类', Math.abs(sum.saveRate - 0.5) < 1e-9, `saveRate=${sum.saveRate} selfWakes=${sum.selfWakes}`);

// ── 2026-12-14：overrun 拆 fresh/stale + 分母口径与 selfReasons 同源 ──────────
const fresh = { ...focus, startedAt: now - 60 * 60000, expectedMs: 54 * 60000, expectedEndAt: now - 6 * 60000 };
const jf = judgeWake({ reason: 'proactive', focus: fresh, now });
ok('S10 真拖 → overrun fresh', jf.state === 'overrun' && jf.band === 'fresh', JSON.stringify(jf));
const stale = { ...focus, startedAt: now - 300 * 60000, expectedMs: 60 * 60000, expectedEndAt: now - 240 * 60000 };
const js = judgeWake({ reason: 'proactive', focus: stale, now });
ok('S11 陈账 → overrun stale', js.state === 'overrun' && js.band === 'stale', JSON.stringify(js));
ok('S11b 失效线可配', judgeWake({ reason: 'proactive', focus: fresh, now, cfg: { socialV2: { planShadow: { staleAfterOverrunMin: 3 } } } }).band === 'stale');

const rows2 = [
  { reason: 'proactive', state: 'inside', wouldSkip: true, focusAgeMin: 10 },
  { reason: 'proactive', state: 'overrun', band: 'fresh', focusAgeMin: 50 },
  { reason: 'proactive', state: 'overrun', band: 'stale', focusAgeMin: 300 },
  { reason: 'voice', state: 'inside', wouldSkip: false, focusAgeMin: 5 },
  { reason: 'atMention', state: 'inside', wouldSkip: false }
];
const s2 = summarize(rows2);
ok('S12 拆 fresh/stale', s2.overrun === 2 && s2.overrunFresh === 1 && s2.overrunStale === 1, JSON.stringify({ o: s2.overrun, f: s2.overrunFresh, s: s2.overrunStale }));
ok('S13 voice/atMention 不算自主类', s2.selfWakes === 3 && s2.socialWakes === 2, JSON.stringify({ self: s2.selfWakes, social: s2.socialWakes }));
ok('S13b saveRate 分子分母同源', Math.abs(s2.saveRate - 1 / 3) < 1e-9, `saveRate=${s2.saveRate}`);
ok('S13c byReason 带 self 标记', s2.byReason.voice.self === false && s2.byReason.proactive.self === true);
ok('S14 老记录无 band 按 leftMin 兜底', summarize([{ reason: 'proactive', state: 'overrun', focusAgeMin: 300, leftMin: -125 }]).overrunStale === 1);
ok('S14b 老记录两条都没有 → 不瞎猜', summarize([{ reason: 'proactive', state: 'overrun', focusAgeMin: 300 }]).overrun === 1 && summarize([{ reason: 'proactive', state: 'overrun', focusAgeMin: 300 }]).overrunStale === 0);
ok('S15 busyWakes 只算真在忙（inside + fresh）', (() => { const s = summarize([{ reason: 'proactive', state: 'inside', wouldSkip: true }, { reason: 'proactive', state: 'overrun', lateMin: 6 }, { reason: 'proactive', state: 'overrun', lateMin: 125 }, { reason: 'atMention', state: 'inside' }]); return s.busyWakes === 3 && s.staleWakes === 1; })());

console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join(' / ') : ''}`);
process.exit(fails.length ? 1 : 0);