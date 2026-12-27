// 2026-12-24：两个新授权（撤回自己刚发的 / 给别人的消息点表情）的回归测试。
// 撤回是不可逆动作，所以这里把「窗口、只认自己、次数」三条款逐条钉死：
// 任何一条被放宽，测试就红，别指望以后靠人记。
import fs from 'node:fs';
import path from 'node:path';

import {
  createRecallReactRoutes, pickRecallTarget, recallQuotaOk, reactQuotaOk,
  RECALL_WINDOW_MS, RECALL_MAX_PER_10MIN,
} from '../src/console-routes/console-routes-social-recall-react.js';
import { createConversationStateSerializer } from '../src/bridge-socialv2-state-serialize.js';
import { createConversationStateBuilder } from '../src/bridge-socialv2-state-shape.js';
// 2026-12-27：派发链按语义段搬到 console-route-dispatch-*.js，接线断言要读整条链而非调用表单文件。
import { readRouteChain } from './lib/bridge-source.mjs';

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`); } else { fail += 1; console.log(`  ❌ ${name}${detail ? `（${detail}）` : ''}`); }
}

// 用真实当前时间做基准：路由内部用的是 Date.now()，写死一个过去的时间点会让
// 「刚发的消息」在窗口外，测试自己把自己坑成假红（这一版就踩过）。
const NOW = Date.now();
const mine = (id, ageMs, extra = {}) => ({ messageId: id, isSelf: true, sender: '小吉', text: `我说的${id}`, plain: `我说的${id}`, time: NOW - ageMs, ...extra });
const other = (id, ageMs) => ({ messageId: id, isSelf: false, sender: '老大', text: `他说的${id}`, plain: `他说的${id}`, time: NOW - ageMs });

// ── 1) 撤回目标挑选 ───────────────────────────────────────────────────────────
console.log('\n[1] 撤回目标挑选');
const list = [other('m1', 60000), mine('s1', 120000), other('m2', 30000), mine('s2', 60000)];
check('指定自己的消息能选中', pickRecallTarget(list, 's1', NOW).ok === true);
check('指定别人的消息选不中（只能撤自己的）', pickRecallTarget(list, 'm1', NOW).ok === false);
check('"last" 取最近一条自己发的', pickRecallTarget(list, 'last', NOW).message?.messageId === 's2');
check('超过 5 分钟拒撤', pickRecallTarget(list, 's1', NOW + RECALL_WINDOW_MS).ok === false);
check('刚好 5 分钟边界内仍可撤', pickRecallTarget([mine('s3', RECALL_WINDOW_MS - 1000)], 's3', NOW).ok === true);
check('已撤回过的不能再撤', pickRecallTarget([mine('s4', 1000, { recalled: true })], 'last', NOW).ok === false);
check('没有 messageId 的消息不能撤', pickRecallTarget([mine(null, 1000)], 'last', NOW).ok === false);
check('空 messageId 给出可读提示', /last/.test(pickRecallTarget(list, '', NOW).reason || ''));
check('拒撤理由带分钟数（人话）', /分钟/.test(pickRecallTarget([mine('s5', 9 * 60000)], 's5', NOW).reason || ''));

// ── 2) 额度 ──────────────────────────────────────────────────────────────────
console.log('\n[2] 额度');
check('10 分钟内 2 次仍可撤', recallQuotaOk({ recallTimes: [NOW - 1000, NOW - 2000] }, NOW).ok === true);
check(`10 分钟内第 ${RECALL_MAX_PER_10MIN + 1} 次被拦`,
  recallQuotaOk({ recallTimes: Array(RECALL_MAX_PER_10MIN).fill(NOW - 1000) }, NOW).ok === false);
check('10 分钟外的旧记录不算', recallQuotaOk({ recallTimes: [NOW - 11 * 60000, NOW - 12 * 60000, NOW - 13 * 60000] }, NOW).ok === true);
check('从没用过也能过', recallQuotaOk({}, NOW).ok === true);
check('表情 20 次/时：第 21 次被拦', reactQuotaOk({ reactTimes: Array(20).fill(NOW - 1000) }, NOW).ok === false);
check('表情 1 小时外的不算', reactQuotaOk({ reactTimes: Array(20).fill(NOW - 61 * 60000) }, NOW).ok === true);

// ── 3) 路由端到端（替身 bot，验真正调了什么 action）────────────────────────────
console.log('\n[3] 路由端到端');
function mkEnv({ body = {}, overrides = {} } = {}) {
  const calls = [];
  const saved = [];
  const st = { recentMessages: [other('m1', 60000), mine('s1', 60000)], paused: false };
  const deps = {
    readBody: async () => body,
    sendJson: (resBody, status = 200) => { calls.push({ __res: { status, body: resBody } }); },
    currentMode: 'reserved2',
    tokenCanSendTo: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    paused: () => st.paused,
    modeAllowed: () => true,
    cfg: { socialV2: { context: { recentLimit: 50 } } },
    shouldBlockSilentReply: () => false,
    getSocialV2State: () => st,
    saveSocialV2State: () => saved.push(1),
    captureSendGuard: () => () => {},
    bot: { raw: async (action, params) => { calls.push({ action, params }); return {}; } },
    log: () => {},
    appendActivity: () => {},
    ...overrides,
  };
  const routes = createRecallReactRoutes(deps);
  const call = (pathname) => routes[`POST ${pathname}`]({
    req: { method: 'POST', headers: { 'x-agent-token': 'tk' } },
    url: { pathname },
  });
  return { routes, calls, saved, st, call };
}

{
  const env = mkEnv({ body: { key: 'group:<group-id>', messageId: 's1' } });
  await env.call('/api/socialV2/recall');
  const action = env.calls.find((c) => c.action);
  check('撤回真的调了 delete_msg', action?.action === 'delete_msg', JSON.stringify(action));
  check('传的是那条消息 id', String(action?.params?.message_id) === 's1');
  check('撤回后那条被标记 recalled', env.st.recentMessages.find((m) => m.messageId === 's1')?.recalled === true);
  check('撤回后记了额度', Array.isArray(env.st.recallTimes) && env.st.recallTimes.length === 1);
  check('撤回后落了盘', env.saved.length === 1);
  check('撤回后补了一条自述气泡', env.st.recentMessages.some((m) => String(m.text || '').includes('[撤回]')));
}

{
  const env = mkEnv({ body: { key: 'group:1', messageId: 'm1' } });
  await env.call('/api/socialV2/recall');
  check('撤别人的消息：不发 delete_msg', !env.calls.some((c) => c.action === 'delete_msg'));
  check('撤别人的消息：回 400 且说明只能撤自己的', env.calls.some((c) => c.__res?.status === 400 && /自己/.test(c.__res.body.error)));
}

{
  const env = mkEnv({ body: { key: 'group:1', messageId: 'm1', emojiId: '66' } });
  await env.call('/api/socialV2/react');
  const action = env.calls.find((c) => c.action);
  check('表情真的调了 set_msg_emoji_like', action?.action === 'set_msg_emoji_like');
  check('表情 id 转成数字', action?.params?.emoji_id === 66);
  check('只加不减（set:true）', action?.params?.set === true);
  check('给自己点表情被拦（400）', await (async () => {
    const e2 = mkEnv({ body: { key: 'group:1', messageId: 's1', emojiId: '66' } });
    await e2.call('/api/socialV2/react');
    return e2.calls.some((c) => c.__res?.status === 400) && !e2.calls.some((c) => c.action);
  })() === true);
  check('不在最近消息里的 id 被拦（400）', await (async () => {
    const e3 = mkEnv({ body: { key: 'group:1', messageId: 'nope', emojiId: '66' } });
    await e3.call('/api/socialV2/react');
    return e3.calls.some((c) => c.__res?.status === 400);
  })() === true);
  // 2026-12-24 实测 SnowLuma 对私聊直接回「emoji reactions are not supported on private messages」，
  // 所以这一层要在调 OneBot 之前就用人话拦掉，别把它抛成 500。
  check('私聊点表情：不调 OneBot，直接说私聊不支持', await (async () => {
    const e4 = mkEnv({ body: { key: 'private:<qq-id>', messageId: 'm1', emojiId: '66' } });
    await e4.call('/api/socialV2/react');
    const res = e4.calls.find((c) => c.__res);
    return res?.__res?.status === 400 && /私聊/.test(res.__res.body.error) && !e4.calls.some((c) => c.action);
  })() === true);
}

// ── 3.5) OneBot 通道：优先 HTTP、失败回落 WS（2026-12-24 线上 WS 客户端 closed 卡死 20s）──
console.log('\n[3.5] OneBot 通道');
{
  const httpCalls = [];
  const env = mkEnv({
    body: { key: 'group:1', messageId: 'm1', emojiId: '66' },
    overrides: { onebotHttpAction: async (action, params) => { httpCalls.push({ action, params }); return { ok: 1 }; } },
  });
  await env.call('/api/socialV2/react');
  check('有 HTTP 口时走 HTTP，不走 WS', httpCalls.length === 1 && httpCalls[0].action === 'set_msg_emoji_like' && !env.calls.some((c) => c.action));
  check('HTTP 成功就算成（200 + ok）', env.calls.some((c) => c.__res?.status === 200 && c.__res.body.ok === true));
}
{
  const env = mkEnv({
    body: { key: 'group:1', messageId: 'last' },
    overrides: { onebotHttpAction: async () => { throw new Error('SnowLuma WebSocket client closed'); } },
  });
  await env.call('/api/socialV2/recall');
  const action = env.calls.find((c) => c.action);
  check('HTTP 通道不通时回落到 WS 且照常撤回成功', action?.action === 'delete_msg' && env.calls.some((c) => c.__res?.status === 200));
}
{
  // 语义拒绝不能回落（回落会把真错误吞成成功）——这条踩过。
  const env = mkEnv({
    body: { key: 'group:1', messageId: 'last' },
    overrides: { onebotHttpAction: async () => { throw new Error('OneBot HTTP delete_msg 失败: message not found or not retractable'); } },
  });
  await env.call('/api/socialV2/recall');
  check('QQ 语义拒绝原样报 500，不回落 WS', env.calls.some((c) => c.__res?.status === 500) && !env.calls.some((c) => c.action));
}

{
  // 重复点同一个：QQ 回 65002「已经设置过该表情」，要当成功（效果已达成），不是 500。
  const env = mkEnv({
    body: { key: 'group:1', messageId: 'm1', emojiId: '66' },
    overrides: { onebotHttpAction: async () => { throw new Error('OneBot HTTP set_msg_emoji_like 失败: OIDB error 65002 on 0x9082_1: 已经设置过该表情'); } },
  });
  await env.call('/api/socialV2/react');
  const res = env.calls.find((c) => c.__res);
  check('重复点表情当成已达成（200 + alreadyLiked）', res?.__res?.status === 200 && res.__res.body.alreadyLiked === true);
}
{
  // 白名单序列化（2026-12-26 改行为断言，收口 964efc2）：额度账本必须落盘，否则「10 分钟 3 次」
  // 一保存就归零（线上实测就是 recallTimes 空）。以前这里是读源码找「recallTimes:」字样——
  // 源码里有这个词 ≠ 保存时真写出去（写成条件分支、写进注释都能骗过正则）。
  const ser = createConversationStateSerializer();
  const out = ser({
    wakeConfig: {}, recentMessages: [], unread: [], wakeTimes: [], sendTimes: [],
    recallTimes: [111, 222], reactTimes: [333],
  }, []);
  check('保存时真写出 recallTimes（不是源码里有这个词）', JSON.stringify(out.recallTimes) === '[111,222]', JSON.stringify(out.recallTimes));
  check('保存时真写出 reactTimes', JSON.stringify(out.reactTimes) === '[333]', JSON.stringify(out.reactTimes));
  const build = createConversationStateBuilder({
    defaultWakeConfigV2: () => ({ triggers: {} }),
    pickWakeTriggersV2: (a, b) => ({ ...(b || {}), ...(a || {}) }),
    normalizeImpressionMap: (x) => x || {},
    FOOD_CFG: {},
    log: () => {},
  });
  const back = build({ recallTimes: [7, 8], reactTimes: [9] }, 'tok');
  check('加载侧真读回 recallTimes/reactTimes（对称）', JSON.stringify(back.recallTimes) === '[7,8]' && JSON.stringify(back.reactTimes) === '[9]', JSON.stringify([back.recallTimes, back.reactTimes]));
  const capped = build({ recallTimes: Array(105).fill(1).map((_, i) => i + 1), reactTimes: Array(205).fill(1).map((_, i) => i + 1) }, 'tok');
  check('加载侧对称截断 recallTimes(-100)/reactTimes(-200) 且留尾', capped.recallTimes.length === 100 && capped.reactTimes.length === 200 && capped.recallTimes[0] === 6 && capped.reactTimes[0] === 6);
  check('额度账本缺字段时给空数组、不是 undefined', JSON.stringify(build({}, 'tok').recallTimes) === '[]');
}

// ── 4) 守卫顺序（工具开关关了就必须 403 且不调 bot）─────────────────────────────
console.log('\n[4] 守卫');
{
  const env = mkEnv({ body: { key: 'group:1', messageId: 'last' }, overrides: { v2ToolEnabled: () => false } });
  await env.call('/api/socialV2/recall');
  check('工具关掉后 403', env.calls.some((c) => c.__res?.status === 403));
  check('工具关掉后不调 bot', !env.calls.some((c) => c.action));
}
{
  const env = mkEnv({ body: { key: 'group:1', messageId: 'm1', emojiId: '66' }, overrides: { currentMode: 'closed-agent' } });
  await env.call('/api/socialV2/react');
  check('非 reserved2 模式 403', env.calls.some((c) => c.__res?.status === 403));
}
{
  const env = mkEnv({ body: { key: '', messageId: 'last' } });
  await env.call('/api/socialV2/recall');
  check('空 key 400', env.calls.some((c) => c.__res?.status === 400));
}

// ── 5) 接线与声明（防「路由写了但没挂上」）────────────────────────────────────
console.log('\n[5] 接线');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const tableSrc = readRouteChain();
check('路由表只留一行派发（省表体积）', tableSrc.includes('scope.createSocialActionDispatcher(scope, { readBody, sendJson })'));
check('派发每次请求重建（不许 ??= 缓存 readBody/sendJson）', !tableSrc.includes('socialActionDispatch ??='));
const actionsSrc = fs.readFileSync(path.join(ROOT, 'src', 'console-routes', 'console-routes-social-actions.js'), 'utf8');
check('二级派发挂了拍一拍 + 撤回/表情三条', actionsSrc.includes("'POST /api/socialV2/send-poke'") && actionsSrc.includes('createRecallReactRoutes'));
const importsSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge-imports-06c.js'), 'utf8');
check('06c 导出了新工厂', importsSrc.includes('createRecallReactRoutes') && importsSrc.includes('createSocialActionDispatcher'));
const stageSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge-stage-06c.js'), 'utf8');
check('stage-06c 把工厂挂到 scope', stageSrc.includes('createRecallReactRoutes: createRecallReactRoutes') && stageSrc.includes('createSocialActionDispatcher: createSocialActionDispatcher'));
const safeSrc = fs.readFileSync(path.join(ROOT, 'src', 'mcp', 'mcp-snowluma-safe.js'), 'utf8');
const toolsSrc = fs.readFileSync(path.join(ROOT, 'src', 'mcp', 'mcp-snowluma-tools-recall-react.mjs'), 'utf8');
check('MCP 声明了 qq_recall', toolsSrc.includes("'qq_recall'"));
check('MCP 声明了 qq_react', toolsSrc.includes("'qq_react'"));
check('safe 文件里真调了注册器', safeSrc.includes('registerRecallReactTools(server, { cfg, agentApi, z, serializeModelData })'));
check('flag 映射有 recall/react', safeSrc.includes("qq_recall: 'recall'") && safeSrc.includes("qq_react: 'react'"));
const cfgSrc = fs.readFileSync(path.join(ROOT, 'src', 'console-routes', 'console-routes-social-config.js'), 'utf8');
check('控制台开关白名单含 recall/react', cfgSrc.includes("'recall', 'react'"));
const promptSrc = fs.readFileSync(path.join(ROOT, 'src', 'console-routes', 'console-routes-social-prompt.js'), 'utf8');
check('提示词工具表里有这两件', promptSrc.includes("recallSelf: 'qq_recall'") && promptSrc.includes("react: 'qq_react'"));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
