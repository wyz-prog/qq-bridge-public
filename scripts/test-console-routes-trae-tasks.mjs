// 第十七刀：GET /api/trae-tasks（项目级定时任务看板，150 行）整段搬出的行为证明。
//
// 这个端点的风险不在算数，在「五态判定」：ok / due / wait / expired / off 决定了看板上
// 一条任务到底亮什么灯。历史事故是「一律标橙色」——该不该补跑没人拍板，一条早没意义的
// 任务能橙一整天。所以断言围着两件事写：① 每条分支的边界值（等于/大于/等于今天）
// ② 该忽略的输入到底有没有被忽略（坏 JSON 行、字段类型不对、文件不存在）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createTraeTasksRoute, parseAfter, loadRuns, readDoneAt, describeWhen, describeTone,
  findLastRun, platformOf, buildRow, readExternalRows, summarizeRows,
} from '../src/console-routes/console-routes-trae-tasks.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

const NOW = new Date(2026, 11, 13, 12, 0, 0);           // 2026-12-13 12:00 本地
const TODAY = '2026-12-13';
const base = { enabled: true, ttype: 'date_after', doneAt: '', today: TODAY, now: NOW, runs: [], id: 'a' };

function tmpDir(prefix = 'trae-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function writeLines(file, rows) {
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return fn(); }
  finally {
    for (const k of Object.keys(vars)) {
      if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
    }
  }
}

function harness() {
  const dir = tmpDir();
  const sent = [];
  const route = createTraeTasksRoute({ sendJson: (b, s) => sent.push({ body: b, status: s || 200 }) });
  const run = (req = { method: 'GET', headers: {} }, url = { pathname: '/api/trae-tasks' }) => route(req, url);
  return { run, sent, dir };
}

console.log('【路由守卫】');
await ta('非 GET 同路径 → 不处理（false）、不回包', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'POST' }, { pathname: '/api/trae-tasks' }), false);
  assert.equal(h.sent.length, 0);
});
await ta('GET 别的路径 → false', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'GET' }, { pathname: '/api/trae-tasks/1' }), false);
});

console.log('【时间解析】');
await ta('空格分隔能解析，带秒也能解析', async () => {
  assert.equal(parseAfter('2026-12-13 09:30').getHours(), 9);
  assert.equal(parseAfter('2026-12-13T09:30:15').getMinutes(), 30);
});
await ta('空值/垃圾 → null', async () => {
  assert.equal(parseAfter(''), null);
  assert.equal(parseAfter(null), null);
  assert.equal(parseAfter('明天九点'), null);
});

console.log('【when 文案】');
await ta('date_after 带 expires 才加括号', async () => {
  assert.equal(describeWhen({ type: 'date_after', after: '2026-12-20 09:00' }), '2026-12-20 09:00 起一次');
  assert.match(describeWhen({ type: 'date_after', after: 'x', expires: '2026-12-31' }), /（2026-12-31 前有效）$/);
});
await ta('date_gate：day 用「每天」，其它用「每N天」', async () => {
  assert.equal(describeWhen({ type: 'date_gate', once_per: 'day' }), '每天一次');
  assert.equal(describeWhen({ type: 'date_gate', once_per: 'week' }), '每week一次');
  assert.equal(describeWhen({ type: 'date_gate' }), '每天一次');   // once_per 缺省 → 每undefined一次 的兜底是「天」
});
await ta('date_after 没配 after → 文案用 ? 兜底（when 与五态都要兜）', async () => {
  assert.equal(describeWhen({ type: 'date_after' }), '? 起一次');
  const r = describeTone({ ...base, trig: { type: 'date_after' } });
  assert.equal(r.tone, 'expired');
  assert.match(r.status, /原定 \?/);
});
await ta('always → 每次开机；无 type → 未配置', async () => {
  assert.equal(describeWhen({ type: 'always' }), '每次开机');
  assert.equal(describeWhen({}), '未配置');
});

console.log('【五态：off / date_gate / 默认】');
await ta('停用 → off，不看时间', async () => {
  assert.equal(describeTone({ ...base, enabled: false, trig: { after: '2020-01-01 00:00' } }).tone, 'off');
});
await ta('date_gate：doneAt 恰好等于今天 → ok；否则 due', async () => {
  assert.equal(describeTone({ ...base, ttype: 'date_gate', doneAt: TODAY }).tone, 'ok');
  assert.equal(describeTone({ ...base, ttype: 'date_gate', doneAt: '2026-12-12' }).tone, 'due');
});
await ta('非 date_after 类型：做过 → ok，没做过 → due', async () => {
  assert.equal(describeTone({ ...base, ttype: 'always', doneAt: '2026-12-01' }).tone, 'ok');
  assert.equal(describeTone({ ...base, ttype: 'always', doneAt: '' }).tone, 'due');
});

console.log('【五态：date_after 主线】');
await ta('已完成 → ok', async () => {
  assert.equal(describeTone({ ...base, trig: { after: '2026-12-13 09:00' }, doneAt: '2026-12-13 09:01' }).tone, 'ok');
});
await ta('没到点 → wait', async () => {
  assert.equal(describeTone({ ...base, trig: { after: '2026-12-13 20:00' } }).tone, 'wait');
});
await ta('到点但 after 解析不出来 → 也进补跑判定（lateMin=0）', async () => {
  const r = describeTone({ ...base, trig: { after: 'garbage', on_miss: 'fire_once' } });
  assert.equal(r.tone, 'due');
  assert.match(r.status, /晚 0 分/);
});
await ta('过了有效期 → expired', async () => {
  assert.equal(describeTone({ ...base, trig: { after: '2026-12-01 09:00', expires: '2026-12-02 09:00' } }).tone, 'expired');
});
await ta('有效期等于现在（now > exp 不成立）→ 不进过期分支', async () => {
  const r = describeTone({ ...base, trig: { after: '2026-12-13 11:00', expires: '2026-12-13 12:00', on_miss: 'fire_once' } });
  assert.notEqual(r.tone, 'expired');
});
await ta('发送类超窗口 → expired（永不补发）', async () => {
  const r = describeTone({ ...base, trig: { after: '2026-12-13 09:00', side_effect: 'send', catch_up_minutes: 30 } });
  assert.equal(r.tone, 'expired');
  assert.match(r.status, /不补发/);
});
await ta('发送类还在窗口内 → 继续走策略判定', async () => {
  const r = describeTone({ ...base, trig: { after: '2026-12-13 11:45', side_effect: 'send', catch_up_minutes: 30, on_miss: 'fire_once' } });
  assert.equal(r.tone, 'due');
});
await ta('on_miss 缺省=skip → expired，不亮橙', async () => {
  const r = describeTone({ ...base, trig: { after: '2026-12-13 11:00' } });
  assert.equal(r.tone, 'expired');
  assert.match(r.status, /漏了不补/);
});
await ta('on_miss=fire_once 且窗口内 → due，且文案含晚几分钟', async () => {
  const r = describeTone({ ...base, trig: { after: '2026-12-13 11:30', on_miss: 'fire_once' } });
  assert.equal(r.tone, 'due');
  assert.match(r.status, /晚 30 分/);
});
await ta('超补跑窗口 → expired（边界：恰好等于窗口仍可补）', async () => {
  assert.equal(describeTone({ ...base, trig: { after: '2026-12-13 10:00', on_miss: 'fire_once', catch_up_minutes: 60 } }).tone, 'expired');
  assert.equal(describeTone({ ...base, trig: { after: '2026-12-13 11:00', on_miss: 'fire_once', catch_up_minutes: 60 } }).tone, 'due');
});
await ta('补跑次数用满 → expired（边界：等于上限就停）', async () => {
  const runs = [{ id: 'a', event: 'run' }, { id: 'a', event: 'run' }];
  const r = describeTone({ ...base, runs, trig: { after: '2026-12-13 11:30', on_miss: 'fire_once' } });
  assert.equal(r.tone, 'expired');
  assert.match(r.status, /已补跑 2 次/);
  const one = describeTone({ ...base, runs: [runs[0]], trig: { after: '2026-12-13 11:30', on_miss: 'fire_once' } });
  assert.equal(one.tone, 'due');
});
await ta('计数只数 event=run、只数本 id', async () => {
  const runs = [
    { id: 'a', event: 'skip' }, { id: 'b', event: 'run' }, { id: 'a', event: 'run' },
  ];
  assert.equal(describeTone({ ...base, runs, trig: { after: '2026-12-13 11:30', on_miss: 'fire_once' } }).tone, 'due');
});

console.log('【runs / done 戳 / 平台】');
await ta('loadRuns：坏行跳过、不存在返回空、超过 500 条只留尾巴', async () => {
  const d = tmpDir();
  const f = path.join(d, 'runs.jsonl');
  fs.writeFileSync(f, '{"id":"a"}\n不是json\n{"id":"b"}\n', 'utf8');
  assert.equal(loadRuns(f).length, 2);
  assert.equal(loadRuns(path.join(d, 'nope.jsonl')).length, 0);
  const many = Array.from({ length: 600 }, (_, i) => ({ id: `x${i}` }));
  writeLines(f, many);
  const tail = loadRuns(f);
  assert.equal(tail.length, 500);
  assert.equal(tail[tail.length - 1].id, 'x599');
});
await ta('readDoneAt：读到 trim 后的内容，文件不存在返回空串', async () => {
  const d = tmpDir();
  fs.writeFileSync(path.join(d, 'a.last'), ' 2026-12-13 \n', 'utf8');
  assert.equal(readDoneAt(d, 'a'), '2026-12-13');
  assert.equal(readDoneAt(d, 'zzz'), '');
});
await ta('findLastRun：倒序取最后一条，没有返回 null', async () => {
  const runs = [{ id: 'a', at: 1 }, { id: 'b', at: 2 }, { id: 'a', at: 3 }];
  assert.equal(findLastRun(runs, 'a').at, 3);
  assert.equal(findLastRun(runs, 'c'), null);
});
await ta('平台映射：已知键走表、未知键原样、无来源按账号/本机分流', async () => {
  assert.equal(platformOf({}, 'trae-cloud'), 'TRAE 云端');
  assert.equal(platformOf({}, 'unknownsrc'), 'unknownsrc');
  assert.equal(platformOf({ origin: { account: 'A' } }, ''), '未标平台');
  assert.equal(platformOf({ origin: {} }, ''), '本机');
});

console.log('【buildRow】');
await ta('默认策略字段齐、lastRun 取最后一条、账号带出来', async () => {
  const d = tmpDir();
  fs.writeFileSync(path.join(d, 'a.last'), '2026-12-13 08:00', 'utf8');
  const row = buildRow(
    { id: 'a', title: '早报', origin: { source: 'doubao', account: '小豆' }, trigger: { type: 'always' } },
    { today: TODAY, now: NOW, runs: [{ id: 'a', at: '2026-12-13T08:01:00Z', event: 'run', state: 'ok', exit: 0 }], stateDir: d },
  );
  assert.equal(row.id, 'a');
  assert.equal(row.title, '早报');
  assert.equal(row.platform, '豆包');
  assert.equal(row.account, '小豆');
  assert.deepEqual(row.policy, { onMiss: 'skip', catchUpMinutes: 60, autoRun: false });
  assert.equal(row.lastRun.at, '2026-12-13T08:01:00Z');
  assert.equal(row.lastRun.exit, 0);
});
await ta('标题缺省用 id；auto_run=true 与自定义 catch_up 原样带出', async () => {
  const d = tmpDir();
  const row = buildRow(
    { id: 'z', trigger: { type: 'date_after', after: '2026-12-20 09:00', auto_run: true, catch_up_minutes: 15, on_miss: 'fire_once' } },
    { today: TODAY, now: NOW, runs: [], stateDir: d },
  );
  assert.equal(row.title, 'z');
  assert.deepEqual(row.policy, { onMiss: 'fire_once', catchUpMinutes: 15, autoRun: true });
});

console.log('【外部镜像】');
await ta('文件不存在 → 空数组，不抛', async () => {
  assert.deepEqual(readExternalRows(path.join(tmpDir(), 'none.json'), NOW), []);
});
await ta('有 lastRun → ok；过期无 lastRun → due；非 active → off', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  fs.writeFileSync(f, JSON.stringify({
    updatedAt: '2026-12-13T00:00:00Z',
    items: [
      { id: 'e1', at: '2026-12-13 09:00', lastRun: '2026-12-13 09:01' },
      { id: 'e2', at: '2026-12-13 09:00' },
      { id: 'e3', at: '2026-12-20 09:00', status: 'paused' },
    ],
  }), 'utf8');
  const rows = readExternalRows(f, NOW);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].tone, 'ok');
  assert.equal(rows[1].tone, 'due');
  assert.match(rows[1].status, /晚了 180 分钟/);
  assert.equal(rows[2].tone, 'off');
  assert.ok(rows.every((r) => r.external === true));
});
await ta('外部条目缺 title 用 id；account / platform 原样带出', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  fs.writeFileSync(f, JSON.stringify({
    updatedAt: '2026-12-13T00:00:00Z',
    items: [
      { id: 'e9', at: '2026-12-20 09:00', account: '小豆', platform: '豆包' },
      { id: 'e10', title: '有标题', at: '2026-12-20 09:00' },
      { id: 'e11', at: '2026-12-20 09:00' },
    ],
  }), 'utf8');
  const rows = readExternalRows(f, NOW);
  assert.equal(rows[0].title, 'e9');
  assert.equal(rows[0].account, '小豆');
  assert.equal(rows[0].platform, '豆包');
  assert.equal(rows[1].title, '有标题');
  assert.equal(rows[1].platform, '豆包');       // platform 缺省兜「豆包」
  assert.equal(rows[2].account, '');
  assert.equal(rows[2].when, '2026-12-20 09:00');
});
await ta('镜像超过 7 天 → 状态里挂一句提醒；7 天内不挂', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  fs.writeFileSync(f, JSON.stringify({ updatedAt: '2026-12-01T00:00:00Z', items: [{ id: 'e', at: '2026-12-20 09:00' }] }), 'utf8');
  assert.match(readExternalRows(f, NOW)[0].status, /天前的，可能已变/);
  fs.writeFileSync(f, JSON.stringify({ updatedAt: '2026-12-12T00:00:00Z', items: [{ id: 'e', at: '2026-12-20 09:00' }] }), 'utf8');
  assert.doesNotMatch(readExternalRows(f, NOW)[0].status, /天前的/);
});

console.log('【摘要】');
await ta('空清单 → 清单是空的', async () => {
  assert.equal(summarizeRows([]), '清单是空的');
});
await ta('各态都计数、顺序固定、没有的态不出现', async () => {
  const rows = [{ tone: 'due' }, { tone: 'due' }, { tone: 'ok' }, { tone: 'wait' }, { tone: 'expired' }, { tone: 'off' }];
  assert.equal(summarizeRows(rows), '共 6 条：2 条现在该做，1 条等时间到，1 条已完成，1 条漏了不补，1 条已停用');
  assert.equal(summarizeRows([{ tone: 'due' }]), '共 1 条：1 条现在该做');
});
await ta('全是不认识的态 → 都正常', async () => {
  assert.equal(summarizeRows([{ tone: 'x' }]), '共 1 条：都正常');
});

console.log('【整页端到端】');
await ta('清单+完成戳+runs+外部 → total/dueCount/summary/rows 都对', async () => {
  const h = harness();
  const stateDir = path.join(h.dir, '.task-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const tasksFile = path.join(h.dir, 'trae-tasks.jsonl');
  const realNow = Date.now();
  const past = new Date(realNow - 3600_000);
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  fs.writeFileSync(tasksFile, [
    JSON.stringify({ id: 't1', title: '已完成', trigger: { type: 'date_after', after: fmt(past) } }),
    JSON.stringify({ id: 't2', trigger: { type: 'date_after', after: fmt(past) } }),
    '# 注释行要被跳过',
    '不是json',
    JSON.stringify({ title: '没有 id 要被跳过', trigger: { type: 'always' } }),
    JSON.stringify({ id: 't3', title: '停用', enabled: false, trigger: { type: 'always' } }),
  ].join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(stateDir, 't1.last'), fmt(past), 'utf8');
  writeLines(path.join(stateDir, 'runs.jsonl'), [
    { id: 't1', at: 'x', event: 'run', state: 'ok', exit: 0 },
    { id: 't2', at: 'y', event: 'run', state: 'fail', exit: 1 },
  ]);

  await withEnv({
    TRAE_TASKS_FILE: tasksFile,
    TRAE_STATE_DIR: stateDir,
    TRAE_RUNS_FILE: path.join(stateDir, 'runs.jsonl'),
    TRAE_EXTERNAL_FILE: path.join(h.dir, 'no-ext.json'),
  }, async () => {
    assert.equal(await h.run(), true);
  });

  const b = h.sent[0].body;
  assert.equal(b.ok, true);
  assert.equal(b.total, 3);
  assert.equal(b.rows.length, 3);
  assert.equal(b.rows[0].tone, 'ok');
  assert.equal(b.rows[1].tone, 'expired');
  assert.equal(b.rows[2].tone, 'off');
  assert.equal(b.dueCount, 0);
  assert.equal(b.dataFile, tasksFile);
  assert.match(b.summary, /^共 3 条：/);
  assert.ok(b.readAt);
  assert.equal(b.rows[0].lastRun.event, 'run');
  assert.equal(b.rows[0].lastRun.exit, 0);
});

console.log('【外部镜像补测：成功路径】');
await ta('未来到点的 wait 条目：视图字段齐全、未过期不挂陈旧提醒', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  fs.writeFileSync(f, JSON.stringify({
    updatedAt: NOW.toISOString(),
    items: [{ id: 'w1', title: '晨间播报', schedule: '每天 09:00', at: '2026-12-14 09:00', account: '小豆', platform: '豆包' }],
  }), 'utf8');
  const rows = readExternalRows(f, NOW);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.id, 'w1');
  assert.equal(r.title, '晨间播报');
  assert.equal(r.when, '每天 09:00');
  assert.equal(r.tone, 'wait');
  assert.match(r.status, /等 2026-12-14 09:00 到点/);
  assert.equal(r.enabled, true);
  assert.equal(r.origin, '小豆');
  assert.equal(r.account, '小豆');
  assert.equal(r.platform, '豆包');
  assert.equal(r.policy, null);
  assert.equal(r.lastRun, null);
  assert.equal(r.external, true);
  assert.doesNotMatch(r.status, /天前的，可能已变/);
});

console.log('【外部镜像补测：缺参 / 类型错】');
await ta('缺 id/title、数字 schedule、垃圾 at 都不抛，按兜底原样带出', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  fs.writeFileSync(f, JSON.stringify({
    updatedAt: NOW.toISOString(),
    items: [
      { at: '2026-12-14 09:00' },
      { id: 's2', schedule: 123, at: '2026-12-14 09:00' },
      { id: 's3', at: '这不是时间' },
    ],
  }), 'utf8');
  const rows = readExternalRows(f, NOW);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].id, 'undefined');
  assert.equal(rows[0].title, undefined);
  assert.equal(rows[0].when, '2026-12-14 09:00');
  assert.equal(rows[1].when, '123');
  assert.equal(rows[2].tone, 'wait');
  assert.match(rows[2].status, /等 这不是时间 到点/);
});
await ta('外部文件不是合法 JSON / items 缺省 → 空数组，不抛', async () => {
  const d = tmpDir();
  const bad = path.join(d, 'bad.json');
  fs.writeFileSync(bad, '{这不是json', 'utf8');
  assert.deepEqual(readExternalRows(bad, NOW), []);
  const noItems = path.join(d, 'noitems.json');
  fs.writeFileSync(noItems, JSON.stringify({ updatedAt: NOW.toISOString() }), 'utf8');
  assert.deepEqual(readExternalRows(noItems, NOW), []);
});

console.log('【外部镜像补测：边界】');
await ta('镜像恰好 7 天前 → 不挂陈旧提醒（>7 才挂，边界卡死）', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  const sevenAgo = new Date(NOW.getTime() - 7 * 86400000).toISOString();
  fs.writeFileSync(f, JSON.stringify({ updatedAt: sevenAgo, items: [{ id: 'b1', at: '2026-12-14 09:00' }] }), 'utf8');
  assert.equal((NOW - new Date(sevenAgo)) / 86400000, 7);
  const r = readExternalRows(f, NOW)[0];
  assert.doesNotMatch(r.status, /天前的，可能已变/);
});
await ta('lastRun 有值 → doneAt 原样带出；缺省 → 空串兜底', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  fs.writeFileSync(f, JSON.stringify({
    updatedAt: NOW.toISOString(),
    items: [
      { id: 'd1', at: '2026-12-14 09:00', lastRun: '2026-12-13 09:01' },
      { id: 'd2', at: '2026-12-14 09:00' },
    ],
  }), 'utf8');
  const rows = readExternalRows(f, NOW);
  assert.equal(rows[0].tone, 'ok');
  assert.equal(rows[0].doneAt, '2026-12-13 09:01');
  assert.equal(rows[1].doneAt, '');
});
await ta('at 在未来 → wait；at 在过去 → due 且晚分钟按差值算', async () => {
  const d = tmpDir();
  const f = path.join(d, 'ext.json');
  fs.writeFileSync(f, JSON.stringify({
    updatedAt: NOW.toISOString(),
    items: [
      { id: 'p1', at: '2026-12-13 12:30' },
      { id: 'p2', at: '2026-12-13 11:30' },
    ],
  }), 'utf8');
  const rows = readExternalRows(f, NOW);
  assert.equal(rows[0].tone, 'wait');
  assert.equal(rows[1].tone, 'due');
  assert.match(rows[1].status, /晚了 30 分钟/);
});

console.log('【外部镜像补测：幂等（只读端点重复调用不累积）】');
await ta('连调两次 handler：两次 total/rows 一致，源文件不被改写', async () => {
  const h = harness();
  const stateDir = path.join(h.dir, '.task-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const tasksFile = path.join(h.dir, 'trae-tasks.jsonl');
  fs.writeFileSync(tasksFile, JSON.stringify({ id: 't1', trigger: { type: 'always' } }) + '\n', 'utf8');
  const extFile = path.join(h.dir, 'ext.json');
  fs.writeFileSync(extFile, JSON.stringify({ updatedAt: NOW.toISOString(), items: [{ id: 'x1', at: '2026-12-14 09:00' }] }), 'utf8');
  const before = fs.readFileSync(extFile, 'utf8');
  const envVars = {
    TRAE_TASKS_FILE: tasksFile, TRAE_STATE_DIR: stateDir,
    TRAE_RUNS_FILE: path.join(stateDir, 'runs.jsonl'), TRAE_EXTERNAL_FILE: extFile,
  };
  const saved = {};
  for (const k of Object.keys(envVars)) { saved[k] = process.env[k]; process.env[k] = envVars[k]; }
  try {
    await h.run();
    await h.run();
  } finally {
    for (const k of Object.keys(envVars)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[0].body.total, h.sent[1].body.total);
  assert.equal(h.sent[0].body.rows.length, h.sent[1].body.rows.length);
  assert.deepEqual(h.sent[0].body.rows, h.sent[1].body.rows);
  assert.equal(fs.readFileSync(extFile, 'utf8'), before);
});

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
if (fail) process.exit(1);