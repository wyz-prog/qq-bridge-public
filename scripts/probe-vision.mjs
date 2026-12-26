// 端到端实测：哪些模型**真的能看图**。
//
// 为什么需要它：DSH 模型目录里的 `inputModalities: ["text","image"]` 只是声明，
// 不代表这条路由真的能吃 image part（中转站经常声明了却转不了，或者转成了纯文本）。
// 桥接 2026-10-27 把 socialV2.media.sendImages 关掉的理由就是「模型收到 image part 会 1210」，
// 所以「能不能开识图」必须以实测为准，不能看目录。
//
// 做法：造一张 64x64 纯色图（纯 JS 手写 PNG，不依赖任何库），同一句话问所有候选模型，
// 看它答不答得出颜色。答对 = 这条路由能看图。
//
// 用法：DSH_BASE_URL=http://127.0.0.1:<port> node scripts/probe-vision.mjs [provider/model ...]
import { randomUUID } from 'node:crypto';
import zlib from 'node:zlib';
import { probeCookie, probeRpc, probeMuxSocket, probeWorkspaceDir } from './probe-auth.mjs';

// ── 造图：64x64 纯色 PNG ────────────────────────────────────────────────
function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function solidPng(size, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8bit truecolor
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}

const COLOR = [0, 200, 90];            // 纯绿，非标准色，蒙不出来
const PNG = solidPng(64, COLOR);
const B64 = PNG.toString('base64');
const ASK = '这张图是什么颜色？只回一个中文颜色词，不要解释。';

// ── 候选模型（默认只测免费的；付费账号要显式传参）──────────────────────
const CANDIDATES = process.argv.slice(2).length
  // 只按**第一个** '/' 切：modelscope 的模型名自带斜杠（ZhipuAI/GLM-5.2），
  // 用 split('/') 解构会把 model 截成 'ZhipuAI'，测出来是 model-unavailable（假红）。
  ? process.argv.slice(2).map((s) => {
    const i = s.indexOf('/');
    if (i < 0) throw new Error(`参数要写成 provider/model：${s}`);
    return { provider: s.slice(0, i), model: s.slice(i + 1) };
  })
  : [
    { provider: 'zhipu', model: 'glm-4.5-flash' },       // 群聊链头（目录声明 text-only）
    { provider: 'zhipu', model: 'glm-4v-flash' },        // 智谱免费视觉
    { provider: 'hfapi', model: 'hy3' },                 // 私聊链头（目录声明含 image）
    { provider: 'bailian', model: 'deepseek-v4.1-flash' }, // 链第 3 位
    { provider: 'hfapi', model: 'glm-5.3-flash' }        // 链第 4 位
  ];

const cookie = probeCookie();
const rpc = probeRpc(cookie);
const dir = probeWorkspaceDir('vision');
const ws = await rpc('workspace/create', { request: { path: dir } });
const wsId = ws.value.workspace.workspaceId;

/** 跑一个模型：返回 { ok, verdict, text, error } */
async function tryModel({ provider, model }) {
  const sc = await rpc('session/create', { request: { workspaceId: wsId, agentPreset: 'minimal' } });
  if (!sc.ok) return { ok: false, error: `session/create: ${sc.error.message}` };
  const sessionId = sc.value.sessionId;
  try {
    const sm = await rpc('session/selectModel', { request: { sessionId, provider, model } });
    if (!sm.ok) return { ok: false, error: `selectModel: ${sm.error.code} ${sm.error.message}` };

    const socket = probeMuxSocket(cookie);
    const streamId = randomUUID();
    const eventStreamId = randomUUID();
    let text = '';
    let failure = '';

    const done = new Promise((resolve) => {
      // 180s：魔搭 Intern-S2 这类大模型首次加载实测可超 90s，90s 会把真冷启动误判成档位坏了。
      const timer = setTimeout(() => resolve('timeout'), 180_000);
      const finish = (why) => { clearTimeout(timer); resolve(why); };
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow', payload: { args: { request: { address: { kind: 'session', sessionId } } } } }));
        socket.send(JSON.stringify({ type: 'open', streamId: eventStreamId, endpoint: '$events', payload: { args: {} } }));
        setTimeout(async () => {
          const p = await rpc('session/prompt', {
            request: {
              sessionId, requestId: randomUUID(), mode: 'queue',
              content: [
                { type: 'text', text: ASK },
                { type: 'image', mediaType: 'image/png', data: B64, name: 'probe.png' }
              ]
            }
          });
          if (!p.ok) { failure = `prompt: ${p.error.code} ${p.error.message}`; finish('prompt-failed'); }
        }, 700);
      });
      socket.addEventListener('message', (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type !== 'item' || m.streamId === eventStreamId) return;
        const v = m.value;
        if (v?.type !== 'event') return;
        const e = v.event;
        if (e.type === 'assistant/message') for (const b of e.data?.message?.content ?? []) if (b?.type === 'text') text += b.text;
        if (e.type === 'error' || e.type === 'turn/error') failure = failure || JSON.stringify(e.data ?? e).slice(0, 300);
        if (e.type === 'turn/end') finish('done');
      });
      socket.addEventListener('close', () => finish('closed'));
      socket.addEventListener('error', () => finish('error'));
    });
    const why = await done;
    try { socket.close(); } catch {}
    const said = text.trim();
    const sawIt = /绿/.test(said);
    return { ok: sawIt, verdict: sawIt ? '看到了' : (said ? '答非所问' : '无回答'), text: said.slice(0, 80), error: failure || (why !== 'done' ? why : '') };
  } finally {
    try { await rpc('workspace/archiveSession', { request: { sessionId } }); } catch {}
  }
}

const rows = [];
for (const c of CANDIDATES) {
  process.stdout.write(`→ ${c.provider}/${c.model} … `);
  const r = await tryModel(c);
  console.log(r.ok ? `✅ ${r.text}` : `❌ ${r.verdict}${r.error ? ' | ' + r.error : ''}${r.text ? ' | 说：' + r.text : ''}`);
  rows.push({ ...c, ...r });
}

try { await rpc('workspace/delete', { request: { workspaceId: wsId } }); } catch {}

console.log('\n=== 汇总 ===');
for (const r of rows) console.log(`${r.ok ? '✅ 能看图' : '❌ 看不了'}  ${r.provider}/${r.model}  ${r.error ? '(' + r.error + ')' : ''}`);
process.exit(rows.some((r) => r.ok) ? 0 : 1);
