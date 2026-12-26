#!/usr/bin/env node
/**
 * test-recon-gate-strict.mjs — 调研闸「验笔迹」回归（2026-12-24）
 *
 * 验的是那次改动本身：老大问「为什么每轮还是不去查社区」，查实旧闸只验字段非空，
 * 手打一句编的来源就能过。本测试把旧行为的每个口子都钉成一条用例：
 *   ① quote 短于 20 字 → 拒
 *   ② quote 够长但正文里没有（= 编的）→ 拒
 *   ③ 正文文件不存在 → 拒
 *   ④ 一笔两个文件只覆盖一个 → 拒（旧版 some() 会放行）
 *   ⑤ 全齐 → 过
 *   ⑥ HTTP 4xx 的来源 → 拒
 *   ⑦ norm 能剥掉标签差异（正文带 <code>，quote 不带）
 * 纯本地，不联网，临时 root 自建自清。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkRecon, norm, quoteKey, loadRecords, resolveMaxReuse } from './recon-gate.mjs';

const PAGE = '<html><body><p>虚拟滚动只渲染可视区域内的行，因此长列表的 DOM 节点数保持常量。</p></body></html>';
const QUOTE = '虚拟滚动只渲染可视区域内的行，因此长列表的 DOM 节点数保持常量';
const now = Date.now();

function mkRoot(records, bodies = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-strict-'));
  const dir = path.join(root, 'state/recon');
  fs.mkdirSync(dir, { recursive: true });
  records.forEach((r, i) => fs.writeFileSync(path.join(dir, `r${i}.json`), JSON.stringify(r)));
  for (const [rel, text] of Object.entries(bodies)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

const base = (over = {}) => ({
  at: new Date(now).toISOString(),
  files: ['scripts/a.mjs'],
  local: { finding: '本机实测 console.html 2016.5 KB' },
  community: {
    finding: '社区口径：长列表用虚拟滚动',
    source: 'https://example.org/virtual-scroll',
    quote: QUOTE,
    fetched: { kind: 'http', status: 200, finalUrl: 'https://example.org/virtual-scroll', title: 'x', bytes: PAGE.length, at: new Date(now).toISOString() },
    bodyFile: 'state/recon/r0.body.txt',
    ...over,
  },
});

test('① quote 短于 20 字 → 拒', () => {
  const root = mkRoot([base({ quote: '虚拟滚动' })], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, false, '应拒，实际放行');
  assert.match(r.reason, /20/, '理由应提到字数：' + r.reason);
});

test('② quote 够长但正文里没有（编的）→ 拒', () => {
  const root = mkRoot([base({ quote: '这段文字根本不在那个页面里，是我现编出来骗过闸的一句话' })], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, false, '应拒，实际放行');
  assert.match(r.reason, /找不到/, '理由应说找不到：' + r.reason);
});

test('③ 正文文件不存在 → 拒', () => {
  const root = mkRoot([base()], {});
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, false, '应拒，实际放行');
  assert.match(r.reason, /读不到/, '理由应说正文读不到：' + r.reason);
});

test('④ 两个文件只覆盖一个 → 拒（旧版 some 会放行）', () => {
  const root = mkRoot([base()], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs', 'scripts/b.mjs'], message: '', now });
  assert.equal(r.ok, false, '应拒，实际放行');
  assert.match(r.reason, /scripts\/b\.mjs/, '理由应点名没覆盖的文件：' + r.reason);
});

test('⑤ 全齐 → 过', () => {
  const root = mkRoot([base()], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, true, '应放行，实际拒：' + r.reason);
});

test('⑥ HTTP 4xx 的来源 → 拒', () => {
  const root = mkRoot([base({ fetched: { kind: 'http', status: 404, finalUrl: 'https://example.org/x', bytes: 10, at: new Date(now).toISOString() } })], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, false, '应拒，实际放行');
  assert.match(r.reason, /404/, '理由应提到 404：' + r.reason);
});

test('⑦ norm 能剥掉标签差异（正文带 <code>，quote 不带）', () => {
  const withTag = '<p>长列表用 <code>虚拟滚动</code> 只渲染可视区域。</p>';
  assert.ok(norm(withTag).includes(norm('长列表用 虚拟滚动 只渲染可视区域')), 'norm 未对齐');
});

// ⑧⑨ 引文复用上限（2026-12-26 加）：闸能拦「编」，拦不住「敷衍」——
// 实测 state/recon/ 469 条里，nodejs assert 那一句被 40 次拿去交差，跟改动毫不相干。
// 这两条把「同一句原句最多服务 3 个任务」钉成判据。
test('⑧ 同一句引文第 4 次出现 → 拒（复用上限 3）', () => {
  const olds = [base(), base(), base()].map((r) => ({ ...r, files: ['scripts/old.mjs'] }));
  const mine = base();
  const root = mkRoot([...olds, mine], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, false, '应拒，实际放行：同一句已用过 3 次仍被接受');
  assert.match(r.reason, /4 个任务用过/, '理由应报出复用次数：' + r.reason);
});

test('⑨ 同一句引文第 3 次出现 → 仍放行（上限是 3，不是 2）', () => {
  const olds = [base(), base()].map((r) => ({ ...r, files: ['scripts/old.mjs'] }));
  const mine = base();
  const root = mkRoot([...olds, mine], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, true, '应放行，实际拒：' + r.reason);
});

// ⑩⑪⑫ 收 e0eb1e23 回执的三条（按任务去重 / 来源写法归一 / 环境变量写错不该静默关掉上限）
test('⑩ 同一条 task 落了 4 条同引文记录 → 只算 1 个任务，放行', () => {
  const t = 'fix(x): 同一件事';
  // task 是记录顶层字段（base() 的 over 只展开进 community），别写进 community
  const same = [0, 1, 2].map(() => ({ ...base(), files: ['scripts/old.mjs'], task: t }));
  const mine = { ...base(), task: t };
  const root = mkRoot([...same, mine], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, true, '同一任务重落不该算复用：' + r.reason);
});

test('⑪ 同一页的 #锚点 / 尾斜杠 / http 写法算出同一个键', () => {
  const q = '虚拟滚动只渲染可视区域内的行，因此长列表的 DOM 节点数保持常量';
  const k = (s) => quoteKey({ community: { source: s, quote: q } });
  assert.equal(k('https://a.org/doc'), k('https://a.org/doc#top'), '锚点未归一');
  assert.equal(k('https://a.org/doc'), k('https://a.org/doc/'), '尾斜杠未归一');
  assert.equal(k('https://a.org/doc'), k('http://A.org/doc'), 'http/https 或大小写未归一');
  assert.notEqual(k('https://a.org/doc'), k('https://a.org/doc?id=2'), 'query 不该被剥（不同页）');
});

test('⑫ RECON_MAX_REUSE 写成非数字时回默认 3，不静默关掉上限', () => {
  assert.equal(resolveMaxReuse('abc'), 3, 'NaN 时应回默认');
  assert.equal(resolveMaxReuse('0'), 3, '0 不是合法上限，回默认');
  assert.equal(resolveMaxReuse('5'), 5, '合法值应被采纳');
  assert.equal(resolveMaxReuse(undefined), 3, '未设回默认');
});

// ⑬⑭ 收 6e37bb7 / 9874765：坏记录不炸闸；纯标签/实体 quote 剥后不足字数应拒。
test('⑬ 内容为 null / 原始值的坏记录被跳过，不炸 fresh 过滤', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-null-'));
  const dir = path.join(root, 'state/recon');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'n1.json'), 'null');
  fs.writeFileSync(path.join(dir, 'n2.json'), '"just a string"');
  fs.writeFileSync(path.join(dir, 'n3.json'), '42');
  assert.equal(loadRecords(root).length, 0, 'null/原始值记录应被跳过');
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, false, '无有效记录应拦，而不是抛 TypeError：' + r.reason);
  assert.match(r.reason, /开工调研记录缺失/, '理由应是缺记录：' + r.reason);
});

test('⑭ 只塞 HTML 标签/实体、剥后不足 20 字的 quote → 拒', () => {
  const tagQuote = '<div><div><div><div><div></div></div></div></div></div>&nbsp;&nbsp;';
  const root = mkRoot([base({ quote: tagQuote })], { 'state/recon/r0.body.txt': PAGE });
  const r = checkRecon({ root, todo: ['scripts/a.mjs'], message: '', now });
  assert.equal(r.ok, false, '应拒，实际放行：' + r.reason);
  assert.match(r.reason, /剥掉标签|只剩/, '理由应说剥标签后字数：' + r.reason);
});


