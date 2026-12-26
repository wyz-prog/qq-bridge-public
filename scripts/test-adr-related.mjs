#!/usr/bin/env node
// test-adr-related.mjs — ADR「关联：」口径与搬家对齐的纯函数回归（2026-12-21）。
//
// 为什么要有：src 按域搬家后 60 多处 ADR 关联指向旧路径，三份各写一套正则的实现互相打架
// （本地红 / CI 绿 / relink 当成可搬家）。这里把口径钉死：
//   · `bridge.js`、`scanLayering()`、`state/x` 不是链接；
//   · `src/text-split.js` 是链接，搬家后能按同名唯一命中对齐到 `src/text/text-split.js`；
//   · 同名多命中/零命中一律不猜，交人工。
import assert from 'node:assert/strict';
import { isRelatedPath, relatedPaths, isRuntimePath } from './lib/adr-related.mjs';
import { resolveMovedPath, relinkAdrText } from './lib/adr-relink.mjs';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };

t('带域前缀的文件才算链接', () => {
  assert.equal(isRelatedPath('src/text-split.js'), true);
  assert.equal(isRelatedPath('scripts/test-a.mjs'), true, '形态对就算链接，存在性另判');
  assert.equal(isRelatedPath('src/text/text-split.js'), true);
  assert.equal(isRelatedPath('docs/adr/README.md'), true);
});

t('代码名/裸文件名/通配不是链接', () => {
  assert.equal(isRelatedPath('bridge.js'), false, '裸文件名不算（ADR 里常拿它指代码概念）');
  assert.equal(isRelatedPath('scanLayering()'), false);
  assert.equal(isRelatedPath('src/*.js'), false);
  assert.equal(isRelatedPath('.task-state/'), false, '目录不是文件');
});

t('运行态路径不参与存在性判断', () => {
  assert.equal(isRuntimePath('.task-state/verify-history.jsonl'), true);
  assert.equal(isRuntimePath('state/experience/x.json'), true);
  assert.equal(isRuntimePath('src/a.js'), false);
});

t('relatedPaths 只取「关联：」行、去重保序', () => {
  const text = ['## 背景', '`src/no.js`', '- 关联：`src/a.js`、`src/b.js`、`src/a.js`、`bridge.js`'].join('\n');
  assert.deepEqual(relatedPaths(text), ['src/a.js', 'src/b.js']);
});

t('搬家按同名唯一命中对齐', () => {
  const files = ['src/text/text-split.js', 'src/memory/memory-scale.js'];
  const exists = (p) => files.includes(p);
  assert.deepEqual(resolveMovedPath('src/text-split.js', exists, files), { to: 'src/text/text-split.js' });
  assert.deepEqual(resolveMovedPath('src/text/text-split.js', exists, files), { to: 'src/text/text-split.js' }, '已在新位置就原样');
});

t('同名多命中判歧义、零命中判缺失，都不猜', () => {
  const files = ['src/a/tool.js', 'src/b/tool.js'];
  const exists = (p) => files.includes(p);
  const amb = resolveMovedPath('src/tool.js', exists, files);
  assert.equal(amb.reason, 'ambiguous');
  assert.equal(amb.candidates.length, 2);
  assert.equal(resolveMovedPath('src/gone.js', exists, files).reason, 'missing');
});

t('跨域不猜：src 的文件不会对齐到 scripts 里同名', () => {
  const files = ['scripts/thing.js'];
  const exists = (p) => files.includes(p);
  assert.equal(resolveMovedPath('src/thing.js', exists, files).reason, 'missing');
});

t('relinkAdrText 只改「关联：」行，正文一字不动', () => {
  const files = ['src/text/text-split.js'];
  const exists = (p) => files.includes(p);
  const text = ['## 决策', '正文提到 src/text-split.js 是旧路径但不该被改。', '- 关联：`src/text-split.js`、`bridge.js`'].join('\n');
  const r = relinkAdrText(text, (p) => resolveMovedPath(p, exists, files));
  assert.deepEqual(r.changed, [{ from: 'src/text-split.js', to: 'src/text/text-split.js' }]);
  assert.ok(r.text.includes('正文提到 src/text-split.js 是旧路径但不该被改。'), '正文不能被回溯改写');
  assert.ok(r.text.includes('- 关联：`src/text/text-split.js`、`bridge.js`'));
});

console.log(`\n${n} 通过 / 0 失败`);
