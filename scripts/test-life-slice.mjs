// life-slice 自测：缺数据必须整段不注入（绝不编），有数据才输出，且受字数上限约束。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLifeSlice } from '../src/life/life-slice.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'life-slice-'));

// 1. 没有 stateDir → 空串
assert.equal(buildLifeSlice({}), '');
ok('没有 stateDir 返回空串');

// 2. 目录空 → 空串（不许编）
const d1 = tmp();
assert.equal(buildLifeSlice({ stateDir: d1 }), '');
ok('状态全缺返回空串（绝不编造）');

// 3. 只有过期 focus → 仍空
const d2 = tmp();
fs.mkdirSync(path.join(d2, 'autonomous'), { recursive: true });
const old = Date.now() - 7 * 60 * 60 * 1000;
fs.writeFileSync(path.join(d2, 'autonomous', 'focus.json'), JSON.stringify({ title: '写日记', updatedAt: old }));
assert.equal(buildLifeSlice({ stateDir: d2 }), '');
ok('focus 超过 6 小时不算「这会儿」，不注入');

// 4. 新鲜 focus → 有输出
const d3 = tmp();
fs.mkdirSync(path.join(d3, 'autonomous'), { recursive: true });
const now = Date.now();
fs.writeFileSync(path.join(d3, 'autonomous', 'focus.json'), JSON.stringify({ title: '整理相册', updatedAt: now - 60_000 }));
const out = buildLifeSlice({ stateDir: d3, now });
assert.match(out, /整理相册/, '应包含 focus 标题');
assert.match(out, /我自己过的日子/, '应带段头');
ok('新鲜 focus 正常注入');

// 5. episodic 最近一条
const d4 = tmp();
fs.mkdirSync(path.join(d4, 'autonomous'), { recursive: true });
fs.writeFileSync(path.join(d4, 'autonomous', 'episodic.jsonl'),
  [JSON.stringify({ ts: new Date(now - 3600_000).toISOString(), action: 'write_playground', theme: '雨' })].join('\n'));
const out4 = buildLifeSlice({ stateDir: d4, now });
assert.match(out4, /游乐场/, '应翻译成中文动作');
assert.match(out4, /雨/, '应带主题');
ok('episodic 记录能翻译成中文动作');

// 6. arcs 活跃
const d5 = tmp();
fs.mkdirSync(path.join(d5, 'autonomous'), { recursive: true });
fs.writeFileSync(path.join(d5, 'autonomous', 'arcs.json'), JSON.stringify({
  arcs: [{ active: true, title: '学做菜', lastAt: now, days: 3, count: 5 }, { active: false, title: '不该出现', lastAt: now }],
}));
const out5 = buildLifeSlice({ stateDir: d5, now });
assert.match(out5, /学做菜/);
assert.doesNotMatch(out5, /不该出现/, '未激活的 arc 不能出现');
ok('只有 active 的 arc 才注入');

// 7. 字数上限
const d6 = tmp();
fs.mkdirSync(path.join(d6, 'autonomous'), { recursive: true });
fs.writeFileSync(path.join(d6, 'autonomous', 'focus.json'), JSON.stringify({ title: '字'.repeat(500), updatedAt: now - 1000 }));
const out6 = buildLifeSlice({ stateDir: d6, now });
assert.ok([...out6].length <= 260, `超长应截断，实际 ${[...out6].length}`);
assert.ok(out6.includes('…'), '截断应带省略号');
ok('超长内容被截断到 240 字上限');

console.log(`\n✓ life-slice 自测通过：${n} 条断言`);