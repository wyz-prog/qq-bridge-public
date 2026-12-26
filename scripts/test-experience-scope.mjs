#!/usr/bin/env node
// 经验的作用域（2026-12-11）：写侧不丢条目之后，读侧还得"不串台"。
// DSH 群里学到的聊天经验不该被 WorkBuddy 的代码上下文召回，反之亦然。
// 判据：global 与老条目（没 scope 字段）永远放行；专属 scope 只给同名调用方；
// 调用方不声明 scope 时不过滤（向后兼容，不制造假回归）。
//
// 注意：这里直接构造库文件而不是走 addExperience——同场景三条会被查重/精炼合成一条
// （那是业务行为），本测试要量的是"召回闸门"。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addExperience, recallExperiences, normalizeScope, SCOPE_GLOBAL } from '../src/experience/experience-lib.js';

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-scope-'));
let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

console.log('\n【经验作用域】');

const SCENE = '群里有人吐槽我回得太快像机器人';
const ACTION = '先慢半拍，再点一句他刚说的具体内容';

// ① 写入时 scope 要落盘
addExperience(stateDir, { scene: '临时探针条目：验证 scope 落盘', action: ACTION, outcome: 'good', source: { kind: 'self' }, scope: 'agent:dsh' });
addExperience(stateDir, { scene: '钥匙丢在办公室抽屉里翻不到', action: ACTION, outcome: 'good', source: { kind: 'self' } });
const written = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'policy.json'), 'utf8')).items;
ok('scope 落盘（显式 agent:dsh）', written.some((i) => normalizeScope(i.scope) === 'agent:dsh'));
ok('不传 scope 默认 global', written.find((i) => /钥匙/.test(i.scene))?.scope === SCOPE_GLOBAL);

// ② 同一句场景，四份不同 scope 的副本，量召回闸门
const base = { scene: SCENE, action: ACTION, layer: 'strategy', weight: 0.65, conf: 0.6, hitCount: 0, createdAt: Date.now() - 3600_000, lastUsedAt: Date.now() - 3600_000 };
const store = { version: 2, updatedAt: Date.now(), items: [
  { ...base, id: 'g-1', source: { kind: 'self', ref: '', trust: 0.9 } },
  { ...base, id: 'q-1', scope: 'channel:qq', source: { kind: 'self', ref: '', trust: 0.9 } },
  { ...base, id: 'd-1', scope: 'agent:dsh', source: { kind: 'self', ref: '', trust: 0.9 } },
  { ...base, id: 'w-1', scope: 'agent:workbuddy', source: { kind: 'self', ref: '', trust: 0.9 } },
  // 层级 scope（2026-12-12，N5）：某群/某人的经验
  { ...base, id: 'g1001-1', scope: 'channel:qq#group:1001', source: { kind: 'self', ref: '', trust: 0.9 } },
  { ...base, id: 'g1002-1', scope: 'channel:qq#group:1002', source: { kind: 'self', ref: '', trust: 0.9 } },
  // 老条目：2026-12-11 之前写的，既没有 scope 也没有 source
  { ...base, id: 'legacy-1' }
] };
fs.writeFileSync(path.join(stateDir, 'experience', 'policy.json'), JSON.stringify(store, null, 2));

const q = '回得太快像机器人';
const hit = (scope) => recallExperiences(stateDir, q, { limit: 10, ...(scope ? { scope } : {}) });

ok('调用方不声明 scope → 不过滤（7 条全在）', hit().length === 7, `实际 ${hit().length}`);
ok('WorkBuddy 只拿到 global + 老条目 + 自己的（3 条）', hit('agent:workbuddy').length === 3, `实际 ${hit('agent:workbuddy').length}`);
ok('DSH 拿到 global + 老条目 + agent:dsh（3 条）', hit('agent:dsh').length === 3, `实际 ${hit('agent:dsh').length}`);
ok('QQ 通道拿到 global + 老条目 + channel:qq（3 条）', hit('channel:qq').length === 3, `实际 ${hit('channel:qq').length}`);
ok('陌生调用方拿不到任何专属条目（2 条：global + 老条目）', hit('agent:unknown').length === 2, `实际 ${hit('agent:unknown').length}`);
ok('老条目在任何 scope 下都在', ['agent:workbuddy', 'agent:dsh', 'agent:unknown'].every((s) => hit(s).some((i) => i.id === 'legacy-1')));

// ③ 层级 scope（2026-12-12，N5）：上级照旧、下级不外溢
const g1 = hit('channel:qq#group:1001');
const g2 = hit('channel:qq#group:1002');
ok('通道级调用方看不到任何群条（3 条）', hit('channel:qq').length === 3 && !hit('channel:qq').some((i) => i.id.startsWith('g100')), `实际 ${hit('channel:qq').length}`);
ok('群 1001 能看上级（q-1）和自己的那条', g1.some((i) => i.id === 'q-1') && g1.some((i) => i.id === 'g1001-1'), `实际 ${g1.map((i) => i.id).join(',')}`);
ok('群 1001 看不到群 1002 的条目', !g1.some((i) => i.id === 'g1002-1'));
ok('群 1002 只看自己那条', g2.some((i) => i.id === 'g1002-1') && !g2.some((i) => i.id === 'g1001-1'));

// ④ 审计（2026-12-12，N9）：每次带 scope 的召回都要留一行"放行几条、挡了几条、挡了谁"
{
  const f = path.join(stateDir, 'recall-scope-audit.jsonl');
  const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const g1line = lines.find((l) => l.scope === 'channel:qq#group:1001' && l.dropped > 0);
  ok('审计落盘：群 1001 那次挡住 >0 条', !!g1line, `共 ${lines.length} 行`);
  ok('审计记了被挡的 id', !!g1line && Array.isArray(g1line.ids) && g1line.ids.includes('g1002-1'), g1line ? JSON.stringify(g1line.ids) : '');
  ok('审计不记查询正文（隐私）', !!g1line && !('query' in g1line));
}
ok('scope 归一化：空串/空白/非字符串都落 global', ['', '   ', 123, undefined, null].every((v) => normalizeScope(v) === SCOPE_GLOBAL));
ok('scope 归一化：超长截到 40 字', normalizeScope('x'.repeat(100)).length === 40);

// ④ 群/人身份下沉（2026-12-12，N8）：bridge 按会话 key 算 scope，解析不出就退回通道级
{
  const { experienceScopeNow } = await import('../src/experience/experience-scope-lib.js');
  ok('群会话 → channel:qq#group:1001', experienceScopeNow({ key: 'group:1001' }) === 'channel:qq#group:1001');
  ok('私聊 → channel:qq#user:88', experienceScopeNow({ key: 'private:88' }) === 'channel:qq#user:88');
  ok('解析不出 → 退回 channel:qq（旧行为）', experienceScopeNow({ key: 'weird' }) === 'channel:qq');
  ok('没有 st 也不炸', experienceScopeNow(null) === 'channel:qq');
}

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);