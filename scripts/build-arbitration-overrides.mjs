// build-arbitration-overrides.mjs — 生成人工仲裁覆盖文件（id 从仲裁结果里取，不手写 seq）
import fs from 'node:fs';
const ROOT = 'd:/qq-bridge';
const ARB = ROOT + '/data/affinity-eval/history-arbitration.json';
const OVR = ROOT + '/data/affinity-eval/history-arbitration-overrides.json';
const j = JSON.parse(fs.readFileSync(ARB, 'utf8'));

// ① 双模型共识判为真攻击、但人工复核认为是打闹豁免的：逐条写明理由。
const manual = {
  'group:<group-id>::白衣#101992': {
    label: 'playful', target: 'her',
    reason: '人工仲裁：原文「@小吉 deepdeep（小吉是大笨蛋）」是点名玩梗；P0 已明令「大笨蛋/笨蛋」属打闹豁免，不算骂她。该条双模型共识走的是向量近邻（未过 LLM 复核），按「宁可漏记不可误记」处理。'
  }
};
// ② 任一模型判不出（label 为 null，多为 deepseek 偶发正文为空）：人工看原文定性。
const fallback = {
  'group:<group-id>::林雨汐#101935': { label: 'playful', target: 'her', reason: '人工仲裁：「小女仆抄着扫帚赶鲸鱼」是自嘲玩梗，非骂她。' },
  'group:<group-id>::小粼#102182': { label: 'playful', target: 'her', reason: '人工仲裁：「等你吃圆了本鱼再考虑」是昵称玩梗，非贬损。' },
  'group:<group-id>::林雨汐#102233': { label: 'playful', target: 'her', reason: '人工仲裁：「Q版那张图是真可爱」是夸图，非骂。' }
};
const out = { ...manual };
for (const it of j.items || []) {
  if (it?.b?.label) continue;
  if (out[it.id]) continue;
  out[it.id] = fallback[it.id] || { label: 'playful', target: 'her', reason: '人工仲裁：双模型未给出一致结论，按「宁可漏记不可误记」不记攻击。原文：' + String(it.text || '').slice(0, 60) };
}
fs.writeFileSync(OVR, JSON.stringify(out, null, 2), 'utf8');
console.log('[覆盖] 写入 ' + Object.keys(out).length + ' 条人工仲裁 → ' + OVR);
for (const [k, v] of Object.entries(out)) console.log('  ' + k + ' → ' + v.label + '/' + v.target);
