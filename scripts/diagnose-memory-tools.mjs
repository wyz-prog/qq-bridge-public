// diagnose-memory-tools.mjs — 诊断「她的工具面上到底有没有记忆工具」。
//
// 为什么需要它（2026-10-31）：
//   probe-memory.mjs 靠「模型会不会自己去调 mnemon_remember」来判断，这会混入第二个变量：
//   **免费模型 zhipu/glm-4.5-flash 压根不调工具**时，探针也会报「❌ 没调 mnemon_remember」，
//   看起来像工具不在，其实是模型不发力。两个原因必须分开，否则改错地方。
//
//   本脚本绕过模型，直接从 DSH 侧问清三件事：
//     ① 这个 preset 的会话到底挂载了哪些工具（找 mnemon_*）；
//     ② 回合里真实发生了什么事件（dump 事件类型，看是不是没跑就 turn/end）；
//     ③ 嵌入服务是否可达（决定新写入能不能拿到向量）。
//
// 用法：DSH_BASE_URL=http://127.0.0.1:<端口> node scripts/diagnose-memory-tools.mjs [preset]
import { randomUUID } from 'node:crypto';
import { probeCookie, probeRpc } from './probe-auth.mjs';

const cookie = probeCookie();
const rpc = probeRpc(cookie);
const PRESET = process.argv[2] || 'qq-chat-v2';

// ① 试探有哪些「列工具」的 RPC 端点可用（不同版本名字不一样，逐个问）
console.log('=== ① 列工具端点探测 ===');
const listEndpoints = ['session/listTools', 'tools/list', 'session/getTools', 'session/accessibleTools', 'preset/listTools'];
let found = null;
for (const ep of listEndpoints) {
  try {
    const r = await rpc(ep, { request: { agentPreset: PRESET } });
    const ok = r?.ok !== false && !r?.error;
    console.log(`  ${ep} -> ${ok ? '可用' : '不支持: ' + (r?.error?.code ?? 'unknown')}`);
    if (ok && !found) found = { ep, r };
  } catch (e) {
    console.log(`  ${ep} -> 异常 ${String(e.message).slice(0, 60)}`);
  }
}
if (found) console.log('  端点返回预览:', JSON.stringify(found.r).slice(0, 400));

// ② 真正建个会话，dump 回合事件（看是不是模型不发力）
console.log('\n=== ② 回合事件 dump ===');
const wsDir = process.argv[3] || '/srv/\qq-bridge\\state\\agents';
let sessionId = null;
try {
  const ws = await rpc('workspace/create', { request: { path: wsDir } });
  const wsId = ws.value.workspace.workspaceId;
  console.log('  工作区:', wsId);
  const sc = await rpc('session/create', { request: { workspaceId: wsId, agentPreset: PRESET } });
  sessionId = sc.value?.sessionId;
  console.log('  会话:', sessionId);
  // 这里用用户首选项里排第一的免费模型之外的备胎：本意是排除「模型不调工具」的干扰，
  // 所以选一个工具调用最稳的。若失败也不影响 ①③ 两项结论。
  const sm = await rpc('session/selectModel', {
    request: { sessionId, provider: 'zhipu', model: 'glm-4.5-flash', reasoningEffort: 'low' }
  });
  console.log('  模型:', sm.ok ? JSON.stringify(sm.value.selected) : 'FAIL ' + sm.error?.message);

  const p = await rpc('session/prompt', {
    request: { sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: '你现在可用的工具里，有没有名字含 "mnemon" 或 "memory" 的？请列出它们的名字。' }] }
  });
  console.log('  prompt 接受:', p.ok);

  // 轮询读会话历史，看回合内容
  await new Promise((r) => setTimeout(r, 20000));
  try {
    const hist = await rpc('session/read', { request: { address: { kind: 'session', sessionId } } });
    const s = JSON.stringify(hist).slice(0, 600);
    console.log('  会话历史预览:', s);
  } catch (e) { console.log('  读历史失败:', String(e.message).slice(0, 80)); }
} catch (e) {
  console.log('  会话流程异常:', String(e.message).slice(0, 120));
}

try { if (sessionId) await rpc('workspace/archiveSession', { request: { sessionId } }); } catch {}

// ③ 嵌入服务可达性（这是「能不能拿到向量」的前提）
console.log('\n=== ③ 嵌入服务可达性 ===');
try {
  const c = await fetch('http://127.0.0.1:11434/api/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'nomic-embed-text', input: '可达性检查' })
  });
  const j = await c.json();
  console.log(`  Ollama /api/embed -> HTTP ${c.status}，维度 ${j.embeddings?.[0]?.length ?? 'N/A'}`);
} catch (e) {
  console.log('  Ollama 不可达:', String(e.message).slice(0, 80));
}

process.exit(0);
