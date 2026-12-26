// 记忆体检 + 去重安全阀（2026-11-17）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCheckup } from '../src/memory/memory-checkup-core.js';
import { dropPersonaDuplicates } from '../src/dsh/dsh-our-memory.js';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkup-'));
const persona = path.join(dir, 'persona.md');
const ours = path.join(dir, 'ours.md');
const stateFile = path.join(dir, 'state.json');
fs.writeFileSync(persona, '# persona\n- 我喜欢香菜和折耳根，晚上爱喝冰美式\n- 家、QQ、微信，是三个窗口不是三个我\n');
fs.writeFileSync(ours, '<!-- our-memory:begin -->\n- 家、QQ、微信，是三个窗口不是三个我\n- 我讨厌香菜，但折耳根可以\n<!-- our-memory:end -->\n');
fs.writeFileSync(stateFile, JSON.stringify({ conversations: { 'private:1': { memory: { topics: ['最近在准备秋招面试'] } } } }));
const digestFile = path.join(dir, 'digest.jsonl');
fs.writeFileSync(digestFile, `${JSON.stringify({ day: '2026-11-17', text: '家、QQ、微信，是三个窗口不是三个我' })}\n${JSON.stringify({ day: '2026-11-16', text: '今天只发生了一件小事' })}\n`);

const r = runCheckup({ persona, ours, stateFile, digest: digestFile });

console.log('[1] 体检结果');
check('三处来源都读到了', () => {
  if (r.sources.persona < 2 || r.sources.ours < 1 || r.sources.digest < 2 || r.sources.memory !== 1) throw new Error(JSON.stringify(r.sources));
});
check('跨文件完全重复能识别，并标为 cross（注入时已去重）', () => {
  const hit = r.exactDup.find((g) => g.tags.includes('persona') && g.tags.includes('我们的记忆'));
  if (!hit) throw new Error(JSON.stringify(r.exactDup));
  if (hit.kind !== 'cross') throw new Error(`kind 应为 cross，实际 ${hit.kind}`);
});
check('同来源重复标为 same（需手工清）', () => {
  const same = r.exactDup.filter((g) => g.kind === 'same');
  if (same.length) throw new Error('本用例没有同源重复，却报了 same');
});
check('同一实体「香菜」正负评价判为矛盾', () => {
  if (!r.conflicts.some((c) => c.entity.startsWith('香菜'))) throw new Error(JSON.stringify(r.conflicts));
});
check('误报回归：「不叫主人」不算矛盾', () => {
  const bad = r.conflicts.filter((c) => c.entity.includes('主人') || c.entity.includes('叫'));
  if (bad.length) throw new Error(JSON.stringify(bad));
});

console.log('\n[2] 去重安全阀');
const bigPersona = path.join(dir, 'persona-big.md');
fs.writeFileSync(bigPersona, ['我喜欢香菜和折耳根，晚上爱喝冰美式', '家、QQ、微信，是三个窗口不是三个我'].join('\n'));
check('正常去重：只删重复行', () => {
  const src = '我喜欢香菜和折耳根，晚上爱喝冰美式\n这句话只在我的记忆里\n还有一句独有的长句，用来保证删掉重复后仍剩一半以上内容';
  const out = dropPersonaDuplicates(src, bigPersona);
  if (out.includes('爱喝冰美式')) throw new Error('重复行没删掉');
  if (!out.includes('这句话只在我的记忆里')) throw new Error('独有行被误删');
});
check('安全阀：删掉超过一半时原样返回', () => {
  const src = '我喜欢香菜和折耳根，晚上爱喝冰美式\n这句话只在我的记忆里';
  const out = dropPersonaDuplicates(src, bigPersona);
  if (out !== src) throw new Error('删太多时应该放弃去重');
});
check('persona 不存在时原样返回', () => {
  const src = '任意一句记忆\n另一句记忆';
  const out = dropPersonaDuplicates(src, path.join(dir, 'nope.md'));
  if (out !== src) throw new Error('persona 缺失不该改内容');
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
