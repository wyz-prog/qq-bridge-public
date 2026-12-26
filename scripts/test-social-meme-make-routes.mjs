// 造表情（make-meme）+ AI 收藏表情（collect-sticker）行为测试。
// 盯六处静默错：
//   ① currentMode 被按值传入 → 构造时快照，切模式后永远 403
//   ② 同会话已在画时没走 reused 分支 → 排第二张，重复烧额度还连发两张
//   ③ send:true 跳过了群发送预算 → 画好了发不出去
//   ④ 收藏次数先调上游后预占 → 并发调用绕过限频
//   ⑤ 上游失败没有回滚预占位 → 一次失败永久占掉一分钟额度
//   ⑥ collect.enabled=false 被当成「不限」 → 关了功能还能偷图
import assert from 'node:assert/strict';
import { createSocialMemeMakeRoutes } from '../src/console-routes/console-routes-social-meme-make.js';

let pass = 0;
async function okAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

function mk(over = {}) {
  const calls = { send: [], pruned: 0, saved: 0, ran: [], logs: [], acts: [], savedState: 0 };
  const jobs = new Map();
  if (over.runningJob) jobs.set(over.runningJob.jobId, over.runningJob);
  const state = over.state ?? { stickerCollectTimes: over.times ?? [] };
  let mode = over.mode ?? 'reserved2';
  const d = {
    sendJson: (b, st) => calls.send.push({ body: JSON.parse(JSON.stringify(b)), status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    getMode: () => mode,
    setMode: (m) => { mode = m; },
    groupBudgetSendError: () => (over.budgetDenied ? '本群这一回合的发送额度用完了' : null),
    memeJobs: jobs,
    pruneMemeJobs: () => { calls.pruned += 1; },
    saveMemeJobs: () => { calls.saved += 1; },
    runMemeJobV2: (job) => { calls.ran.push(job.jobId); },
    stickerEnabled: () => over.stickerEnabled !== false,
    getSocialV2State: () => state,
    saveSocialV2State: () => { calls.savedState += 1; },
    collectStickerV2: async (k, ref, remark) => {
      if (over.collectThrows) throw new Error('上游返回 404：消息里没有图片');
      return { emojiId: 'e-1', remark, entry: { id: 'e-1', desc: 'x' } };
    },
    getCfg: () => ({
      socialV2: {
        sticker: {
          collect: over.collectCfg ?? { enabled: true, maxPerMinute: 3, maxPerHour: 20 },
        },
      },
    }),
    log: (m) => calls.logs.push(m),
    appendActivity: (m) => calls.acts.push(m),
  };
  const routes = createSocialMemeMakeRoutes(d);
  const defaultHeaders = over.headers ?? {};
  const call = async (method, p, { headers = defaultHeaders, body } = {}) => {
    const fn = routes[`${method} ${p}`];
    if (!fn) throw new Error(`路由不存在：${method} ${p}`);
    void body;
    await fn({ req: { method, headers }, url: new URL(`http://x${p}`) });
    return calls.send[calls.send.length - 1];
  };
  return { calls, routes, call, jobs, d, state };
}

const TOK = { 'x-agent-token': 'good' };
const MK = (extra = {}) => ({ body: { key: 'group:123', prompt: '一只猫在打字', ...extra }, headers: TOK });

// ── make-meme ─────────────────────────────────────────────
await okAsync('key 为空 → 400', async () => {
  const r = await mk({ body: { prompt: 'x' }, headers: TOK }).call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'key 不能为空');
});

await okAsync('key 格式错在 token 之前就拦（无 token 也 400）', async () => {
  const r = await mk({ body: { key: 'abc', prompt: 'x' } }).call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /key 格式/);
});

await okAsync('token 错 → 403', async () => {
  const r = await mk(MK()).call('POST', '/api/socialV2/make-meme', { headers: { 'x-agent-token': 'bad' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'agent token 无效');
});

await okAsync('工具 makeMeme 关 → 403 且点名', async () => {
  const r = await mk({ ...MK(), tools: { makeMeme: false } }).call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '工具未启用：qq_make_meme');
});

await okAsync('非 reserved2 模式 → 403 且文案带当前模式名', async () => {
  const { call } = mk({ ...MK(), mode: 'default' });
  const r = await call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /仅 reserved2 模式可用/);
  assert.match(r.body.error, /当前模式 default/);
});

await okAsync('模式是每次现取：构造后切到 reserved2 就能用', async () => {
  const { call, d } = mk({ ...MK(), mode: 'default' });
  const bad = await call('POST', '/api/socialV2/make-meme');
  assert.equal(bad.status, 403);
  d.setMode('reserved2');
  const good = await call('POST', '/api/socialV2/make-meme');
  assert.equal(good.status, 200, '模式切换后仍 403 说明是按值传的快照');
  assert.equal(good.body.queued, true);
});

await okAsync('reserved2 但没带 token → 403（不允许无主调用）', async () => {
  const { call } = mk({ ...MK() });
  const r = await call('POST', '/api/socialV2/make-meme', { headers: {} });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /必须携带 agent token/);
});

await okAsync('send:true 撞群发送预算 → 403，且不建 job', async () => {
  const { call, jobs } = mk({ ...MK({ send: true }), budgetDenied: true });
  const r = await call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /额度/);
  assert.equal(jobs.size, 0);
});

await okAsync('prompt 空 → 400', async () => {
  const r = await mk({ body: { key: 'group:123', prompt: '   ' }, headers: TOK }).call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /prompt 不能为空/);
});

await okAsync('同会话已有一张在画 → reused:true，不新建、不触发后台任务', async () => {
  const { call, calls, jobs } = mk({
    ...MK(),
    runningJob: { jobId: 'mg-old', key: 'group:123', status: 'running' },
  });
  const r = await call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 200);
  assert.equal(r.body.reused, true);
  assert.equal(r.body.jobId, 'mg-old');
  assert.equal(jobs.size, 1);
  assert.equal(calls.ran.length, 0);
  assert.equal(calls.saved, 0);
});

await okAsync('另一个会话在画不影响本会话', async () => {
  const { call, jobs } = mk({
    ...MK(),
    runningJob: { jobId: 'mg-other', key: 'group:999', status: 'running' },
  });
  const r = await call('POST', '/api/socialV2/make-meme');
  assert.equal(r.body.reused, undefined);
  assert.equal(r.body.queued, true);
  assert.equal(jobs.size, 2);
});

await okAsync('已完成的（status=done）不挡新任务', async () => {
  const { call, jobs } = mk({
    ...MK(),
    runningJob: { jobId: 'mg-done', key: 'group:123', status: 'done' },
  });
  const r = await call('POST', '/api/socialV2/make-meme');
  assert.equal(r.body.queued, true);
  assert.equal(jobs.size, 2);
});

await okAsync('正常排队：jobId 前缀 mg-、入 map、prune+save+run 都调用', async () => {
  const { call, calls, jobs } = mk(MK());
  const r = await call('POST', '/api/socialV2/make-meme');
  assert.equal(r.status, 200);
  assert.equal(r.body.queued, true);
  assert.match(r.body.jobId, /^mg-/);
  assert.equal(jobs.size, 1);
  assert.equal(calls.pruned, 1);
  assert.equal(calls.saved, 1);
  assert.deepEqual(calls.ran, [r.body.jobId]);
  const job = jobs.get(r.body.jobId);
  assert.equal(job.status, 'running');
  assert.equal(job.key, 'group:123');
  assert.equal(job.send, false);
});

await okAsync('message 带 prompt 前 20 字；send:true 时多一句「并发出」', async () => {
  const long = '一只穿着西装的柴犬坐在办公桌前敲代码';
  const a = await mk({ body: { key: 'group:123', prompt: long }, headers: TOK }).call('POST', '/api/socialV2/make-meme');
  assert.match(a.body.message, new RegExp(long.slice(0, 20)));
  assert.equal(a.body.message.includes('并发出'), false);
  const b = await mk({ body: { key: 'group:123', prompt: long, send: true }, headers: TOK }).call('POST', '/api/socialV2/make-meme');
  assert.equal(b.body.message.includes('并发出'), true);
});

await okAsync('options 把模型的输入整包带走（caption/animated 等不漏）', async () => {
  const { call, jobs } = mk({
    body: { key: 'group:123', prompt: 'cat', caption: '喵', captionPosition: 'bottom', animated: true, size: 'small' },
    headers: TOK,
  });
  const r = await call('POST', '/api/socialV2/make-meme');
  const job = jobs.get(r.body.jobId);
  assert.equal(job.options.caption, '喵');
  assert.equal(job.options.captionPosition, 'bottom');
  assert.equal(job.options.animated, true);
  assert.equal(job.options.size, 'small');
});

// ── collect-sticker ───────────────────────────────────────
const CS = (extra = {}) => ({ body: { key: 'group:123', messageId: 'm1', ...extra }, headers: TOK });

await okAsync('表情体系关闭 → 403', async () => {
  const r = await mk({ ...CS(), stickerEnabled: false }).call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '表情包体系已关闭');
});

await okAsync('key 或 messageId 空 → 400', async () => {
  const a = await mk({ ...CS(), body: { key: 'group:123' } }).call('POST', '/api/socialV2/collect-sticker');
  assert.equal(a.status, 400);
  const b = await mk({ ...CS(), body: { messageId: 'm1' } }).call('POST', '/api/socialV2/collect-sticker');
  assert.equal(b.status, 400);
});

await okAsync('body.seq 可以替代 messageId', async () => {
  const { call } = mk({ body: { key: 'group:123', seq: '42' }, headers: TOK });
  const r = await call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 200);
});

await okAsync('token 错 → 403', async () => {
  const r = await mk({ ...CS() }).call('POST', '/api/socialV2/collect-sticker', { headers: { 'x-agent-token': 'bad' } });
  assert.equal(r.status, 403);
});

await okAsync('collect.enabled=false → 403（关了就真的关）', async () => {
  const r = await mk({ ...CS(), collectCfg: { enabled: false } }).call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'AI 收藏表情功能已关闭');
});

await okAsync('一分钟限频：30 秒前收藏过 1 次且上限 1 → 429', async () => {
  const r = await mk({ ...CS(), collectCfg: { enabled: true, maxPerMinute: 1, maxPerHour: 100 }, times: [Date.now() - 30000] })
    .call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 429);
  assert.match(r.body.error, /太频繁/);
});

await okAsync('恰好到上限那一次放行（上限 2、已有 1 → 第 2 次成功）', async () => {
  const r = await mk({ ...CS(), collectCfg: { enabled: true, maxPerMinute: 2, maxPerHour: 100 }, times: [Date.now() - 30000] })
    .call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 200, '第 2 次不该被拦：上限是「最多 2 次」，不是「到 2 就满」');
});

await okAsync('窗口外的旧记录不占额度（2 分钟前那次不算）', async () => {
  const r = await mk({ ...CS(), collectCfg: { enabled: true, maxPerMinute: 1, maxPerHour: 100 }, times: [Date.now() - 120000] })
    .call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 200);
});

await okAsync('一小时上限单独生效', async () => {
  const times = Array.from({ length: 3 }, () => Date.now() - 600000);
  const r = await mk({ ...CS(), collectCfg: { enabled: true, maxPerMinute: 0, maxPerHour: 3 }, times })
    .call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 429);
});

await okAsync('小时上限的边界同样放行（上限 2、已有 1 次一小时内的 → 成功）', async () => {
  const r = await mk({ ...CS(), collectCfg: { enabled: true, maxPerMinute: 0, maxPerHour: 2 }, times: [Date.now() - 600000] })
    .call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 200, '小时上限是「最多 2 次」，第 2 次不该被拦');
});

await okAsync('maxPerMinute=0 表示不限（不是零额度）', async () => {
  const times = Array.from({ length: 5 }, () => Date.now() - 5000);
  const r = await mk({ ...CS(), collectCfg: { enabled: true, maxPerMinute: 0, maxPerHour: 0 }, times })
    .call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 200);
});

await okAsync('成功：预占次数写进状态、save 一次、log 与 activity 都写、返回 entry', async () => {
  const { call, calls, state } = mk(CS());
  const r = await call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.emojiId, 'e-1');
  assert.equal(r.body.sticker.id, 'e-1');
  assert.equal(state.stickerCollectTimes.length, 1);
  assert.equal(calls.savedState, 1);
  assert.match(calls.logs[0], /AI 收藏表情 group:123/);
  assert.match(calls.acts[0], /\[sticker\]/);
  // remark 为空时必须回落到 emojiId，否则活动流里只剩一句没有对象的话
  assert.match(calls.acts[0], /e-1/);
});

await okAsync('上游失败：滚掉刚预占的那一次，仍 save，返回 500 带原因', async () => {
  const { call, calls, state } = mk({ ...CS(), collectThrows: true });
  const r = await call('POST', '/api/socialV2/collect-sticker');
  assert.equal(r.status, 500);
  assert.match(r.body.error, /收藏表情失败/);
  assert.match(r.body.error, /404/);
  assert.equal(state.stickerCollectTimes.length, 0, '失败必须回滚预占位，否则一次失败白占一分钟额度');
  // 预占时并不落盘（只在成功后 save），失败路径只有 catch 里这一次 save —— 保持原行为
  assert.equal(calls.savedState, 1, '失败路径只 save 一次：预占是内存里的，崩溃丢预占比丢成功记录安全');
  assert.match(calls.logs[0], /收藏表情失败/);
});

await okAsync('预占位置超过 500 条时裁掉最旧的', async () => {
  const times = Array.from({ length: 500 }, (_, i) => Date.now() - 100000 - i);
  const { call, state } = mk({ ...CS(), collectCfg: { enabled: true, maxPerMinute: 0, maxPerHour: 0 }, times });
  await call('POST', '/api/socialV2/collect-sticker');
  assert.equal(state.stickerCollectTimes.length, 500);
});

console.log(`\n共 ${pass} 条通过`);