// /api/butler/* 的功能校验（第九刀）。
//
// 这里用真实临时目录而不是 stub fs：latest.json / latest.md 的读取路径本身就是要验的
// （路径拼错、目录不存在都会表现成「管家尚未运行过」，光看状态码分不清）。
// execFile 是注入的，所以 POST /api/butler/run 不会真起巡检子进程。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createButlerRoutes, REQUIRED_DEPS } from '../src/console-routes/console-routes-butler.js';
import { readRouteTable } from './lib/bridge-source.mjs';

const requireFromRepo = createRequire(new URL('../package.json', import.meta.url));
const acorn = requireFromRepo('acorn');

function makeDeps(over = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'butler-test-'));
  const spy = { json: [], flushed: 0, args: null };
  const deps = {
    sendJson: (obj, status = 200) => { spy.json.push({ obj, status }); },
    readBody: async () => over.body ?? {},
    flushButlerNotification: async () => { spy.flushed += 1; },
    readJsonSafe: (p, dflt) => {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; }
    },
    STATE_DIR: stateDir,
    ROOT: stateDir,
    execFile: (cmd, args, _opts, cb) => {
      spy.args = { cmd, args };
      const out = over.stdout ?? '{"ok":true}';
      cb(over.execErr ?? null, out, over.stderr ?? '');
    },
  };
  return { deps: { ...deps, ...(over.deps || {}) }, spy, stateDir };
}

const call = (deps, method, pathname) =>
  createButlerRoutes(deps)({ req: { method, headers: {} }, url: new URL(`http://127.0.0.1${pathname}`) });

const writeButler = (stateDir, name, content) => {
  fs.mkdirSync(path.join(stateDir, 'butler'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'butler', name), content);
};

test('接线：实参键名与 REQUIRED_DEPS 完全一致', () => {
  const code = readRouteTable();
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  let argObj = null;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'CallExpression'
      && ((n.callee?.type === 'CallExpression' && n.callee.callee?.name === 'createButlerRoutes')
        || (n.callee?.type === 'MemberExpression' && n.callee.property?.name === 'createButlerRoutes'))) {
      argObj = n.arguments[0];
    }
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') walk(x); }
      else if (v && typeof v.type === 'string') walk(v);
    }
  };
  walk(ast);
  assert.ok(argObj, 'bridge.js 里找不到 createButlerRoutes 调用');
  const passed = argObj.properties.map((p) => p.key.name).sort();
  assert.deepEqual(passed, [...REQUIRED_DEPS].sort());
});

test('butler/latest：没有报告给 404 并带引导', async () => {
  const { deps, spy } = makeDeps();
  const hit = await call(deps, 'GET', '/api/butler/latest');
  assert.equal(hit, true);
  assert.equal(spy.json[0].status, 404);
  assert.equal(spy.json[0].obj.error, '管家尚未运行过');
  assert.match(spy.json[0].obj.hint, /butler\.mjs/);
  assert.equal(spy.flushed, 1, '每次读都顺手推一次 pending');
});

test('butler/latest：有报告时按 latest.ok 决定 ok，原样带回 report', async () => {
  const { deps, spy, stateDir } = makeDeps();
  writeButler(stateDir, 'latest.json', JSON.stringify({ ok: false, summary: 'x', items: [] }));
  await call(deps, 'GET', '/api/butler/latest');
  assert.equal(spy.json[0].status, 200);
  assert.equal(spy.json[0].obj.ok, false, '报告自己说失败就得说失败');
  assert.equal(spy.json[0].obj.report.summary, 'x');
});

test('butler/report：读到 markdown 就返回，读不到给 404', async () => {
  const { deps, spy, stateDir } = makeDeps();
  await call(deps, 'GET', '/api/butler/report');
  assert.equal(spy.json[0].status, 404);
  assert.equal(spy.json[0].obj.error, '尚未生成报告');

  writeButler(stateDir, 'latest.md', '# 今日巡检\n一切正常');
  await call(deps, 'GET', '/api/butler/report');
  assert.equal(spy.json[1].status, 200);
  assert.match(spy.json[1].obj.markdown, /今日巡检/);
});

test('butler/run：默认只跑一次不 auto 不 dry-run', async () => {
  const { deps, spy } = makeDeps({ body: {} });
  const hit = await call(deps, 'POST', '/api/butler/run');
  assert.equal(hit, true);
  assert.deepEqual(spy.args.args, ['scripts/butler.mjs', '--json', '--trigger', 'manual']);
  assert.equal(spy.flushed, 1);
});

test('butler/run：mode=auto 与 dryRun=true 各自追加开关', async () => {
  const { deps, spy } = makeDeps({ body: { mode: 'auto', dryRun: true } });
  await call(deps, 'POST', '/api/butler/run');
  assert.ok(spy.args.args.includes('--auto'));
  assert.ok(spy.args.args.includes('--dry-run'));
});

test('butler/run：子进程报 skipped 要透传（否则按钮显示已完成但拿的是旧结果）', async () => {
  const { deps, spy } = makeDeps({ body: {}, stdout: '{"skipped":true}' });
  await call(deps, 'POST', '/api/butler/run');
  assert.equal(spy.json[0].obj.skipped, true);
});

test('butler/run：子进程失败时 ok=false 且带截断后的错误', async () => {
  const { deps, spy, stateDir } = makeDeps({ body: {}, execErr: new Error('spawn failed') });
  writeButler(stateDir, 'latest.json', JSON.stringify({ ok: true }));
  await call(deps, 'POST', '/api/butler/run');
  const o = spy.json[0].obj;
  assert.equal(o.ok, false);
  assert.match(o.exec.error, /spawn failed/);
  assert.equal(o.exec.parsed, true);
});

test('butler/run：子进程吐的不是 JSON 时 parsed 必须是 false（!!stdout 会把任何非空输出都当成已解析）', async () => {
  const { deps, spy } = makeDeps({ body: {}, stdout: 'Traceback (most recent call last): boom' });
  await call(deps, 'POST', '/api/butler/run');
  assert.equal(spy.json[0].obj.exec.parsed, false);
});

test('butler/run：stderr 原样透传（读成「有值就返回空串」等于把子进程报错吞掉）', async () => {
  const { deps, spy } = makeDeps({ body: {}, stdout: '{}', stderr: 'ModuleNotFoundError: no module named xxx' });
  await call(deps, 'POST', '/api/butler/run');
  assert.equal(spy.json[0].obj.exec.stderr, 'ModuleNotFoundError: no module named xxx');
});

test('butler/run：没产出报告时 ok=false（哪怕子进程没报错）', async () => {
  const { deps, spy } = makeDeps({ body: {} });
  await call(deps, 'POST', '/api/butler/run');
  assert.equal(spy.json[0].obj.ok, false, '没有 latest.json 就是没跑成');
});

test('不匹配的路径与方法交回下游', async () => {
  const { deps, spy } = makeDeps();
  assert.equal(await call(deps, 'POST', '/api/butler/latest'), false, 'latest 只接受 GET');
  assert.equal(await call(deps, 'GET', '/api/butler/run'), false, 'run 只接受 POST');
  assert.equal(await call(deps, 'GET', '/api/whatever'), false);
  assert.equal(spy.json.length, 0);
});