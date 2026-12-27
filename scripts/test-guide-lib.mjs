#!/usr/bin/env node
/**
 * guide-lib 单测：手册的解析 / 检索 / 读取 / 降级。
 *
 * 这里用**独立临时目录**造 fixture，不依赖 knowledge-base/guides 的真实内容——
 * 手册正文以后会改、会加，测试不该跟着正文一起漂。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GUIDES_DEFAULTS,
  guideCatalog,
  listGuides,
  parseFrontmatter,
  readGuide,
  searchGuides,
  splitSections
} from '../src/guide-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-test-'));
const DIR = path.join(tmp, 'guides');
fs.mkdirSync(DIR, { recursive: true });

let failures = 0;
let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL  ${name}\n      ${e?.message ?? e}`);
  }
}

// ── fixture ────────────────────────────────────────────────────────────────
fs.writeFileSync(path.join(DIR, 'animated-gif.md'), `---
id: animated-gif
title: 画动图（GIF）——怎么描述、怎么选模式
tags: [动图, gif, 画图, 动画]
intent: 有人要会动的图的时候查
updated: 2026-11-14
---

# 画动图

开头这段是前言，不属于任何小节。

## 一、先判断

动图不是静图的升级版。

## 二、描述怎么写（关键）

只写一个动作，锁死镜头。

## 三、额度

10 分钟最多 2 条。
`, 'utf8');

fs.writeFileSync(path.join(DIR, 'voice.md'), `---
id: voice
title: 发语音
tags: [语音, 声音]
intent: 想出声的时候查
---

## 一、什么时候出声

撒娇、道晚安可以用。
`, 'utf8');

// 故意的坏文件：没有 frontmatter，只能靠文件名兜底，且不能把整次检索弄崩。
fs.writeFileSync(path.join(DIR, 'broken.md'), '这里没有 frontmatter，正文也不长。\n', 'utf8');

// ── 1. frontmatter 解析 ────────────────────────────────────────────────────
console.log('\n## frontmatter');
test('解析标量与数组', () => {
  const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(DIR, 'animated-gif.md'), 'utf8'));
  assert.equal(meta.id, 'animated-gif');
  assert.deepEqual(meta.tags, ['动图', 'gif', '画图', '动画']);
  assert.match(meta.intent, /会动的图/);
  assert.ok(body.startsWith('\n# 画动图') || body.startsWith('# 画动图'), `正文应去掉 frontmatter：${body.slice(0, 20)}`);
  assert.ok(!body.includes('id: animated-gif'), '正文不应残留 frontmatter');
});

test('无 frontmatter 的文件不抛错', () => {
  const { meta, body } = parseFrontmatter('纯正文\n');
  assert.deepEqual(meta, {});
  assert.equal(body.trim(), '纯正文');
});

// ── 2. 小节切分 ────────────────────────────────────────────────────────────
console.log('\n## 小节');
test('按 ## 切小节，## 前的内容归入 intro', () => {
  const { intro, sections } = splitSections('\n# 标题\n\n前言一句\n\n## 甲\n内容甲\n\n## 乙\n内容乙\n');
  assert.match(intro, /前言一句/);
  assert.equal(sections.length, 2);
  assert.deepEqual(sections.map((s) => s.title), ['甲', '乙']);
  assert.equal(sections[0].text.trim(), '内容甲');
});

// ── 3. 列表 ────────────────────────────────────────────────────────────────
console.log('\n## 列表');
test('坏文件不影响其它手册，id 回落到文件名', () => {
  const all = listGuides(DIR);
  assert.equal(all.length, 3);
  const broken = all.find((g) => g.file === 'broken.md');
  assert.equal(broken.id, 'broken');
  assert.equal(broken.title, 'broken');
  assert.deepEqual(broken.tags, []);
});

test('目录不存在时返回空数组而不是抛错', () => {
  assert.deepEqual(listGuides(path.join(tmp, 'not-exist')), []);
});

test('catalog 只给元信息，不带正文', () => {
  const cat = guideCatalog(DIR);
  assert.equal(cat.length, 3);
  assert.ok(cat.every((x) => !('body' in x)), '目录不应携带正文');
  assert.ok(cat.find((x) => x.id === 'animated-gif').sections.includes('二、描述怎么写（关键）'));
});

// ── 4. 检索 ────────────────────────────────────────────────────────────────
console.log('\n## 检索');
test('标题命中排第一', () => {
  const r = searchGuides(DIR, '动图');
  assert.equal(r[0].id, 'animated-gif');
  // 归一口径：bigramScore 除以 qGrams.size / 3，满分 1；标题级全中应接近 1
  assert.ok(r[0].score >= 0.9, `标题级命中分数应偏高：${r[0].score}`);
  assert.ok(r[0].score <= 1.0001, `分数不应超过 1：${r[0].score}`);
});

test('标签命中也能找到（gif → 动图那篇）', () => {
  const r = searchGuides(DIR, 'gif');
  assert.equal(r[0]?.id, 'animated-gif');
});

test('口语化问法能对上', () => {
  const r = searchGuides(DIR, '怎么让图动起来');
  assert.ok(r.some((x) => x.id === 'animated-gif'), `应命中动图手册：${JSON.stringify(r)}`);
});

test('无关问题不硬凑结果', () => {
  assert.deepEqual(searchGuides(DIR, '量子力学'), []);
  assert.deepEqual(searchGuides(DIR, ''), []);
});

test('检索结果只带摘录，不带全文', () => {
  const r = searchGuides(DIR, '动图');
  assert.ok(r.length > 0);
  assert.ok(!('body' in r[0]), '检索结果不应携带 body');
  assert.ok(r[0].excerpt.length <= 160, `摘录应短：${r[0].excerpt.length}`);
  assert.ok(Array.isArray(r[0].sections) && r[0].sections.length === 3);
});

test('limit 生效', () => {
  const r = searchGuides(DIR, '图 语音 声音 动', { limit: 1 });
  assert.equal(r.length, 1);
});

test('minScore 调高后宁缺勿滥', () => {
  const r = searchGuides(DIR, '怎么让图动起来', { minScore: 2.5 });
  assert.deepEqual(r, []);
});

// ── 5. 读取 ────────────────────────────────────────────────────────────────
console.log('\n## 读取');
test('按 id 读全文', () => {
  const r = readGuide(DIR, 'animated-gif');
  assert.equal(r.ok, true);
  assert.equal(r.title, '画动图（GIF）——怎么描述、怎么选模式');
  assert.match(r.body, /只写一个动作/);
  assert.equal(r.sections.length, 3);
  assert.equal(r.truncated, false);
});

test('按标题片段读全文', () => {
  const r = readGuide(DIR, '画动图');
  assert.equal(r.ok, true);
  assert.equal(r.id, 'animated-gif');
});

test('语义对不上时退化成检索仍能读到', () => {
  const r = readGuide(DIR, '会动的图');
  assert.equal(r.ok, true);
  assert.equal(r.id, 'animated-gif');
});

test('section 命中只返回该节', () => {
  const r = readGuide(DIR, 'animated-gif', { section: '描述' });
  assert.equal(r.ok, true);
  assert.equal(r.section, '二、描述怎么写（关键）');
  assert.match(r.body, /锁死镜头/);
  assert.ok(!r.body.includes('10 分钟最多 2 条'), '不应把别的节带出来');
});

test('section 不存在时给出可选小节，不 500', () => {
  const r = readGuide(DIR, 'animated-gif', { section: '不存在的节' });
  assert.equal(r.ok, false);
  assert.match(r.error, /没有/);
  assert.equal(r.sections.length, 3);
});

test('topic 不存在时给出 available 列表', () => {
  const r = readGuide(DIR, '查无此手册');
  assert.equal(r.ok, false);
  assert.equal(r.available.length, 3);
  assert.ok(r.available.every((x) => x.id && x.title));
});

test('超长手册按 maxChars 截断并标注', () => {
  const r = readGuide(DIR, 'animated-gif', { maxChars: 40 });
  assert.equal(r.truncated, true);
  assert.match(r.body, /已截断/);
  assert.ok(r.body.length < 120, `截断后应短：${r.body.length}`);
});

test('空 topic 不误命中第一篇', () => {
  const r = readGuide(DIR, '');
  assert.equal(r.ok, false);
});

// ── 6. 真实手册（内容契约，不校验具体措辞）─────────────────────────────────
console.log('\n## 真实手册');
test('knowledge-base/guides 能被检索到，且动图那篇有描述与模式两节', () => {
  const dir = path.join(ROOT, 'knowledge-base', 'guides');
  // 2026-12-19：镜像仓按入库边界**故意不含** knowledge-base（同 identity/roles/constitution），
  // 所以 CI 上这个目录根本不存在 —— 这条判据在 CI 上无从判定，只能 SKIP 并说明，
  // 不能让它变成"永远红"的假警报。本机 verify 会照常跑这一条。
  if (!fs.existsSync(dir)) {
    console.log(`## SKIP 真实手册：本检出不含 ${dir}（镜像仓按边界剔除 knowledge-base，属预期），留本机判定`);
    return;
  }
  const r = searchGuides(dir, '动图');
  // 2026-12-19：CI 上这条一直红（连一条都没命中），本机 Windows 怎么跑都绿，
  // 单看一句「应能命中」查不出差别在哪，所以把检索依赖的现场一起打出来：
  // 目录里有几个 md、每个解析出的 title/tags、以及不加阈值时各自的分数。
  if (!r.length) {
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
    const listed = listGuides(dir).map((g) => `${g.id}(title=${g.title || '-'}|tags=${(g.tags || []).join('/') || '-'}|len=${(g.body || '').length})`);
    const raw = searchGuides(dir, '动图', { minScore: 0 });
    assert.fail(`真实手册应能命中「动图」；dir=${dir} 存在=${fs.existsSync(dir)}；md ${files.length} 个：${files.join(', ')}；`
      + `listGuides=${listed.join(' ; ')}；minScore=0 时命中 ${raw.length} 条：${raw.map((x) => `${x.id}:${x.score}`).join(', ')}`);
  }
  const g = readGuide(dir, r[0].id);
  assert.equal(g.ok, true);
  assert.ok(g.sections.some((s) => s.includes('描述')), `缺少描述小节：${g.sections.join('|')}`);
  assert.ok(g.sections.some((s) => s.includes('模式')), `缺少模式小节：${g.sections.join('|')}`);
  assert.ok(g.body.length <= GUIDES_DEFAULTS.maxBodyChars, '未超单次读取上限');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${failures ? 'FAILED' : 'ALL PASS'}  passed=${passed} failures=${failures}`);
process.exit(failures ? 1 : 0);
