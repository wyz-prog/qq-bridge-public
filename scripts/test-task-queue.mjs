// 判据：定时任务策略与执行记录（src/task-queue.js）
//   P1 skip 策略：漏了不补 → expired，不再亮橙灯（这条就是那盏灯的修复）
//   P2 fire_once：窗口内 → due 可补；超窗口 → expired
//   P3 expires 优先于一切 → expired
//   P4 发送类永不补跑 → expired
//   P5 补跑次数上限 → expired
//   P6 date_gate 今天做过 → ok
//   P7 pickRunnable：不开 allowRun 只排队，不挑执行
//   P8 开了 allowRun：没 auto_run 的不挑；有 auto_run 且当日没超上限才挑
//   P9 lastRunOf / 当日上限
import { normalizeTask, judgeTask, pickRunnable, lastRunOf, TASK_DEFAULTS } from '../src/task/task-queue.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const now = new Date(2026, 11, 10, 22, 30);   // 2026-12-10 22:30 本地
const base = { id: 'a', title: 'A', trigger: { type: 'date_after', after: '2026-12-10 10:00' } };

// P1
const p1 = judgeTask(base, { now });
ok('P1 默认 skip → 漏了不补', p1.tone === 'expired' && /按策略跳过/.test(p1.status), JSON.stringify(p1));
ok('P1b 默认值就是 skip', TASK_DEFAULTS.on_miss === 'skip');

// P2
const fire = { ...base, trigger: { ...base.trigger, on_miss: 'fire_once', catch_up_minutes: 900 } };
const p2 = judgeTask(fire, { now });
ok('P2 窗口内可补（12.5h<15h）', p2.tone === 'due' && p2.runnable, JSON.stringify(p2));
const p2b = judgeTask({ ...fire, trigger: { ...fire.trigger, catch_up_minutes: 60 } }, { now });
ok('P2b 超窗口不补', p2b.tone === 'expired' && /超出补跑窗口/.test(p2b.status), JSON.stringify(p2b));

// P3
const p3 = judgeTask({ ...fire, trigger: { ...fire.trigger, expires: '2026-12-10 12:00' } }, { now });
ok('P3 expires 优先', p3.tone === 'expired' && /已过期/.test(p3.status), JSON.stringify(p3));

// P4
// P4（发送窗口由 catch_up_minutes 决定，与 bridge.js 的 graceMin 同口径：60 分钟）
const p4 = judgeTask({ ...base, trigger: { ...base.trigger, on_miss: 'fire_once', catch_up_minutes: 60, side_effect: 'send' } }, { now });
ok('P4 发送类超时永不补', p4.tone === 'expired' && /不补发/.test(p4.status), JSON.stringify(p4));

// P5
const runsTwo = [{ id: 'a', event: 'run' }, { id: 'a', event: 'run' }];
const p5 = judgeTask(fire, { now, runs: runsTwo });
ok('P5 补跑次数到顶', p5.tone === 'expired' && /已补跑 2 次/.test(p5.status), JSON.stringify(p5));

// P6
const gate = { id: 'g', trigger: { type: 'date_gate', once_per: 'day' } };
ok('P6 date_gate 今天已做', judgeTask(gate, { now, today: '2026-12-10', doneAt: '2026-12-10' }).tone === 'ok');
ok('P6b date_gate 今天没做', judgeTask(gate, { now, today: '2026-12-10', doneAt: '2026-12-09' }).tone === 'due');

// P7
const tasks = [base, { ...fire, id: 'b', trigger: { ...fire.trigger, auto_run: true } }];
const q = pickRunnable(tasks, { now, today: '2026-12-10' });
ok('P7 只排队不执行', q.length === 1 && q[0].state === 'queued', JSON.stringify(q.map((x) => x.id + ':' + x.state)));

// P8
const r1 = pickRunnable(tasks, { now, today: '2026-12-10', allowRun: true, dailyMax: 3 });
ok('P8a 只挑声明 auto_run 的', r1.length === 1 && r1[0].id === 'b' && r1[0].state === 'run', JSON.stringify(r1.map((x) => x.id)));
const r2 = pickRunnable(tasks, {
  now, today: '2026-12-10', allowRun: true, dailyMax: 3,
  runs: [{ id: 'b', event: 'run', day: '2026-12-10' }, { id: 'b', event: 'run', day: '2026-12-10' }, { id: 'b', event: 'run', day: '2026-12-10' }]
});
ok('P8b 当日上限挡住', r2.length === 0, JSON.stringify(r2.map((x) => x.id)));

// P9
ok('P9 lastRunOf 取最近一条', lastRunOf([{ id: 'x', at: 1 }, { id: 'y' }, { id: 'x', at: 2 }], 'x').at === 2);
ok('P9b normalize 缺 trigger 不炸', normalizeTask({ id: 'z' }).onMiss === 'skip');

console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join(' / ') : ''}`);
process.exit(fails.length ? 1 : 0);