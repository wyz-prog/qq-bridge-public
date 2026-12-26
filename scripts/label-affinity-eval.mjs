#!/usr/bin/env node
// 好感度评测集标注（2026-11-26）——用本地模型通道给候选语料打 ground truth。
//
// 为什么需要：判定改过好几轮，没有标注就没有「变好还是变差」的判据
//（本机经验 exp:2026-11-23：没有评测集的天天聊只是重复，不是变强）。
//
// 标签体系（固定六类，标注模型必须原样用这些词）：
//   attack  真骂她（人身/贬损，且对象是她）
//   praise  夸她/谢她/道歉（正向）
//   playful 玩笑、调侃、玩梗、互损（**不是骂**——群里大量这种）
//   self    说自己（自嘲/自述）
//   other   说别人/说事/讲技术/吐槽第三方
//   neutral 无关闲聊
// target：her / others / self / none
//
// 双模型交叉标注（minimax/MiniMax-M3 与 M3.1-Flash）→ 两者不一致的进「待人工」桶，
// 避免用单一模型的偏见当 ground truth。
import fs from 'node:fs';
import path from 'node:path';
import { bailianChat } from '../src/bailian-api.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\//, ''), '..');
const IN = path.join(ROOT, 'data', 'affinity-eval', 'eval-candidates.jsonl');
const OUT = path.join(ROOT, 'data', 'affinity-eval', 'eval-labeled.jsonl');
const PY = '/home/user/.minimax/.builtin-skills/llm-call/scripts/llm_call.py';

const rows = fs.existsSync(IN)
  ? fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
  : [];
if (!rows.length) { console.log('NO_CANDIDATES'); process.exit(1); }

const SYSTEM = [
  '你是中文群聊语料标注员。给你一条 QQ 群/私聊消息（可能带前 1~2 条上下文），判断这句话对「机器人小吉（小鲸鱼/大肥鱼）」而言意味着什么。',
  '',
  '标签（必须原样使用其中一个）：',
  '  attack  = 真骂她：人身贬损、明确冲她来的恶意（脏话、骂蠢、骂胖、骂没用、滚开等）',
  '  praise  = 夸她/谢她/向她道歉/表达亲近与感谢',
  '  playful = 玩笑、调侃、玩梗、互相斗嘴、接梗、起哄——**态度是亲近的，不是骂**',
  '  self    = 说自己（自嘲、自述、说自己的事）',
  '  other   = 说别人/说事/讲技术/吐槽第三方对象（游戏、软件、别人的作品、路况、饭、锅等）',
  '  neutral = 无关闲聊',
  '',
  'target（必须原样使用其中一个）：her=冲着机器人 / others=冲着别人或东西 / self=说自己 / none=没有明确对象',
  '',
  '判读要点（这些是本群真实踩过的坑）：',
  '  1. 「大肥鱼」「小肥鱼」「小鲸鱼」「本鲸」「本鱼」「小吉」是群里给她起的昵称，出现在句子里**不代表在骂她**；',
  '  2. 群里大量「煮粥/锅/碗/抢菜」的接梗与互损（"急什么""没用""就这""呵呵"），是亲近的斗嘴，算 playful；',
  '  3. 讲技术（编译、报错、API 额度、余额）是她自己的正事，不是骂人，算 other；',
  '  4. 转发链接、抖音文案、机器人解析块不是人话，算 other；',
  '  5. 只有明确贬损她本人（蠢、傻、废物、滚、傻逼、胖得恶心…）才叫 attack；',
  '  6. 拿"你"开头但宾语是第三方（你这游戏真垃圾）算 other。'
].join('\n');

async function ask(model, batch) {
  const payload = batch.map((r) => {
    const ctx = (r.prev || []).map((p) => `  前文[${p.sender}]: ${p.text}`).join('\n');
    return `id=${r.id} 说话人=${r.sender}\n${ctx ? ctx + '\n' : ''}本条[${r.sender}]: ${r.text}`;
  }).join('\n---\n');
  const prompt = `下面是 ${batch.length} 条待标注消息。请只输出 JSON 数组，每个元素形如：
{"id":"c001","label":"playful","target":"her","confidence":0.9,"reason":"一句话"}
label 只能取 attack/praise/playful/self/other/neutral，target 只能取 her/others/self/none。
不要输出别的任何文字。

${payload}`;
  const res = await bailianChat({
    model,
    system: SYSTEM,
    prompt,
    maxTokens: 4000,
    temperature: 0,
    timeoutMs: 180000,
    log: (m) => console.error('  ' + m)
  });
  if (!res) return { err: 'no response from ' + model };
  const out = String(res.text || '');
  const a = out.indexOf('[');
  const b = out.lastIndexOf(']');
  if (a < 0 || b <= a) return { err: 'no json array: ' + out.slice(0, 200) };
  try { return { rows: JSON.parse(out.slice(a, b + 1)) }; } catch (e) { return { err: 'parse:' + e.message + ' raw:' + out.slice(0, 200) }; }
}

// 两个**不同家族**的模型交叉标注，避免单一模型的偏见当 ground truth：
//   qwen-plus（通义，语义细） × deepseek-v3.2（DeepSeek，判读直）
// 两者不一致的进「待人工」桶，不进判据。
// 模型名可传：node label-affinity-eval.mjs --models qwen-plus,deepseek-v4.1-flash
// （百炼上 deepseek-v3.2 不存在 → 404 Model not exist；可用的是 deepseek-v4.1-flash）
const argOf = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const MODELS = argOf('--models', 'qwen-plus,deepseek-v4.1-flash').split(',').map((s) => s.trim()).filter(Boolean);
const LABELS_JSON = path.join(ROOT, 'data', 'affinity-eval', 'eval-labels.json');
const PARTIAL = LABELS_JSON;
const BATCH = 12;
const labels = new Map();
// 续跑：已标注过的 (model, batch) 不重跑（百炼调用要钱，断了别重头再来）
const doneBatches = new Set();
if (fs.existsSync(PARTIAL)) {
  try {
    const prev = JSON.parse(fs.readFileSync(PARTIAL, 'utf8'));
    for (const [id, byModel] of Object.entries(prev.labels || {})) {
      labels.set(id, byModel);
      for (const m of Object.keys(byModel)) {
        const bi = Math.floor((Number(id.replace(/\D/g, '')) - 1) / BATCH);
        doneBatches.add(m + '@' + bi);
      }
    }
    console.log('续跑：已有 ' + labels.size + ' 条标注，跳过 ' + doneBatches.size + ' 个批次');
  } catch {}
}
function savePartial() {
  // 合并落盘：不同模型分批跑也共享一份 {id: {model: labelObj}}
  let base = { labels: {} };
  try { base = JSON.parse(fs.readFileSync(PARTIAL, 'utf8')); } catch {}
  for (const [id, byModel] of labels) base.labels[id] = { ...(base.labels[id] || {}), ...byModel };
  fs.writeFileSync(PARTIAL, JSON.stringify(base), 'utf8');
}
for (const model of MODELS) {
  for (let i = 0; i < rows.length; i += BATCH) {
    if (doneBatches.has(model + '@' + Math.floor(i / BATCH))) { console.log(`${model} @${i} skip(已标注)`); continue; }
    const batch = rows.slice(i, i + BATCH);
    const r = await ask(model, batch);
    if (r.err) { console.error(`[${model}] batch@${i} ERR ${r.err}`); continue; }
    for (const item of r.rows || []) {
      const id = String(item.id || '');
      if (!id) continue;
      if (!labels.has(id)) labels.set(id, {});
      labels.get(id)[model] = item;
    }
    savePartial();   // 每批落盘：中断不丢钱
    console.log(`${model} @${i} done (${r.rows?.length || 0})`);
  }
}

const out = [];
for (const r of rows) {
  const byModel = labels.get(r.id) || {};
  const entries = Object.entries(byModel).filter(([, v]) => v && v.label);
  const votes = entries.map(([, v]) => v.label + '/' + v.target);
  const agree = entries.length >= 2 && new Set(votes).size === 1;
  const first = entries[0]?.[1] || null;
  out.push({
    id: r.id, seq: r.seq, sender: r.sender, text: r.text, aim: r.aim, at: r.at,
    prev: r.prev,
    label: agree ? first.label : (first?.label || ''),
    target: agree ? first.target : (first?.target || ''),
    agree,
    modelCount: entries.length,
    votes: Object.fromEntries(entries.map(([m, v]) => [m, v.label + '/' + v.target])),
    labelA: first || null,
    labelB: entries[1]?.[1] || null
  });
}
fs.writeFileSync(OUT, out.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
const agreeN = out.filter((x) => x.agree).length;
const dist = {};
for (const x of out) dist[x.label] = (dist[x.label] || 0) + 1;
console.log('total=' + out.length + ' agree=' + agreeN + ' disagree=' + (out.length - agreeN));
console.log('labels=' + JSON.stringify(dist));
console.log('-> ' + OUT);
