// dump-turn-events.mjs — 把一个回合里的原始事件全部吐出来，用于判断
// 「工具到底有没有进工具面」 vs 「模型不肯调工具」。
import { randomUUID } from 'node:crypto';
import { probeCookie, probeRpc, probeMuxSocket } from './probe-auth.mjs';

const cookie = probeCookie();
const rpc = probeRpc(cookie);
const PRESET = process.argv[2] || 'qq-chat-v2';
const PROVIDER = process.argv[3] || 'zhipu';
const MODEL = process.argv[4] || 'glm-4.5-flash';
const WS = process.argv[5] || '/srv/\qq-bridge\\state\\agents';
const PROMPT = process.argv[6] || '请立刻调用 mnemon_recall 工具，参数 query="记忆"、memoryBodyIds=["shared"]，然后把工具返回的原文照抄给我。不要解释，直接调用。';

const ws = await rpc('workspace/create', { request: { path: WS } });
const wsId = ws.value.workspace.workspaceId;
const sc = await rpc('session/create', { request: { workspaceId: wsId, agentPreset: PRESET } });
const sessionId = sc.value.sessionId;
console.log('session', sessionId, '| ws', wsId);
const sm = await rpc('session/selectModel', { request: { sessionId, provider: PROVIDER, model: MODEL, reasoningEffort: 'low' } });
console.log('model ->', sm.ok ? JSON.stringify(sm.value.selected) : 'FAIL ' + sm.error?.message);

// 先问一次「工具清单」形状：有些版本会把工具塞在 session/detail 之类的端点
for (const ep of ['session/detail', 'session/get', 'preset/describe', 'preset/get']) {
  try {
    const r = await rpc(ep, { request: { sessionId, agentPreset: PRESET } });
    const s = JSON.stringify(r);
    const hasMnemon = /mnemon/i.test(s);
    console.log(`  [${ep}] ${hasMnemon ? '★ 含 mnemon' : '无 mnemon'} | ${s.slice(0, 220)}`);
  } catch (e) {
    console.log(`  [${ep}] 不支持`);
  }
}

const socket = probeMuxSocket(cookie);
const streamId = randomUUID();
const events = [];

const done = new Promise((resolve) => {
  const timer = setTimeout(() => resolve('timeout'), 120_000);
  const finish = (w) => { clearTimeout(timer); resolve(w); };
  socket.addEventListener('open', () => {
    socket.send(JSON.stringify({
      type: 'open', streamId, endpoint: 'session/follow',
      payload: { args: { request: { address: { kind: 'session', sessionId } } } }
    }));
    setTimeout(async () => {
      await rpc('session/prompt', { request: { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: PROMPT }] } });
    }, 800);
  });
  socket.addEventListener('message', (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.streamId !== streamId) return;
    const v = m.value;
    if (v?.type === 'event') {
      const e = v.event;
      events.push(e.type);
      if (e.type === 'tool/call') console.log('  TOOL/CALL', JSON.stringify(e.data).slice(0, 400));
      if (e.type === 'tool/result') console.log('  TOOL/RESULT', JSON.stringify(e.data).slice(0, 400));
      if (e.type === 'assistant/message') {
        for (const b of e.data?.message?.content ?? []) if (b?.type === 'text') console.log('  TEXT:', String(b.text).slice(0, 300));
      }
      if (e.type === 'error' || /error|fail/i.test(e.type)) console.log('  ERR EVENT', e.type, JSON.stringify(e.data ?? {}).slice(0, 300));
      if (e.type === 'turn/end') finish('turn/end');
    } else if (m.type === 'done' || m.type === 'closed') finish('stream-end');
  });
  socket.addEventListener('close', () => finish('closed'));
  socket.addEventListener('error', () => finish('socket-error'));
});

const why = await done;
console.log('\n结束原因:', why);
console.log('事件序列:', events.join(' → ') || '(空，一个事件都没有)');
try { socket.close(); } catch {}
try { await rpc('workspace/archiveSession', { request: { sessionId } }); } catch {}
process.exit(0);
