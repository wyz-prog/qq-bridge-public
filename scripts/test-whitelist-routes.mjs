// 白名单路由的装配 + 行为断言。
// 这对端点是「谁能跟小吉说话」的唯一入口，所以断言重点不在「跑通」，
// 而在两条安全约束没被搬丢：配置损坏绝不回写、非法 ownerQQ 拒绝写入。

import assert from 'node:assert/strict';
import { createWhitelistRoutes } from '../src/console-routes/console-routes-whitelist.js';

function makeDeps(over = {}) {
  const log = [];
  const writes = [];
  const sent = [];
  const deps = {
    sendJson: (body, code) => { sent.push({ body, code }); },
    readBody: async () => ({}),
    cfg: { allow: { private: [1], groups: [2] }, deny: { private: [], groups: [] }, ownerQQ: 100 },
    ROOT: 'D:/fake-root',
    path: { join: (...xs) => xs.join('/') },
    readConfigObject: () => ({ allow: { private: [1], groups: [2] }, deny: { private: [], groups: [] }, ownerQQ: 100, other: 'keep-me' }),
    // 与 src/text-guards.js 的 normalizeOwnerQQ 同语义：空值→null，非正整数→抛
    normalizeOwnerQQ: (v) => {
      if (v === undefined || v === null) return null;
      const s = String(v).trim();
      if (!s) return null;
      if (!/^\d+$/.test(s)) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
      const n = Number(s);
      if (!Number.isSafeInteger(n) || n <= 0) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
      return n;
    },
    atomicWriteJson: (f, o) => { writes.push({ f, o }); },
    reconcileSessionPolicies: () => { log.push('reconcile'); },
    log: (m) => { log.push(m); },
    ...over
  };
  return { deps, log, writes, sent };
}

const urlOf = (p) => ({ pathname: p, searchParams: new URLSearchParams() });

// 1. 只认 /api/whitelist，别的路径一律 false（漏了这条会把下游全吃掉）
{
  const { deps } = makeDeps();
  const h = createWhitelistRoutes(deps);
  assert.equal(h({ req: { method: 'GET' }, url: urlOf('/api/whitelist2') }), false);
  assert.equal(h({ req: { method: 'GET' }, url: urlOf('/api/status') }), false);
  assert.equal(h({ req: { method: 'DELETE' }, url: urlOf('/api/whitelist') }), false, '未支持的方法必须交下游');
}

// 2. GET 返回内存里的 cfg（不是文件），且允许缺省
{
  const { deps, sent } = makeDeps();
  const h = createWhitelistRoutes(deps);
  assert.equal(h({ req: { method: 'GET' }, url: urlOf('/api/whitelist') }), true);
  assert.deepEqual(sent[0].body.allow, { private: [1], groups: [2] });
  assert.equal(sent[0].body.ownerQQ, 100);
}
{
  const { deps, sent } = makeDeps({ cfg: {} });
  const h = createWhitelistRoutes(deps);
  h({ req: { method: 'GET' }, url: urlOf('/api/whitelist') });
  assert.deepEqual(sent[0].body.allow, { private: [], groups: [] }, '缺省必须是空表不是 undefined');
  assert.equal(sent[0].body.ownerQQ, null);
}

// 3. POST 写盘 + 回灌内存 + 重算策略（三件必须都做，少一件就是「改了不生效」）
{
  const { deps, sent, writes, log } = makeDeps();
  const h = createWhitelistRoutes(deps);
  const ok = await h({
    req: { method: 'POST' },
    url: urlOf('/api/whitelist'),
    readBody: deps.readBody
  });
  assert.equal(await ok, true);
  assert.equal(writes.length, 1, '必须写一次盘');
  assert.equal(writes[0].o.other, 'keep-me', '文件里的其它字段必须原样保留，不许只剩白名单');
  assert.deepEqual(deps.cfg.allow, { private: [1], groups: [2] }, '内存必须跟着更新');
  assert.ok(log.includes('reconcile'), '必须重算会话策略');
  assert.equal(sent.at(-1).body.ok, true);
  // 2026-12-19：日志是事后唯一能查出「谁改了白名单」的证据，所以「有值就写值、没值写无」
  // 这两头都要断言 —— `x.join(',') || '无'` 被改成 `&&` 时，有值反而会被写成「无」。
  const line = log.find((m) => String(m).startsWith('控制台：白名单已更新'));
  assert.ok(line, '改白名单必须留一条日志');
  assert.match(line, /群: 2/, '有群号就得写群号，不能一律写「无」');
  assert.match(line, /私聊: 1/);
  assert.match(line, /管理员: 100/);
}

// 3b. 白名单被清空时，日志要写「无」而不是留空（空串让人分不清是「没传」还是「清空了」）
{
  const { deps, log } = makeDeps({ readBody: async () => ({ allow: { private: [], groups: [] }, ownerQQ: null }) });
  const h = createWhitelistRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/whitelist') });
  const line = log.find((m) => String(m).startsWith('控制台：白名单已更新'));
  assert.match(line, /群: 无/, line);
  assert.match(line, /私聊: 无/, line);
  assert.match(line, /管理员: 未设置/, line);
}

// 4. 去重 + 非数字清洗 + 保持顺序
{
  const body = { allow: { private: ['1', 1, '2', 'x', null], groups: [] } };
  const { deps, writes } = makeDeps({ readBody: async () => body });
  const h = createWhitelistRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/whitelist') });
  assert.deepEqual(writes[0].o.allow.private, [1, 2], '要去重、丢掉非数字');
}

// 5. 非法 ownerQQ → 400 且一个字都不写
{
  const { deps, sent, writes } = makeDeps({ readBody: async () => ({ ownerQQ: 'abc' }) });
  const h = createWhitelistRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/whitelist') });
  assert.equal(writes.length, 0, '非法值必须拒绝写入');
  assert.equal(sent.at(-1).code, 400);
  assert.equal(sent.at(-1).body.ok, false);
}

// 6. ownerQQ 空值 = 清除管理员（fail-closed），不是「保持不变」
{
  const { deps, writes, sent } = makeDeps({ readBody: async () => ({ ownerQQ: '' }) });
  const h = createWhitelistRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/whitelist') });
  assert.equal(writes[0].o.ownerQQ, null, '空值要落成 null');
  assert.equal(sent.at(-1).body.ownerQQ, null);
}

// 7. 配置损坏 → 抛给外层，绝不回写（这是「配置不被清空」的唯一保障）
{
  const { deps, writes } = makeDeps({
    readConfigObject: () => { throw new Error('config.json 解析失败'); },
    readBody: async () => ({ allow: { private: [], groups: [] } })
  });
  const h = createWhitelistRoutes(deps);
  await assert.rejects(
    () => h({ req: { method: 'POST' }, url: urlOf('/api/whitelist') }),
    /config\.json 解析失败/,
    '损坏必须外抛，让外层 catch 兜'
  );
  assert.equal(writes.length, 0, '损坏时一次都不能写盘');
}

console.log('✓ test-whitelist-routes：7 组断言通过');