// 模糊断言闸直测：只判没锚的断言、不误伤引用与禁止句、只看新增行。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isHedged, findHedges, addedLines, commentOf, findHedgesInCode, runMessage } from '../scripts/hedge-lint.mjs';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// ── 1. 行级判定 ─────────────────────────────────────────────
assert.equal(isHedged('我估计是这个模块在泄漏'), true);
ok('「估计是」这种凭印象的说法 → 命中');

assert.equal(isHedged('一般是先跑 verify 再提交'), true);
ok('「一般是」→ 命中');

assert.equal(isHedged('一般是先跑 verify，见 scripts/verify.mjs'), false);
ok('同一句里有锚（见 scripts/…）→ 放行');

assert.equal(isHedged('我记得当时是 quota 打满了，实测 92% 触顶'), false);
ok('同一句带实测 → 放行');

assert.equal(isHedged('不要「大概是全局吧」这样放行'), false);
ok('在禁止别人这么说 → 放行');

assert.equal(isHedged('触发条件：出现「应该 / 一般是 / 我记得」就先查再动'), false);
ok('引号里引用规矩 → 放行（全量摸底里 4 处都是这类）');

assert.equal(isHedged('可能是并发写导致，要看 gate-timings.jsonl'), false);
ok('「可能」不在词表里，不误伤技术判断');

// ── 2. 文件级：代码块 / 引用块不算 ─────────────────────────────
{
  const md = [
    '# 标题',
    '',
    '大约是上周改的这里', // 命中
    '```',
    '我记得要跑这个命令', // 代码块里不判
    '```',
    '> 一般是先查再动', // 引用块不判
    '`应该` 这种词本来就是模糊的，见 ADR-0071', // 有锚
    '',
  ].join('\n');
  const hits = findHedges(md, 'x.md');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 3);
  ok('findHedges：跳过代码块与引用块，只报正文里的没锚行');
}

// ── 3. diff 只取新增行 ─────────────────────────────────────
{
  const diff = [
    'diff --git a/x.md b/x.md',
    '--- a/x.md',
    '+++ b/x.md',
    '@@ -1,0 +1,2 @@',
    '+我记得以前是这样的',
    '+一般是这么干的，见 ADR-0059',
    '-应该是旧的说法（删掉的不算）',
    '+```',
    '+大概是代码块里的示例',
    '+```',
  ].join('\n');
  const lines = addedLines(diff);
  assert.deepEqual(lines, ['我记得以前是这样的', '一般是这么干的，见 ADR-0059']);
  ok('addedLines：只取 + 行，跳过删除行与代码块内容');
}

// ── 4. 代码注释（v5.118）──────────────────────────────────────
{
  const js = [
    '#!/usr/bin/env node',
    '// 我记得这里是同步执行的', // 命中
    'const a = 1; // 好像是这个原因', // 命中（行尾注释）
    "const u = 'http://example.com'; // 见 ADR-0071", // 有锚，放行
    '  * 大概是块注释的续行', // 命中（续行）
    '/** 依据：ADR-0071 的取舍 */', // 有锚，放行
    "const url = 'a//b';", // // 在字符串里，不算注释
    'const b = 2; // 实测 3 次都复现', // 有锚，放行
  ].join('\n');
  const hits = findHedgesInCode(js, 'x.mjs');
  assert.deepEqual(hits.map((h) => h.line), [2, 3, 5]);
  ok('findHedgesInCode：行注释/行尾注释/块续行都判，字符串里的 // 与带锚句放行');
}

assert.equal(commentOf("const url = 'a//b';"), null);
ok('commentOf：// 落在字符串里 → 不当注释');

assert.equal(commentOf('const x = 1; // 我记得是异步的'), '我记得是异步的');
ok('commentOf：行尾注释抠出注释正文');

// ── 5. 提交说明（v5.118）──────────────────────────────────────
{
  const tmp = path.join(os.tmpdir(), `hedge_msg_${process.pid}.txt`);
  fs.writeFileSync(tmp, [
    'feat(guard): 注释也判（v5.118）',
    '',
    '我记得上次是这么修的', // 命中
    '实测 verify --only=docs 全绿，见 ADR-0071', // 有锚
    '# 这是 git 的注释行，不该判',
    '# 我记得这条是模板残留',
  ].join('\n'), 'utf8');
  const r = runMessage(tmp);
  fs.unlinkSync(tmp);
  assert.equal(r.ok, false);
  assert.equal(r.bad.length, 1);
  assert.equal(r.bad[0].line, 3);
  ok('runMessage：提交说明里没锚的模糊断言命中，git 注释行放行');
}

console.log(`\n✅ hedge-lint ${n} 条全绿`);