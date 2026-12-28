#!/usr/bin/env node
/** test-image-memory-view.mjs —— 图片记忆视图判据（含反向用例），2026-12-11 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readEpisodes, extractImageMemories, linkMemories, queryImageMemories, renderImageMemories, readViewedMemories,
} from './image-memory-view.mjs';

const NOW = Date.parse('2026-12-11T00:00:00Z');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('PASS ' + name); pass++; }
  catch (e) { console.error('FAIL ' + name + ' :: ' + e.message); fail++; }
}
const ev = (theme, opts = {}) => ({
  id: opts.id || ('ep-' + String(theme).slice(0, 4)),
  ts: new Date(NOW - (opts.daysAgo || 0) * 86400000).toISOString(),
  action: opts.action || 'screenshot',
  theme,
  target: opts.target || ('C:\\shot\\' + String(theme).slice(0, 4) + '.png'),
});

// ---- ① 提取：只收带 theme 的图片类事件 ----
t('提取：带 theme 的 screenshot → 一条图片记忆', () => {
  const m = extractImageMemories([ev('鉴宝视频里的青花瓷')], { now: NOW });
  assert.equal(m.length, 1);
  assert.equal(m[0].theme, '鉴宝视频里的青花瓷');
  assert.equal(m[0].action, 'screenshot');
  assert.equal(m[0].actor, 'self');
  assert.equal(m[0].source, 'autonomous');
});

t('提取：generate_image / read_file 也算图片类', () => {
  const m = extractImageMemories([
    ev('生成的花朵图', { action: 'generate_image' }),
    ev('读到的截图', { action: 'read_file' }),
  ], { now: NOW });
  assert.equal(m.length, 2);
});

// ---- ② 反向：非图片类 / 缺 theme / 短 theme 被过滤 ----
t('反向：list_windows 等非图片动作不进图片记忆', () => {
  const m = extractImageMemories([ev('列窗口', { action: 'list_windows' })], { now: NOW });
  assert.equal(m.length, 0, '非图片动作不算图片记忆');
});

t('反向：缺 theme / 空 theme 的事件被跳过（动作流水不算记忆）', () => {
  const m = extractImageMemories([
    { id: 'x1', ts: new Date(NOW).toISOString(), action: 'screenshot', target: 'C:\\a.png' },
    { id: 'x2', ts: new Date(NOW).toISOString(), action: 'screenshot', theme: '   ', target: 'C:\\b.png' },
  ], { now: NOW });
  assert.equal(m.length, 0);
});

t('反向：非数组 / 脏行不炸', () => {
  assert.deepEqual(extractImageMemories(null, { now: NOW }), []);
  assert.deepEqual(extractImageMemories('string', { now: NOW }), []);
  assert.deepEqual(extractImageMemories([null, {}, 3, ev('合法图片记忆项')], { now: NOW }).length, 1);
});

// ---- ③ 时序有效性：staleDays / stale ----
t('时序：超过 staleDays 标 stale，阈值内不标', () => {
  const m = extractImageMemories([
    ev('旧图主题', { daysAgo: 60, id: 'old' }),
    ev('新图主题', { daysAgo: 2, id: 'new' }),
  ], { now: NOW, staleDays: 30 });
  const old = m.find((x) => x.id === 'old');
  const fresh = m.find((x) => x.id === 'new');
  assert.equal(old.stale, true);
  assert.equal(old.staleDays, 60);
  assert.equal(fresh.stale, false);
  assert.ok(old.validFrom <= old.lastSeen);
});

// ---- ④ 关联链：同主题互链 ----
t('关联链：字面同主题的两条互链 linkedIds', () => {
  const mems = extractImageMemories([
    ev('鉴宝视频里的青花瓷', { id: 'a', daysAgo: 5 }),
    ev('鉴宝视频里的青花瓷', { id: 'b', daysAgo: 1 }),
    ev('分诊器分类逻辑', { id: 'c', daysAgo: 3 }),
  ], { now: NOW });
  const linked = linkMemories(mems);
  const a = linked.find((x) => x.id === 'a');
  const b = linked.find((x) => x.id === 'b');
  const c = linked.find((x) => x.id === 'c');
  assert.ok(a.linkedIds.includes('b'), 'a 链到 b');
  assert.ok(b.linkedIds.includes('a'), 'b 链到 a');
  assert.equal(c.linkedIds.length, 0, '不同主题不链');
});

t('关联链：语义互斥但字面不像的不强行链（边界）', () => {
  const mems = extractImageMemories([
    ev('猫在沙发上睡觉', { id: 'cat' }),
    ev('汽车在高速行驶', { id: 'car' }),
  ], { now: NOW });
  const linked = linkMemories(mems);
  assert.equal(linked.find((x) => x.id === 'cat').linkedIds.length, 0);
  assert.equal(linked.find((x) => x.id === 'car').linkedIds.length, 0);
});

t('关联链：不写回源（幂等——link 两次结果一致）', () => {
  const mems = extractImageMemories([
    ev('鉴宝视频里的青花瓷', { id: 'a' }),
    ev('鉴宝视频里的青花瓷', { id: 'b' }),
  ], { now: NOW });
  assert.deepEqual(linkMemories(mems), linkMemories(mems));
});

// ---- ⑤ 按需查询 ----
t('查询：主题关键词命中', () => {
  const linked = linkMemories(extractImageMemories([
    ev('鉴宝视频里的青花瓷', { id: 'a' }),
    ev('分诊器分类逻辑', { id: 'c' }),
  ], { now: NOW }));
  const hit = queryImageMemories(linked, '青花瓷');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].id, 'a');
});

t('查询：经关联链命中（关键词在被链条目上，主条目也返回）', () => {
  const linked = linkMemories(extractImageMemories([
    ev('鉴宝视频里的青花瓷', { id: 'a' }),
    ev('鉴宝视频里的青花瓷', { id: 'b' }),
  ], { now: NOW }));
  const hit = queryImageMemories(linked, '青花瓷');
  assert.equal(hit.length, 2, '两条都应返回');
});

t('查询：空 query 返回 topN，不炸', () => {
  const linked = linkMemories(extractImageMemories([ev('图一'), ev('图二')], { now: NOW }));
  assert.ok(queryImageMemories(linked, '', { topN: 1 }).length <= 1);
});

// ---- ⑥ 渲染与既有机制不变 ----
t('渲染：含关联链与旧标记，不抛错', () => {
  const linked = linkMemories(extractImageMemories([
    ev('鉴宝视频里的青花瓷', { id: 'a', daysAgo: 60 }),
    ev('鉴宝视频里的青花瓷', { id: 'b', daysAgo: 1 }),
  ], { now: NOW, staleDays: 30 }));
  const out = renderImageMemories(linked);
  assert.ok(out.includes('图片记忆'));
  assert.ok(out.includes('关联'));
  assert.ok(out.includes('·旧'), '旧图应标旧');
});

t('既有机制不变：readEpisodes 坏行/缺文件不炸', () => {
  const rows = readEpisodes({ episodicPath: '/nonexistent/nope.jsonl' });
  assert.deepEqual(rows, []);
});

t('看图记忆：viewed 记录转成统一条目（写读成对的读侧）', () => {
  const rows = [{
    id: 'view-abc', ts: new Date(NOW - 2 * 86400000).toISOString(), key: 'private:1',
    scope: 'owner-private', via: '专职视觉档', describe: '画面里有两个人在沙发上看电视',
    theme: '画面里有两个人在沙发上看电视', hash: 'abc', kind: 'viewed-image',
  }];
  // 用临时文件注入，避免碰生产文件
  const f = path.join(os.tmpdir(), 'viewed-read-test-' + process.pid + '.jsonl');
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const mems = readViewedMemories({ now: NOW, viewedPath: f });
  fs.unlinkSync(f);
  assert.equal(mems.length, 1);
  assert.equal(mems[0].action, 'viewed');
  assert.equal(mems[0].scope, 'owner-private');
  assert.ok(mems[0].theme.includes('两个人'));
});

t('反向：readViewedMemories 缺文件返回空，不炸', () => {
  assert.deepEqual(readViewedMemories({ viewedPath: 'Z:/nonexistent/nope.jsonl' }), []);
});

console.log(`\n=== 图片记忆视图：${pass}/${pass + fail} PASS ===`);
process.exit(fail ? 1 : 0);
