// createSocialLegacyRoutes 的装配 + 行为断言。
// 重点不是「跑通」，而是 POST /api/social 那一大段 clamp 一条都不能搬丢：
// 概率填成 5、min>max、contextWindow 填 999 都不会报错，只会让社交引擎按错的方式安静地跑。

import assert from 'node:assert/strict';
import { createSocialLegacyRoutes } from '../src/console-routes/console-routes-social-legacy.js';

function makeDeps(over = {}) {
  const sent = [];
  const writes = [];
  const logs = [];
  const social = {
    pendingSummaries: new Map([['group:1', { items: [1, 2, 3] }]]),
    states: new Map([['group:1', { phase: 'active' }]]),
    recentMessages: new Map([['private:2', []]])
  };
  const deps = {
    sendJson: (b, c) => sent.push({ b, c }),
    readBody: async () => ({}),
    cfg: { social: { triggerProbability: 0.3 } },
    ROOT: 'D:/fake',
    path: { join: (...x) => x.join('/') },
    readConfigObject: () => ({ social: { keep: 1 } }),
    atomicWriteJson: (f, o) => writes.push({ f, o }),
    log: (m) => logs.push(m),
    social,
    enterActive: (k) => logs.push(`active:${k}`),
    leaveActive: (k) => logs.push(`idle:${k}`),
    flushSummaries: async (k) => logs.push(`flush:${k}`),
    buildRelationsGraph: (args) => ({ ok: true, ...args }),
    tierStore: { snapshot: () => ['t1'] },
    axesStore: { snapshot: () => ['a1'] },
    affinityStore: { snapshot: () => ({ people: { p: 1 } }) },
    ...over
  };
  return { deps, sent, writes, logs };
}

const urlOf = (p, q = '') => ({ pathname: p, searchParams: new URLSearchParams(q) });

// 1. 不属于这 5 条的一律 false（该它管的吞掉下游就完了）
{
  const { deps } = makeDeps();
  const h = createSocialLegacyRoutes(deps);
  assert.equal(h({ req: { method: 'GET' }, url: urlOf('/api/diary') }), false);
  assert.equal(h({ req: { method: 'POST' }, url: urlOf('/api/socialV2/config') }), false);
  assert.equal(h({ req: { method: 'DELETE' }, url: urlOf('/api/social') }), false);
  assert.equal(h({ req: { method: 'GET' }, url: urlOf('/api/social/flush') }), false, 'flush 只认 POST');
}

// 2. GET /api/social：配置 + 待汇总条数 + 各会话阶段（states 与 recentMessages 取并集）
{
  const { deps, sent } = makeDeps();
  const h = createSocialLegacyRoutes(deps);
  assert.equal(h({ req: { method: 'GET' }, url: urlOf('/api/social') }), true);
  const out = sent[0].b;
  assert.deepEqual(out.pendingSummaries, { 'group:1': 3 });
  assert.equal(out.states['group:1'].phase, 'active');
  assert.equal(out.states['private:2'].phase, 'idle', '只在 recentMessages 里的会话也要出现，默认 idle');
  assert.equal(out.config.triggerProbability, 0.3);
}

// 3. POST /api/social：废弃字段被清掉
{
  const { deps, writes } = makeDeps({
    readBody: async () => ({ burstProbability: 0.9, followUpEnabled: true, keep: 2 })
  });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  const out = writes[0].o.social;
  assert.equal(out.burstProbability, undefined, '废弃字段必须清掉');
  assert.equal(out.followUpEnabled, undefined);
  assert.equal(out.keep, 2, '文件里原有字段要保留');
}

// 4. 概率 clamp 到 0~1
{
  const { deps, writes } = makeDeps({
    readBody: async () => ({ triggerProbability: 5, skipProbability: -3, surrenderProbability: 'abc' })
  });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  const out = writes[0].o.social;
  assert.equal(out.triggerProbability, 1);
  assert.equal(out.skipProbability, 0);
  assert.ok(Number.isNaN(out.surrenderProbability), '非数字原样（原逻辑不兜 NaN，不许多加）');
}

// 5. contextWindow 限制 1~100 且取整
{
  const { deps, writes } = makeDeps({ readBody: async () => ({ contextWindow: 999 }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  assert.equal(writes[0].o.social.contextWindow, 100);
}
{
  const { deps, writes } = makeDeps({ readBody: async () => ({ contextWindow: 0 }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  assert.equal(writes[0].o.social.contextWindow, 1);
}

// 6. min > max 自动交换（手填反了不该让引擎崩）
{
  const { deps, writes } = makeDeps({
    readBody: async () => ({ activeCheckMinMs: 9000, activeCheckMaxMs: 1000 })
  });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  const out = writes[0].o.social;
  assert.equal(out.activeCheckMinMs, 1000);
  assert.equal(out.activeCheckMaxMs, 9000);
}

// 6b. 数值字段填 0 是合法的（`n >= 0` 写成 `> 0` 会把 0 当成非法、留在字符串态）
{
  // 用字符串 '0'：控件回传的就是字符串，只有 `n >= 0` 这一支会把它归一成数字 0；
  // 改成 `> 0` 时 '0' 会被当成非法原样留着，下游按字符串比较就会算错。
  const { deps, writes } = makeDeps({ readBody: async () => ({ idleWindowMs: '0' }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  assert.equal(writes[0].o.social.idleWindowMs, 0, "字符串 '0' 要归一成数字 0，不是原样保留");
}

// 6c. 非负 clamp 不能把正值打成 0（`Math.max(0, Number(x) || 0)` 的 `||` 写成 `&&`）
{
  const { deps, writes } = makeDeps({ readBody: async () => ({ burstIntervalMinMs: 5000 }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  assert.equal(writes[0].o.social.burstIntervalMinMs, 5000, '填了 5000 就该是 5000，不能被 clamp 成 0');
}

// 7. 布尔字段真转布尔（"false" 字符串必须变成 true，这是原逻辑的行为，不许"改进"）
{
  const { deps, writes } = makeDeps({ readBody: async () => ({ burstEnabled: 'false', proactiveEnabled: 0 }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  assert.equal(writes[0].o.social.burstEnabled, true);
  assert.equal(writes[0].o.social.proactiveEnabled, false);
}

// 8. mustReplyKeywords 转字符串数组；写盘后内存 cfg 立刻跟上
{
  const { deps, writes, logs } = makeDeps({ readBody: async () => ({ mustReplyKeywords: [1, 2] }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social') });
  assert.deepEqual(writes[0].o.social.mustReplyKeywords, ['1', '2']);
  assert.deepEqual(deps.cfg.social.mustReplyKeywords, ['1', '2'], '内存必须回灌');
  assert.ok(logs.includes('控制台：社交配置已更新'));
}

// 9. 配置损坏 → 外抛，一次都不写盘
{
  const { deps, writes } = makeDeps({
    readConfigObject: () => { throw new Error('config.json 解析失败'); },
    readBody: async () => ({ triggerProbability: 0.5 })
  });
  const h = createSocialLegacyRoutes(deps);
  await assert.rejects(() => h({ req: { method: 'POST' }, url: urlOf('/api/social') }), /解析失败/);
  assert.equal(writes.length, 0);
}

// 10. POST /api/social/state：key 空 400；active/idle 分别走对应函数；非法 phase 400
{
  const { deps, sent } = makeDeps();
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social/state'), req2: null });
  assert.equal(sent.at(-1).c, 400, 'body 里没 key 必须 400');
}
{
  const { deps, logs, sent } = makeDeps({ readBody: async () => ({ key: 'group:1', phase: 'active' }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social/state') });
  assert.ok(logs.includes('active:group:1'));
  assert.equal(sent.at(-1).b.phase, 'active');
}
{
  const { deps, logs } = makeDeps({ readBody: async () => ({ key: 'k', phase: 'idle' }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social/state') });
  assert.ok(logs.includes('idle:k'));
}
{
  const { deps, sent } = makeDeps({ readBody: async () => ({ key: 'k', phase: 'whatever' }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social/state') });
  assert.equal(sent.at(-1).c, 400);
}

// 11. POST /api/social/flush：key 透传，无 key 传 null
{
  const { deps, logs } = makeDeps({ readBody: async () => ({ key: 'group:1' }) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social/flush') });
  assert.ok(logs.includes('flush:group:1'));
}
{
  const { deps, logs } = makeDeps({ readBody: async () => ({}) });
  const h = createSocialLegacyRoutes(deps);
  await h({ req: { method: 'POST' }, url: urlOf('/api/social/flush') });
  assert.ok(logs.includes('flush:null'), '没 key 必须传 null 不是 undefined');
}

// 12. GET /api/relations：默认 limit 400，三个 store 各自兜底
{
  const { deps, sent } = makeDeps();
  const h = createSocialLegacyRoutes(deps);
  h({ req: { method: 'GET' }, url: urlOf('/api/relations') });
  assert.equal(sent[0].b.limit, 400);
  assert.deepEqual(sent[0].b.tiers, ['t1']);
}
{
  const { deps, sent } = makeDeps({ tierStore: { snapshot: () => { throw new Error('坏了'); } } });
  const h = createSocialLegacyRoutes(deps);
  h({ req: { method: 'GET' }, url: urlOf('/api/relations', 'limit=10') });
  assert.equal(sent.at(-1).b.limit, 10);
  assert.deepEqual(sent.at(-1).b.tiers, [], '单个 store 坏了只降级它自己');
}
{
  const { deps, sent } = makeDeps({ buildRelationsGraph: () => { throw new Error('炸了'); } });
  const h = createSocialLegacyRoutes(deps);
  h({ req: { method: 'GET' }, url: urlOf('/api/relations') });
  assert.equal(sent[0].c, 500);
  assert.match(sent[0].b.error, /关系网构建失败/);
}

console.log('✓ test-social-legacy-routes：12 组断言通过');