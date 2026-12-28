// 管家「观测清单」段直测（2026-12-17）—— node --test scripts/test-butler-watchlist.mjs
//
// 为什么要单独写：这段原在 scripts/butler.mjs 里，只被「真跑一次巡检」顺带覆盖；
// 12-17 把它整段搬进 scripts/butler-watchlist.mjs（butler 撞 1200 行线），
// 搬迁本身不改判断逻辑，但判断逻辑此后没有第二个人盯着——这里把六类 check
// （log-absent / log-present / file-exists / json-file / http-json / 未知类型）
// 与归档、dry-run、CLI 增删查全部钉死。
//
// 全部 mkdtemp 隔离：临时 DIR、临时日志、临时 http 服务；不碰真实 watchlist。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

import { makeWatchlist } from './butler-watchlist.mjs';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'butler-watch-'));

function harness(opts = {}) {
  const dir = opts.dir ?? mk();
  const root = opts.root ?? mk();
  let fakeArgv = ['node', 'butler.mjs'];
  const checks = [];
  const needs = [];
  const heals = [];
  const ctx = { raw: {} };
  const w = makeWatchlist({
    DIR: dir,
    ROOT: root,
    CONFIG: path.join(root, 'config.json'),
    readJson: (p) => {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
    },
    writeJson: (p, obj) => fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8'),
    iso: () => '2026-12-17T00:00:00.000Z',
    check: (id, title, state, detail) => checks.push({ id, title, state, detail }),
    need: (id, title, impact) => needs.push({ id, title, impact }),
    heal: (action, detail) => heals.push({ action, detail }),
    isDry: () => opts.dry === true,
    argv: () => fakeArgv,
  });
  return {
    ...w, dir, root, checks, needs, heals, ctx,
    setArgv: (a) => { fakeArgv = ['node', 'butler.mjs', ...a]; },
  };
}

const writeWatch = (dir, items) => fs.writeFileSync(
  path.join(dir, 'watchlist.json'),
  JSON.stringify({ version: 1, items }, null, 2),
  'utf8',
);

const evalOne = async (h, item) => {
  writeWatch(h.dir, [item]);
  await h.inspectWatchlist(h.ctx);
  return { row: h.ctx.raw.watch[0], checks: h.checks, needs: h.needs, heals: h.heals };
};

test('空清单：记一条 OK，不写盘', async () => {
  const h = harness();
  await h.inspectWatchlist(h.ctx);
  assert.equal(h.checks.length, 1);
  assert.equal(h.checks[0].state, 'OK');
  assert.match(h.checks[0].detail, /无登记项/);
});

test('log-absent：命中 2 次、阈值 0 → ALERT，并进 need', async () => {
  const h = harness();
  fs.writeFileSync(path.join(h.root, 'a.log'), 'x err 1\ny err 2\nz ok\n', 'utf8');
  const r = await evalOne(h, {
    id: 'e1', title: '错误行', check: { type: 'log-absent', file: 'a.log', pattern: 'err' },
  });
  assert.equal(r.row.state, 'ALERT');
  assert.equal(r.row.detail.includes('命中 2 次'), true);
  assert.equal(h.needs.length, 1);
  assert.equal(h.checks.at(-1).state, 'WARN');
});

test('log-absent：maxHits 给到 2 就 OK', async () => {
  const h = harness();
  fs.writeFileSync(path.join(h.root, 'a.log'), 'x err 1\ny err 2\n', 'utf8');
  const r = await evalOne(h, {
    id: 'e2', title: '错误行', check: { type: 'log-absent', file: 'a.log', pattern: 'err', maxHits: 2 },
  });
  assert.equal(r.row.state, 'OK');
  assert.equal(h.needs.length, 0);
});

test('log-present：没有命中 → WARN（可能还没跑到，不算红）', async () => {
  const h = harness();
  fs.writeFileSync(path.join(h.root, 'a.log'), 'nothing\n', 'utf8');
  const r = await evalOne(h, {
    id: 'e3', title: '该出现的行', check: { type: 'log-present', file: 'a.log', pattern: 'started' },
  });
  assert.equal(r.row.state, 'WARN');
  assert.equal(h.needs.length, 0);
});

test('log-*：监控文件不存在 → SKIP', async () => {
  const h = harness();
  const r = await evalOne(h, {
    id: 'e4', title: '缺文件', check: { type: 'log-absent', file: 'nope.log', pattern: 'x' },
  });
  assert.equal(r.row.state, 'SKIP');
});

test('log-absent + tail：只看末 N 行，早先的命中不算', async () => {
  const h = harness();
  fs.writeFileSync(path.join(h.root, 'b.log'), 'err old\nerr old2\nok\nok\n', 'utf8');
  const r = await evalOne(h, {
    id: 'e5', title: '末两行', check: { type: 'log-absent', file: 'b.log', pattern: 'err', tail: 2 },
  });
  assert.equal(r.row.state, 'OK');
  assert.match(r.row.detail, /命中 0 次/);
});

test('file-exists：存在 OK；expect:false 却存在 → ALERT', async () => {
  const h = harness();
  fs.writeFileSync(path.join(h.root, 'c.txt'), 'x', 'utf8');
  let r = await evalOne(h, { id: 'f1', title: '该有', check: { type: 'file-exists', file: 'c.txt' } });
  assert.equal(r.row.state, 'OK');
  r = await evalOne(h, { id: 'f2', title: '该没', check: { type: 'file-exists', file: 'c.txt', expect: false } });
  assert.equal(r.row.state, 'ALERT');
  r = await evalOne(h, { id: 'f3', title: '该没', check: { type: 'file-exists', file: 'gone.txt', expect: false } });
  assert.equal(r.row.state, 'OK');
});

test('json-file：缺文件 / 解析失败 / 字段缺失 / 超阈 四种判定', async () => {
  const h = harness();
  let r = await evalOne(h, { id: 'j0', title: '缺', check: { type: 'json-file', file: 'nope.json' } });
  assert.equal(r.row.state, 'ALERT');
  assert.match(r.row.detail, /证据文件不存在/);

  fs.writeFileSync(path.join(h.root, 'bad.json'), '{oops', 'utf8');
  r = await evalOne(h, { id: 'j1', title: '坏', check: { type: 'json-file', file: 'bad.json' } });
  assert.equal(r.row.state, 'ALERT');
  assert.match(r.row.detail, /解析失败/);

  fs.writeFileSync(path.join(h.root, 'ok.json'), JSON.stringify({ a: { b: 5 } }), 'utf8');
  r = await evalOne(h, { id: 'j2', title: '缺字段', check: { type: 'json-file', file: 'ok.json', pick: 'a.x' } });
  assert.equal(r.row.state, 'SKIP');

  r = await evalOne(h, { id: 'j3', title: '超阈', check: { type: 'json-file', file: 'ok.json', pick: 'a.b', lte: 3 } });
  assert.equal(r.row.state, 'ALERT');
  r = await evalOne(h, { id: 'j4', title: '达标', check: { type: 'json-file', file: 'ok.json', pick: 'a.b', gte: 5 } });
  assert.equal(r.row.state, 'OK');
  r = await evalOne(h, { id: 'j5', title: '等值', check: { type: 'json-file', file: 'ok.json', pick: 'a.b', eq: 5 } });
  assert.equal(r.row.state, 'OK');
  r = await evalOne(h, { id: 'j6', title: '等值不符', check: { type: 'json-file', file: 'ok.json', pick: 'a.b', eq: 6 } });
  assert.equal(r.row.state, 'ALERT');
});

test('json-file + maxAgeHours：证据过期比证据变差更该报', async () => {
  const h = harness();
  const p = path.join(h.root, 'old.json');
  fs.writeFileSync(p, JSON.stringify({ v: 1 }), 'utf8');
  const old = Date.now() - 48 * 3600_000;
  fs.utimesSync(p, old / 1000, old / 1000);
  const r = await evalOne(h, {
    id: 'j7', title: '过期证据', check: { type: 'json-file', file: 'old.json', pick: 'v', maxAgeHours: 24 },
  });
  assert.equal(r.row.state, 'ALERT');
  assert.match(r.row.detail, /未更新/);
});

test('http-json：exists / arrayEvery / arrayNonEmpty 三种断言 + url 为空 SKIP', async () => {
  const h = harness();
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ dsh: { up: true, tiers: [{ q: 5 }, { q: 9 }], list: [1] } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await evalOne(h, {
      id: 'h1', title: '有值', check: { type: 'http-json', url: `${base}/s`, pick: 'dsh.up' },
    });
    assert.equal(r.row.state, 'OK');
    r = await evalOne(h, {
      id: 'h2', title: '每项都够',
      check: { type: 'http-json', url: `${base}/s`, pick: 'dsh.tiers', assert: { kind: 'arrayEvery', field: 'q', gt: 1 } },
    });
    assert.equal(r.row.state, 'OK');
    r = await evalOne(h, {
      id: 'h3', title: '有一项不够',
      check: { type: 'http-json', url: `${base}/s`, pick: 'dsh.tiers', assert: { kind: 'arrayEvery', field: 'q', gt: 6 } },
    });
    assert.equal(r.row.state, 'ALERT');
    r = await evalOne(h, {
      id: 'h4', title: '非空', check: { type: 'http-json', url: `${base}/s`, pick: 'dsh.list', assert: { kind: 'arrayNonEmpty' } },
    });
    assert.equal(r.row.state, 'OK');
    r = await evalOne(h, { id: 'h5', title: 'url 空', check: { type: 'http-json', url: '' } });
    assert.equal(r.row.state, 'SKIP');
  } finally {
    // 必须等 close 回调 + 踢掉 keep-alive 连接：整批并行时这台 http server 若还挂着
    // 句柄，测试进程退出会与 runner 的 IPC 回传抢时序，症状是整批报
    // "Unable to deserialize cloned data"、单跑却全绿。
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('未知 check 类型 → SKIP，不炸', async () => {
  const h = harness();
  const r = await evalOne(h, { id: 'u1', title: '未知', check: { type: 'no-such-kind' } });
  assert.equal(r.row.state, 'SKIP');
  assert.match(r.row.detail, /未知检查类型/);
});

test('取值时抛异常 → ERROR（不把整轮巡检带崩）', async () => {
  const h = harness();
  const r = await evalOne(h, { id: 'x1', title: '坏正则', check: { type: 'log-absent', file: '../etc/passwd', pattern: '(' } });
  assert.equal(['ERROR', 'SKIP'].includes(r.row.state), true);
});

test('到期归档：OK 项过期后写 archive 并从清单移除；dry-run 不动盘', async () => {
  const h = harness();
  fs.writeFileSync(path.join(h.root, 'z.log'), 'ok\n', 'utf8');
  writeWatch(h.dir, [
    { id: 'd1', title: '到期项', expireAt: '2026-01-01T00:00:00Z', check: { type: 'log-absent', file: 'z.log', pattern: 'err' } },
  ]);
  await h.inspectWatchlist(h.ctx);
  const archive = fs.readFileSync(path.join(h.dir, 'watchlist-archive.jsonl'), 'utf8').trim();
  assert.match(archive, /到期项/);
  const after = JSON.parse(fs.readFileSync(path.join(h.dir, 'watchlist.json'), 'utf8'));
  assert.equal(after.items.length, 0);
  assert.equal(h.heals.length, 1);

  const h2 = harness({ dry: true });
  fs.writeFileSync(path.join(h2.root, 'z.log'), 'ok\n', 'utf8');
  writeWatch(h2.dir, [
    { id: 'd2', title: '到期项', expireAt: '2026-01-01T00:00:00Z', check: { type: 'log-absent', file: 'z.log', pattern: 'err' } },
  ]);
  await h2.inspectWatchlist(h2.ctx);
  assert.equal(fs.existsSync(path.join(h2.dir, 'watchlist-archive.jsonl')), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h2.dir, 'watchlist.json'), 'utf8')).items.length, 1);
});

test('watchCli：非清单参数返回 false；增/列/删走完一圈', () => {
  const h = harness();
  // 2026-12-19：这里原来 finally 里硬写 process.exitCode = 0。node:test 在 coverage 模式下
  // 会把子进程 exitCode 一并回传，中途动它会让 runner 收到不完整消息（整批报
  // `Unable to deserialize cloned data`，单跑却全绿）——同一个坑本文件 L274 那条注释里记过，
  // 当时只把「设 1」那条改成了起子进程，这条「设 0」漏了。改成还原进入时的值。
  const exitBefore = process.exitCode;
  try {
    assert.equal(h.watchCli(), false);

    h.setArgv(['--watch-add', JSON.stringify({
      id: 'w1', title: '临时项', check: { type: 'file-exists', file: 'x' },
    })]);
    assert.equal(h.watchCli(), true);
    let saved = JSON.parse(fs.readFileSync(path.join(h.dir, 'watchlist.json'), 'utf8'));
    assert.equal(saved.items.length, 1);

    // 同 id 再登记 = 覆盖，不新增
    h.setArgv(['--watch-add', JSON.stringify({
      id: 'w1', title: '改名了', check: { type: 'file-exists', file: 'y' },
    })]);
    h.watchCli();
    saved = JSON.parse(fs.readFileSync(path.join(h.dir, 'watchlist.json'), 'utf8'));
    assert.equal(saved.items.length, 1);
    assert.equal(saved.items[0].title, '改名了');

    h.setArgv(['--watch-remove', 'w1']);
    h.watchCli();
    saved = JSON.parse(fs.readFileSync(path.join(h.dir, 'watchlist.json'), 'utf8'));
    assert.equal(saved.items.length, 0);
  } finally {
    process.exitCode = exitBefore;
  }
});

// 错误路径的 exitCode=1 不能用「改本进程 process.exitCode」来测：
// node:test 在 coverage 模式下会把子进程的 exitCode 一并回传，中途设 1
// 会让 runner 收到不完整消息（整批时报 Unable to deserialize cloned data，
// 单跑却全绿）。这里改成真起一个子进程跑 CLI——坏参数本来就不落盘，安全。
test('watchCli 错误路径：缺参数 / 坏 JSON / 缺必填 → 退出码 1', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const cases = [['--watch-add'], ['--watch-add', '{oops'], ['--watch-add', '{"id":"a"}']];
  for (const c of cases) {
    const r = spawnSync(process.execPath, ['scripts/butler.mjs', ...c], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 1, `${c.join(' ')} 应退出 1，实际 ${r.status}`);
    assert.match(`${r.stderr}${r.stdout}`, /用法|解析失败|必须有/);
  }
});