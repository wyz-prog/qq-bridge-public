#!/usr/bin/env node
/**
 * 判据：/api/library/tree（展厅项目树）的 30 秒缓存真的在生效。
 * 2026-12-25 起因：用户报「点开某一块要十几秒」，实测该接口每次 1.3~1.8 秒且完全不缓存，
 * 而它正是控制台首屏 5 个请求之一。修法是给 buildTree 加与 buildLibrary 同样的 LIB_CACHE_MS 窗口。
 * 本判据锁三件事：
 *   ① 形状：返回 zones / projects 两个数组（不是空壳）
 *   ② 缓存：30 秒内第二次调用返回同一对象（真命中，不是重算后恰好相等）
 *   ③ 出口：传 { force: true } 必须绕开缓存（人工核对磁盘现状时用）
 */
import assert from 'node:assert/strict';
import { buildTree } from './library-index.mjs';

const t0 = Date.now();
const a = buildTree();
const coldMs = Date.now() - t0;
assert.ok(Array.isArray(a.zones), 'zones 必须是数组');
assert.ok(Array.isArray(a.projects), 'projects 必须是数组');

const t1 = Date.now();
const b = buildTree();
const warmMs = Date.now() - t1;
assert.equal(a, b, '30 秒内第二次调用应返回同一对象（缓存命中）');
assert.ok(warmMs <= Math.max(20, coldMs), `命中缓存不该比冷调用还慢（冷 ${coldMs}ms / 热 ${warmMs}ms）`);

const c = buildTree({ force: true });
assert.notEqual(a, c, 'force:true 必须绕开缓存重新扫盘');
assert.ok(Array.isArray(c.projects), 'force 重算后结构不变');

console.log(`✔ library-tree-cache：4 条断言通过（冷 ${coldMs}ms / 热 ${warmMs}ms / 项目 ${a.projects.length} 个）`);
