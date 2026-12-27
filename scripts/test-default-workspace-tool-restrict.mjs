// 离线模拟测试：验证 default-workspace-tool-restrict 的核心逻辑
// （目标判定 + restrict/guard 行为），不依赖真实 DSH 运行期。
import { apply } from '../plugins/qq-agent-presets/default-workspace-tool-restrict.mjs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };

// 构造一个带 tools 服务的 agent mock
function makeAgent(id, preset, origin = 'user', delegationDepth = 0) {
  const denied = [];
  const guards = [];
  const schemaNames = [
    'bash', 'read', 'write', 'edit', 'glob', 'grep',          // 本地工具（必须保留）
    'mcp__web-search-safe__web_search',                        // 默认工作区要保留
    'mcp__snowluma__qq_send_message',                          // 要隐藏
    'mcp__snowluma__qq_get_prompt',                            // 要隐藏
    'mcp__snowluma-host__host_ping',                           // 要隐藏
    'mcp__computer__computer',                                  // 要隐藏
    'mcp__stardew__stardew_chat',                              // 要隐藏
  ];
  const tools = {
    schemas: () => schemaNames.map((name) => ({ name })),
    restrict: ({ deny }) => { denied.push(...deny); },
    guard: (cb) => { guards.push(cb); },
  };
  return {
    id,
    session: { header: { agentPreset: { val: preset }, origin, delegationDepth } },
    ctx: { tools },
    _denied: denied,
    _guards: guards,
  };
}

// mock root
function run() {
  const createdHandlers = [];
  const changeHandlers = [];
  const agents = [];
  const root = {
    inject: (_services, cb) => {
      const ctx = {
        on: (event, handler) => {
          if (event === 'agent/created') createdHandlers.push(handler);
          if (event === 'tools/change') changeHandlers.push(handler);
        },
        get: (svc) => (svc === 'agents' ? { list: () => agents } : undefined),
        logger: { info: () => {}, error: () => {} },
      };
      cb(ctx);
    },
  };
  apply(root);

  const standardAgent = makeAgent('a-std', 'standard');
  const qqAgent = makeAgent('a-qq', 'qq-chat-v2');
  const minimalAgent = makeAgent('a-min', 'minimal');
  const subAgent = makeAgent('a-sub', 'standard', 'subagent', 1);
  agents.push(standardAgent, qqAgent, minimalAgent, subAgent);

  // 触发 agent/created（插件会遍历已有 agents，也会响应 created 事件）
  for (const h of createdHandlers) h({ agent: standardAgent });
  for (const h of createdHandlers) h({ agent: qqAgent });
  for (const h of createdHandlers) h({ agent: minimalAgent });
  for (const h of createdHandlers) h({ agent: subAgent });

  console.log('\n[standard] 默认工作区：');
  // 2026-12-15：HIDE_PREFIXES 已把 mcp__computer__ 移出（桌面控制在当前版本是真能用的工具，
  // 「只砍从不用的」口径下不该再藏）。现在 standard 藏的是 2 snowluma + 1 snowluma-host + 1 stardew = 4。
  ok(standardAgent._denied.length === 4, `隐藏 4 个重型工具（实际 ${standardAgent._denied.length}）`);
  ok(standardAgent._denied.every((n) => /^(mcp__snowluma__|mcp__snowluma-host__|mcp__stardew__)/.test(n)), '隐藏的都是目标前缀');
  ok(!standardAgent._denied.some((n) => /^mcp__computer__/.test(n)), '桌面工具不再被隐藏（12-15 口径）');
  ok(!standardAgent._denied.includes('bash') && !standardAgent._denied.includes('mcp__web-search-safe__web_search'), '保留了本地工具与 web-search');
  ok(standardAgent._guards.length === 1, '加了 1 个兜底 guard');

  console.log('\n[qq-chat-v2] 小吉：');
  // 2026-11-22 修：11-21 老大拍板「只砍从不用的」——QQ 聊天角色从「整组保留」改为
  // HIDE_PREFIXES_CHAT，只摘纯浪费 token 的工具；snowluma 收发保留。
  // 2026-12-15：HIDE_PREFIXES_CHAT 只剩 stardew（computer 同 standard 一起移出）→ 藏 1 个。
  ok(qqAgent._denied.length === 1, `只隐藏纯浪费的 1 个（实际 ${qqAgent._denied.length}）`);
  ok(qqAgent._denied.every((n) => /^mcp__stardew__/.test(n)), '隐藏的只有星露谷');
  ok(!qqAgent._denied.some((n) => /^mcp__computer__/.test(n)), '小吉保留桌面工具（12-15 口径）');
  ok(qqAgent._denied.every((n) => !/^mcp__snowluma/.test(n)), 'QQ 收发 snowluma 工具保留');
  ok(qqAgent._guards.length === 1, '加 1 个兜底 guard');
  qqAgent._guards.forEach((guard) => {
    // 2026-12-15：guard 只按本 preset 的 prefixes 拦（qq 现在只有 mcp__stardew__），
    // 所以 desktop 截图已放行；仍然必须拦住星露谷，且不碰 QQ 收发。
    ok(guard({ name: 'mcp__stardew__stardew_chat' }) !== undefined, 'guard 拦星露谷');
    ok(guard({ name: 'mcp__computer__computer' }) === undefined, 'guard 放行 desktop 截图（12-15 口径）');
    ok(guard({ name: 'mcp__snowluma__qq_send_message' }) === undefined, 'guard 放行 QQ 收发');
    ok(guard({ name: 'bash' }) === undefined, 'guard 放行本地工具');
  });

  console.log('\n[minimal] 其它 preset：');
  ok(minimalAgent._denied.length === 0, `不动 minimal（实际 ${minimalAgent._denied.length}）`);

  console.log('\n[subagent] 子智能体：');
  ok(subAgent._denied.length === 0, `跳过子智能体（实际 ${subAgent._denied.length}）`);

  // guard 行为：默认工作区的 guard 应拒绝 snowluma，放行 bash
  const g = standardAgent._guards[0];
  ok(g({ name: 'mcp__snowluma__qq_send_message' }) !== undefined, 'guard 拒绝 snowluma');
  ok(g({ name: 'bash' }) === undefined, 'guard 放行 bash');

  console.log(`\n结果：pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
}

run();
