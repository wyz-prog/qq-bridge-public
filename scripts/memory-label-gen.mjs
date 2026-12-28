// 给 observe 条目批量生成结构化标签（sit=处境类型 / resp=应对类型）。
// 依据 A-MEM 的 note construction：写入时由 LLM 生成结构化属性，后续判定用属性而非原文比对。
// 幂等：labels.json 里已有的 id 跳过，只补新增。
import fs from 'node:fs';
import { bailianChat, extractJsonObject } from '../src/bailian-api.js';

const sd = 'state/experience';
const labelsPath = `${sd}/labels.json`;
const pol = JSON.parse(fs.readFileSync(`${sd}/policy.json`, 'utf8'));
const obs = pol.items.filter((i) => (i.layer || 'strategy') === 'observe');

const store = fs.existsSync(labelsPath) ? JSON.parse(fs.readFileSync(labelsPath, 'utf8')) : { model: 'qwen-flash', items: {} };
store.items ||= {};

const known = { sit: new Set(), resp: new Set() };
for (const v of Object.values(store.items)) { if (v.sit) known.sit.add(v.sit); if (v.resp) known.resp.add(v.resp); }

const todo = obs.filter((o) => !store.items[o.id]);
console.log(`observe=${obs.length} 已标=${obs.length - todo.length} 待标=${todo.length}`);

const SYSTEM = '你是经验条目的归类器。为每条「处境→应对」生成两个短标签：sit 表示处境类型（她面对的是哪一类场面），resp 表示应对策略类型（她采取的哪一类做法）。每个标签 2~6 个汉字，优先复用已给出的标签；只有语义确实不同时才新造。不要输出解释。';
const cut = (s, n) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

const BATCH = 10;
let okN = 0, failN = 0;
for (let i = 0; i < todo.length; i += BATCH) {
  const chunk = todo.slice(i, i + BATCH);
  const lines = chunk.map((o, k) => `${k + 1}. 处境:${cut(o.scene, 80)} / 应对:${cut(o.action, 60)}`).join('\n');
  const prompt = [
    `已有 sit 标签：${[...known.sit].join('、') || '（无）'}`,
    `已有 resp 标签：${[...known.resp].join('、') || '（无）'}`,
    '',
    lines,
    '',
    '只返回 JSON：{"items":[{"i":1,"sit":"…","resp":"…"}]}'
  ].join('\n');

  let parsed = null;
  for (let attempt = 0; attempt < 3 && !parsed; attempt++) {
    let res = null;
    try { res = await bailianChat({ system: SYSTEM, prompt, maxTokens: 1200, temperature: 0, timeoutMs: 45000 }); } catch { res = null; }
    if (!res) continue;
    const obj = extractJsonObject(res.text);
    if (obj && Array.isArray(obj.items)) parsed = obj;
  }
  if (!parsed) { failN += chunk.length; console.log(`  批 ${i / BATCH + 1}: 失败，跳过 ${chunk.length} 条`); continue; }

  for (const it of parsed.items) {
    const idx = Number(it?.i);
    const o = chunk[idx - 1];
    if (!o) continue;
    const sit = String(it.sit || '').trim().slice(0, 8);
    const resp = String(it.resp || '').trim().slice(0, 8);
    if (!sit || !resp) continue;
    store.items[o.id] = { sit, resp };
    known.sit.add(sit); known.resp.add(resp);
    okN++;
  }
  fs.writeFileSync(labelsPath, JSON.stringify(store, null, 1), 'utf8');
  console.log(`  批 ${i / BATCH + 1}: +${parsed.items.length}，累计 sit ${known.sit.size} / resp ${known.resp.size}`);
}

store.at = new Date().toISOString();
fs.writeFileSync(labelsPath, JSON.stringify(store, null, 1), 'utf8');
const vals = Object.values(store.items);
const blank = vals.filter((v) => !v.sit || !v.resp).length;
console.log(`完成：成功 ${okN} / 失败 ${failN} / 库内 ${vals.length} 条 / 空标签 ${blank} / sit 词表 ${known.sit.size} / resp 词表 ${known.resp.size}`);
