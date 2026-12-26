// 校验 dumate 直连的工具调用通道（2026-12-22 根修「dumate 不会调工具」）。
//
// 现场：私聊回合走到 dumate 档，日志是 emptyTurn=true anyTool=false delivered=false tools=[]。
// 根因有两点，这条测试把它们各自钉住：
//   ① dumateDirectChat 旧签名没有 tools 参数 → 上游压根收不到工具定义；
//   ② 旧成功判据只看正文（text.trim()），把「只调工具不说话」的回合判成 EMPTY 换号重试。
// 只做本地假造，不发真网络请求。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream } from 'node:stream/web';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dumate-tools-'));
process.env.DSH_HOME = tmp;
fs.mkdirSync(path.join(tmp, 'dumate-provider'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'dumate-provider', 'state.json'), JSON.stringify({
  accounts: [{ id: 'acc-test', cookie: 'ck-test', enabled: true, priority: 0 }],
}), 'utf8');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` —— ${extra}` : ''}`); }
}

// ── 假 fetch：第一次取 token，第二次回 chat 的 SSE ────────────────────────────
const seenBodies = [];
let chatFrames = [];
function installFakeFetch() {
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/token/get')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ result: { token: 'tk-test', expired_at: new Date(Date.now() + 3600_000).toISOString() } }),
      };
    }
    seenBodies.push(JSON.parse(init.body || '{}'));
    const payload = chatFrames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n';
    const bytes = new TextEncoder().encode(payload);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    return { ok: true, status: 200, body: stream, text: async () => payload };
  };
}

const { dumateDirectChat } = await import(new URL('../src/dumate/dumate-direct-chat.js', import.meta.url).href);
const { createPluginSessionChat } = await import(new URL('../src/bridge-plugin-session-chat.js', import.meta.url).href);

const TOOLS = [{
  type: 'function',
  function: { name: 'my_day', description: '读今天日程', parameters: { type: 'object', properties: {}, required: [] } },
}];

console.log('【一】dumateDirectChat 把 tools 送进请求体');
installFakeFetch();
seenBodies.length = 0;
// 分片到达：第一片带 id/name，后续片只带 arguments 片段 —— 必须拼成完整 JSON。
chatFrames = [
  { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'my_day', arguments: '' } }] } }] },
  { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"a"' } }] } }] },
  { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
];
const r1 = await dumateDirectChat({
  model: 'qwen38-flash',
  messages: [{ role: 'user', content: '看下今天' }],
  tools: TOOLS,
  toolChoice: 'auto',
  timeoutMs: 20_000,
});
check('请求体带上了 tools', Array.isArray(seenBodies[0]?.tools) && seenBodies[0].tools[0]?.function?.name === 'my_day',
  JSON.stringify(seenBodies[0]?.tools ?? null));
check('请求体带上了 tool_choice', seenBodies[0]?.tool_choice === 'auto', String(seenBodies[0]?.tool_choice));
check('分片 tool_calls 被合并成一条完整调用',
  r1.ok === true && r1.toolCalls?.length === 1 && r1.toolCalls[0].function.name === 'my_day'
  && r1.toolCalls[0].function.arguments === '{"a":1}',
  JSON.stringify(r1.toolCalls ?? null));
check('只有工具调用、没有正文也算成功（旧判据在这里判 EMPTY）', r1.ok === true && r1.text === '', `ok=${r1.ok} text.len=${(r1.text || '').length}`);
check('finish_reason 原样带出', r1.finishReason === 'tool_calls', String(r1.finishReason));

console.log('【二】不传 tools 时请求体不出现 tools 字段（不污染旧调用）');
seenBodies.length = 0;
chatFrames = [{ choices: [{ index: 0, delta: { content: '好的' }, finish_reason: 'stop' }] }];
const r2 = await dumateDirectChat({ model: 'qwen38-flash', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 20_000 });
check('无 tools 时请求体没有 tools 键', !('tools' in (seenBodies[0] || {})), JSON.stringify(Object.keys(seenBodies[0] || {})));
check('纯文本回合照旧返回正文', r2.ok === true && r2.text === '好的', `text=${r2.text}`);

console.log('【三】pluginSessionChat 的 dumate 分支透传 tools 并带回 toolCalls');
let gotArgs = null;
const chat = createPluginSessionChat({
  pluginProxySessions: new Map(),
  unwrap: (v) => v,
  log: () => {},
  pluginProxyWaiters: new Map(),
  flattenPrompt: () => '',
  pluginProxyHealthState: () => ({ fails: 0, demotedUntil: 0 }),
  pluginProxyWorkspace: async () => 'ws',
  pluginProxyMarkOk: () => {},
  pluginProxyMarkFail: () => {},
  api: {},
  cfg: { agentPreset: 'qq-chat' },
  dumateDirectEnabled: () => true,
  dumateDirectChat: async (args) => {
    gotArgs = args;
    return { ok: true, text: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'my_day', arguments: '{}' } }], finishReason: 'tool_calls', ms: 12 };
  },
});
const out = await chat('dumate', 'qwen38-flash', {
  messages: [{ role: 'user', content: '看下今天' }],
  tools: TOOLS,
  tool_choice: 'auto',
}, 15_000);
check('dumate 分支把 payload.tools 交给直连', gotArgs?.tools?.[0]?.function?.name === 'my_day', JSON.stringify(gotArgs?.tools ?? null));
check('dumate 分支把 payload.tool_choice 交给直连', gotArgs?.toolChoice === 'auto', String(gotArgs?.toolChoice));
check('toolCalls 被带回给网关（旧版只回 text）', Array.isArray(out?.toolCalls) && out.toolCalls.length === 1, JSON.stringify(out));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${pass} 条通过 / ${fail} 条失败`);
process.exit(fail ? 1 : 0);
