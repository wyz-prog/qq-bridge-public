// 真图看图记忆端到端验证（2026-12-11）
// 用户诉求：别再拿纯色块测，找一张网上复杂真图，验证「小吉看了能记住」。
// 链路：本地复杂图 → 魔搭精读档 Intern-S2-Preview（健康号单次请求）→ 桥接同一份 VISION_DESCRIBE_PROMPT
//       → recordViewedImage 落盘 state/viewed-images.jsonl → readViewed 读回。
// 只用健康的魔搭档，单次请求，不复撞限流中的 Trae。密钥只走 header，不打印。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickKeys, report } from '../src/ms-pool.js';
import { recordViewedImage, readViewed, hashText, cleanDescribeText } from '../src/viewed-image-memory-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMG = process.argv[2] || path.join(ROOT, 'state', 'test-images', 'lena2.jpg');
// 与 bridge.js VISION_DESCRIBE_PROMPT 同一份口径
const PROMPT = '客观描述这张图，供聊天机器人转述给用户：1) 画面里有几个人（先报总数）、各自在什么位置、穿什么、在做什么、彼此什么关系；2) 场景与主要物体；3) 图里能看清的文字逐行念出。只写确实看见的，看不清就说看不清，不要凭常识补全，不要重复，不要复述这段话。禁止回答「我看不到图」「我没有读图工具」——图就在本条消息里，直接描述画面内容。';
const MODEL = process.env.MS_VISION_MODEL || 'Shanghai_AI_Laboratory/Intern-S2-Preview';

const buf = fs.readFileSync(IMG);
const b64 = buf.toString('base64');
const mime = IMG.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
console.log(`图：${path.basename(IMG)} ${(buf.length / 1024).toFixed(0)}KB ${mime}`);
console.log(`档：modelscope/${MODEL}`);

const key = (pickKeys().find((k) => !k.cooling) || pickKeys()[0]);
if (!key) { console.error('魔搭池无可用号'); process.exit(2); }

let text = '';
let kind = 'ok';
const t0 = Date.now();
try {
  const res = await fetch('https://api-inference.modelscope.cn/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: PROMPT },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } },
        ],
      }],
      max_tokens: 800,
      stream: false,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  const raw = await res.text();
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (!res.ok) {
    kind = res.status === 429 ? 'throttle' : res.status >= 500 ? 'transient' : 'invalid';
    console.error(`HTTP ${res.status} (${dt}s, ${key.key}): ${raw.slice(0, 300)}`);
    try { report(key.key, kind, raw.slice(0, 160)); } catch {}
    process.exit(3);
  }
  const j = JSON.parse(raw);
  text = String(j?.choices?.[0]?.message?.content ?? '').trim();
  try { report(key.key, 'ok'); } catch {}
  console.log(`识图完成 ${dt}s（${key.key}）→ ${text.length} 字`);
} catch (e) {
  console.error(`请求异常：${String(e?.message ?? e).slice(0, 200)}`);
  process.exit(4);
}

if (!text) { console.error('返回空文本'); process.exit(5); }

// 推理档思维链清洗复用线上同一份实现（recordViewedImage 内部也会再清洗一次，幂等）
const clean = cleanDescribeText(text);
console.log('\n=== 精读档原始输出（含思考）===\n' + text.slice(0, 400) + ' …');
console.log('\n=== 清洗后要写入的画面描述 ===\n' + clean);

// 落盘 + 读回（复用线上同一份写/读实现）
const keyScope = 'private:<qq-id>';
const rec = recordViewedImage({
  text: clean,
  key: keyScope,
  via: '真图验证-魔搭精读',
  label: `verify-real-image#${path.basename(IMG)}`,
});
console.log(`\n落盘：${JSON.stringify(rec)}`);
const rows = readViewed();
const wantHash = hashText(clean);
const last = rows[rows.length - 1];
const ok = rec.ok && last && last.hash === wantHash && last.describe === clean.slice(0, 1200);
console.log(`读回：最后一条 scope=${last?.scope} theme=${last?.theme}`);
console.log(`\n=== 端到端结论：${ok ? 'PASS ✓ 真图描述成功写入且可读回' : '需人工核对（hash 比对口径见上）'} ===`);
process.exit(ok ? 0 : 6);
