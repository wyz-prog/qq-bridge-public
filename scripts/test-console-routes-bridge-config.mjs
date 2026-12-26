// 桥接自身配置端点的功能校验（第十刀）。
// 五条：POST /api/config/reload、GET /api/dsh/model、POST /api/dsh/effort、
//       GET /api/security、POST /api/security。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createBridgeConfigRoutes, REQUIRED_DEPS } from '../src/console-routes/console-routes-bridge-config.js';
import { readRouteTable } from './lib/bridge-source.mjs';

const requireFromRepo = createRequire(new URL('../package.json', import.meta.url));
const acorn = requireFromRepo('acorn');

const FALLBACK = ['low', 'medium', 'high'];

function makeDeps(over = {}) {
  const spy = { json: [], logs: [], written: null, reloaded: 0, epoch: 0, hardened: 0, catalogCalls: 0 };
  let inFlight = null;
  let stateDirHardened = over.hardened ?? null;
  const cfg = over.cfg ?? {
    allow: { private: ['p1'], groups: ['g1'] },
    deny: { private: [], groups: [] },
    ownerQQ: '10086',
    dsh: { provider: 'p', model: 'm', reasoningEffort: 'medium' },
    security: { interceptNotify: true },
  };
  const base = {
    reloadConfigIntoMemory: () => { spy.reloaded += 1; },
    sendJson: (obj, status = 200) => { spy.json.push({ obj, status }); },
    readBody: async () => over.body ?? {},
    withTimeout: async (p) => p,
    log: (m) => { spy.logs.push(m); },
    normalizeReasoningEffort: (v) => {
      if (!FALLBACK.includes(v)) throw new Error('思考强度无效');
      return v;
    },
    readConfigObject: () => JSON.parse(JSON.stringify(over.file ?? {})),
    atomicWriteJson: (_p, obj) => { spy.written = JSON.parse(JSON.stringify(obj)); },
    hardenStateDirAcl: () => { spy.hardened += 1; stateDirHardened = true; },
    unwrap: (x) => { if (x && x.ok === false) throw new Error('unwrap failed'); return x; },
    manualDirCommand: (p) => `icacls "${p}" /grant:r ...`,
    cfg,
    modelCatalogErrorLogged: new Set(),
    REASONING_EFFORT_OPTIONS: FALLBACK,
    REASONING_EFFORT_DEFAULT: 'medium',
    ROOT: 'D:/tmp/root',
    STATE_DIR: 'D:/tmp/state',
    getModelCatalogInFlight: () => inFlight,
    setModelCatalogInFlight: (v) => { inFlight = v; },
    bumpModelSelectionEpoch: () => { spy.epoch += 1; },
    getStateDirHardened: () => stateDirHardened,
    setStateDirHardened: (v) => { stateDirHardened = v; },
    _spy: spy,
    _setHardened: (v) => { stateDirHardened = v; },
    _inFlight: () => inFlight,
  };
  // 默认的 catalog 来源：走 over.catalog 决定成功/失败
  const catalogDeps = {
    fetchModelCatalog: async () => {
      spy.catalogCalls += 1;
      if (over.catalogError) throw new Error(over.catalogError);
      return over.catalog ?? null;
    },
  };
  return { deps: { ...base, ...catalogDeps, ...(over.deps || {}) }, spy };
}

const call = (deps, method, pathname) =>
  createBridgeConfigRoutes(deps)({ req: { method, headers: {} }, url: new URL(`http://127.0.0.1${pathname}`) });

test('接线：实参键名与 REQUIRED_DEPS 完全一致', () => {
  const code = readRouteTable();
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  let argObj = null;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'CallExpression'
      && ((n.callee?.type === 'CallExpression' && n.callee.callee?.name === 'createBridgeConfigRoutes')
        || (n.callee?.type === 'MemberExpression' && n.callee.property?.name === 'createBridgeConfigRoutes'))) {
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
  assert.ok(argObj, 'bridge.js 里找不到 createBridgeConfigRoutes 调用');
  assert.deepEqual(argObj.properties.map((p) => p.key.name).sort(), [...REQUIRED_DEPS].sort());
});

test('config/reload：重载后回报 allow/deny/ownerQQ', async () => {
  const { deps, spy } = makeDeps();
  const hit = await call(deps, 'POST', '/api/config/reload');
  assert.equal(hit, true);
  assert.equal(spy.reloaded, 1);
  assert.deepEqual(spy.json[0].obj.allow.groups, ['g1']);
  assert.equal(spy.json[0].obj.ownerQQ, '10086');
});

test('config/reload：重载抛错给 500 而不是崩掉整条链', async () => {
  const { deps, spy } = makeDeps({ deps: { reloadConfigIntoMemory: () => { throw new Error('json 坏了'); } } });
  await call(deps, 'POST', '/api/config/reload');
  assert.equal(spy.json[0].status, 500);
  assert.match(spy.json[0].obj.error, /json 坏了/);
});

test('dsh/model：DSH 没公布能力时退回内置清单，并标 fallback', async () => {
  const { deps, spy } = makeDeps({ catalog: null });
  await call(deps, 'GET', '/api/dsh/model');
  const o = spy.json[0].obj;
  assert.equal(o.catalogSource, 'fallback');
  assert.deepEqual(o.options, FALLBACK);
  assert.equal(o.provider, 'p');
  assert.equal(o.model, 'm');
  assert.equal(o.globalSideEffect, true, '必须明确告诉管理员会改 DSH 全局默认');
});

test('dsh/model：DSH 公布能力时以它为准，带上 labels 与 providerDefault', async () => {
  const catalog = {
    groups: [{
      id: 'p',
      models: [{
        id: 'm',
        reasoning: {
          defaultEffort: 'high',
          efforts: [
            { id: 'low', name: '低', description: '快' },
            { id: 'high', name: '高', description: '深' },
            { id: 'unknown-tier', name: 'X' },
          ],
        },
      }],
    }],
  };
  const { deps, spy } = makeDeps({ catalog });
  await call(deps, 'GET', '/api/dsh/model');
  const o = spy.json[0].obj;
  assert.equal(o.catalogSource, 'dsh');
  assert.deepEqual(o.options, ['low', 'high'], '内置清单里没有的档位要滤掉');
  assert.equal(o.labels.low.name, '低');
  assert.equal(o.providerDefault, 'high');
});

test('dsh/model：返回当前思考强度，不能把配置值丢掉换成默认', async () => {
  // cfg 必须与默认值不同（默认 'medium'）：两值相同的话 'high' && 'medium' 与 'high' || 'medium' 结果一样，杀不掉变异。
  const cfg = {
    allow: { private: [], groups: [] }, deny: { private: [], groups: [] }, ownerQQ: '',
    dsh: { provider: 'p', model: 'm', reasoningEffort: 'high' }, security: {},
  };
  const { deps, spy } = makeDeps({ cfg });
  await call(deps, 'GET', '/api/dsh/model');
  assert.equal(spy.json[0].obj.reasoningEffort, 'high');
});

test('dsh/model：同一条失败原因只记一次日志（控制台每次刷新都打这条）', async () => {
  const { deps, spy } = makeDeps({ catalogError: '网关超时' });
  await call(deps, 'GET', '/api/dsh/model');
  await call(deps, 'GET', '/api/dsh/model');
  await call(deps, 'GET', '/api/dsh/model');
  const hits = spy.logs.filter((m) => /读取 DSH 模型能力失败/.test(m));
  assert.equal(hits.length, 1, `应该只记一次，实际 ${hits.length} 次`);
  assert.equal(spy.json.length, 3, '三次都要正常返回 fallback');
});

test('dsh/model：并发请求复用在飞的 Promise，不重复打网关', async () => {
  let resolveCatalog;
  const gate = new Promise((r) => { resolveCatalog = r; });
  const { deps, spy } = makeDeps({
    deps: { fetchModelCatalog: () => { spy.catalogCalls += 1; return gate; } },
  });
  const p1 = call(deps, 'GET', '/api/dsh/model');
  const p2 = call(deps, 'GET', '/api/dsh/model');
  resolveCatalog(null);
  await Promise.all([p1, p2]);
  assert.equal(spy.catalogCalls, 1, '两次请求只该打一次网关');
  assert.equal(spy.json.length, 2);
});

test('dsh/model：结束后在飞标记要清空，下一轮能重新取', async () => {
  const { deps, spy } = makeDeps({ catalog: null });
  await call(deps, 'GET', '/api/dsh/model');
  assert.equal(deps._inFlight(), null, 'finally 必须把 in-flight 置空');
  await call(deps, 'GET', '/api/dsh/model');
  assert.equal(spy.catalogCalls, 2);
});

test('dsh/effort：非法值 400 且不写盘', async () => {
  const { deps, spy } = makeDeps({ body: { reasoningEffort: 'extreme' } });
  await call(deps, 'POST', '/api/dsh/effort');
  assert.equal(spy.json[0].status, 400);
  assert.equal(spy.written, null);
  assert.equal(spy.epoch, 0);
});

test('dsh/effort：合法值写 config.json + 内存 + 递增代号', async () => {
  const { deps, spy } = makeDeps({ body: { reasoningEffort: 'high' }, file: { dsh: { model: 'm' } } });
  await call(deps, 'POST', '/api/dsh/effort');
  assert.equal(spy.written.dsh.reasoningEffort, 'high');
  assert.equal(spy.written.dsh.model, 'm', '原有字段不能丢');
  assert.equal(deps.cfg.dsh.reasoningEffort, 'high');
  assert.equal(spy.epoch, 1);
  assert.equal(spy.json[0].obj.ok, true);
});

test('security GET：给出 security 与 state 目录加固状态', async () => {
  const { deps, spy } = makeDeps({ hardened: true });
  await call(deps, 'GET', '/api/security');
  const o = spy.json[0].obj;
  assert.deepEqual(o.security, { interceptNotify: true });
  assert.equal(o.stateDir.hardened, true);
  assert.equal(o.stateDir.path, 'D:/tmp/state');
  // manualCommand 按平台给：Windows 是 icacls，POSIX 是 chmod 700。
  // 原来只认 icacls，CI（ubuntu-latest）必红，而本地永远绿 —— 典型的平台单边断言。
  assert.match(
    o.stateDir.manualCommand,
    process.platform === 'win32' ? /icacls/ : /chmod 700/,
    process.platform === 'win32' ? 'Windows 上要给可复制的 icacls 命令' : 'POSIX 上要给 chmod 700',
  );
});

test('security POST：rehardenStateDir 走重试，重置后重新加固', async () => {
  const { deps, spy } = makeDeps({ body: { rehardenStateDir: true }, hardened: null });
  await call(deps, 'POST', '/api/security');
  assert.equal(spy.hardened, 1);
  assert.equal(spy.json[0].obj.ok, true);
  assert.equal(spy.json[0].obj.hardened, true);
});

test('security POST：普通更新合并进 config.json 并同步内存', async () => {
  const { deps, spy } = makeDeps({
    body: { interceptNotify: false },
    file: { security: { interceptNotify: true, extra: 'keep' } },
  });
  await call(deps, 'POST', '/api/security');
  assert.equal(spy.written.security.interceptNotify, false);
  assert.equal(spy.written.security.extra, 'keep', '未知字段要保留');
  assert.equal(deps.cfg.security.interceptNotify, false);
});

test('security POST：非布尔 interceptNotify 会被转成布尔（既有行为，未改）', async () => {
  // 原代码是：布尔直接留、其余 Boolean() 转换。注意 Boolean('false') === true ——
  // 也就是说传字符串 "false" 会开启拦截通知。这是搬家前就有的行为，本刀不改，
  // 只把它锁进测试：哪天要修，这条会先红，提醒这是有意的改动。
  const { deps, spy } = makeDeps({ body: { interceptNotify: 'false' } });
  await call(deps, 'POST', '/api/security');
  assert.equal(spy.written.security.interceptNotify, true);
});

test('不匹配的方法与路径交回下游', async () => {
  const { deps, spy } = makeDeps();
  assert.equal(await call(deps, 'GET', '/api/config/reload'), false);
  assert.equal(await call(deps, 'POST', '/api/dsh/model'), false);
  assert.equal(await call(deps, 'GET', '/api/securityx'), false);
  assert.equal(spy.json.length, 0);
});