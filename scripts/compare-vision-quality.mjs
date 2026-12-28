// 视觉质量对比：同一张本地图 + 同一个问题，分别发给百炼 deepseek-v4.1-flash 与火山豆包 lite，
// 按"已知答案命中数"打分，判断百炼学生券档和火山档谁看得更准。
// 用法：DSH_BASE_URL=http://127.0.0.1:<port> node scripts/compare-vision-quality.mjs [本地图片路径]
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { probeCookie, probeRpc, probeMuxSocket, probeWorkspaceDir } from './probe-auth.mjs';

const IMG = process.argv[2] || '/home/user/WorkBuddy/2026-12-05-18-30-57/openmgmt2.png';
const B64 = fs.readFileSync(IMG).toString('base64');
const MIME = 'image/png';

// 这张图的已知内容（我从前一轮截图核验过）——用来判分
const ASK = '仔细看这张图，逐字列出你看到的所有中文文字和数字，尤其是"活动""tokens""立即参与"相关的内容。不要概括，要逐字抄。';

// 评分锚点：图中真实存在的词（出现即 +1）
const ANCHORS = ['50万', '500万', '协作奖励', '立即参与', '新用户', 'tokens', '每日'];

const MODELS = [
  { provider: 'bailian', model: 'deepseek-v4.1-flash', label: '百炼(学生券)' },
  { provider: 'volc-ark', model: 'doubao-seed-2-1-lite-260915', label: '火山豆包lite' },
  { provider: 'volc-ark-doubao', model: 'doubao-seed-2-1-lite-260915', label: '火山豆包lite(别名)' },
];

const cookie = probeCookie();
const rpc = probeRpc(cookie);
const dir = probeWorkspaceDir('vision-compare');
const ws = await rpc('workspace/create', { request: { path: dir } });
const wsId = ws.value.workspace.workspaceId;

async function ask({ provider, model, label }) {
  const sc = await rpc('session/create', { request: { workspaceId: wsId, agentPreset: 'minimal' } });
  if (!sc.ok) return { label, text: '', error: 'session/create: ' + sc.error.message };
  const sessionId = sc.value.sessionId;
  try {
    const sm = await rpc('session/selectModel', { request: { sessionId, provider, model } });
    if (!sm.ok) return { label, text: '', error: `selectModel: ${sm.error.code} ${sm.error.message}` };
    const socket = probeMuxSocket(cookie);
    const streamId = randomUUID();
    const eventStreamId = randomUUID();
    let text = '', failure = '';
    const done = new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 180_000);
      const finish = (why) => { clearTimeout(timer); resolve(why); };
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'session/follow', payload: { args: { request: { address: { kind: 'session', sessionId } } } } }));
        socket.send(JSON.stringify({ type: 'open', streamId: eventStreamId, endpoint: '$events', payload: { args: {} } }));
        setTimeout(async () => {
          const p = await rpc('session/prompt', {
            request: { sessionId, requestId: randomUUID(), mode: 'queue', content: [
              { type: 'text', text: ASK },
              { type: 'image', mediaType: MIME, data: B64, name: path.basename(IMG) }
            ] }
          });
          if (!p.ok) { failure = `prompt: ${p.error.code} ${p.error.message}`; finish('prompt-failed'); }
        }, 700);
      });
      socket.addEventListener('message', (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type !== 'item' || m.streamId === eventStreamId) return;
        const v = m.value; if (v?.type !== 'event') return;
        const e = v.event;
        if (e.type === 'assistant/message') for (const b of e.data?.message?.content ?? []) if (b?.type === 'text') text += b.text;
        if (e.type === 'error' || e.type === 'turn/error') failure = failure || JSON.stringify(e.data ?? e).slice(0, 200);
        if (e.type === 'turn/end') finish('done');
      });
      socket.addEventListener('close', () => finish('closed'));
      socket.addEventListener('error', () => finish('error'));
    });
    const why = await done;
    try { socket.close(); } catch {}
    return { label, text: text.trim(), error: failure || (why !== 'done' ? why : '') };
  } finally {
    try { await rpc('workspace/archiveSession', { request: { sessionId } }); } catch {}
  }
}

console.log(`对比图：${IMG} (${(B64.length/1024).toFixed(0)}KB base64)`);
console.log(`锚点：${ANCHORS.join(' / ')}\n`);
const results = [];
for (const m of MODELS) {
  process.stdout.write(`→ ${m.label} (${m.provider}/${m.model}) … `);
  const r = await ask(m);
  r.hits = ANCHORS.filter((a) => r.text.includes(a));
  r.score = `${r.hits.length}/${ANCHORS.length}`;
  console.log(r.error ? `ERR ${r.error}` : `命中 ${r.score}: ${r.hits.join(',') || '无'}`);
  results.push(r);
}
try { await rpc('workspace/delete', { request: { workspaceId: wsId } }); } catch {}

console.log('\n=== 各档回答全文 ===');
for (const r of results) {
  console.log(`\n--- ${r.label} [${r.score}] ---`);
  console.log(r.text.slice(0, 1200) || '(空)' + (r.error ? ' | ' + r.error : ''));
}
