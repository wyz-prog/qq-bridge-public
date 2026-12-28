#!/usr/bin/env node
/**
 * 判据：静态资源（three-bundle.js 1.1 MB）的 If-None-Match 判定要认 HTTP 允许的写法。
 * 2026-12-25 起因：审查建议指出原来写的是 `req.headers['if-none-match'] === etag` 全等比较，
 * 而 HTTP 允许这个头是列表（`"a", "b"`）或 `*`，真发过来时 304 走不到 → 每次都重下 1.1 MB。
 * 本判据锁四件事：单值命中 / 列表里任一项命中 / `*` 命中 / 不相关值不命中（不能一律放 304）。
 */
import assert from 'node:assert/strict';
import { ifNoneMatchHits, staticSecHeaders } from '../src/http/static-asset.js';

const etag = 'W/"1189549-1766600000000"';

assert.equal(ifNoneMatchHits(etag, etag), true, '单值命中');
assert.equal(ifNoneMatchHits(`"other", ${etag}`, etag), true, '列表里第二项命中');
assert.equal(ifNoneMatchHits(`${etag} , "other"`, etag), true, '列表里第一项命中（带空格）');
assert.equal(ifNoneMatchHits('*', etag), true, '通配符命中');
assert.equal(ifNoneMatchHits('W/"1189549-1766600000001"', etag), false, '版本不同不许命中');
assert.equal(ifNoneMatchHits('', etag), false, '没有这个头不许命中');
assert.equal(ifNoneMatchHits(undefined, etag), false, 'undefined 不许命中');
assert.equal(ifNoneMatchHits('"a,b"', etag), false, '引号内含逗号是一个整体值，切开也不能误命中');

// staticSecHeaders：必须剔掉 Cache-Control（否则 no-store 赢，ETag/缓存白做），其余安全头原样保留。
const sec = staticSecHeaders({ 'Cache-Control': 'no-store', 'Content-Type': 'text/javascript', 'X-Test': '1' });
assert.equal(sec['Cache-Control'], undefined, 'cache-control 必须剔掉');
assert.equal(sec['Content-Type'], 'text/javascript', '其余安全头保留');
assert.equal(sec['X-Test'], '1', '自定义安全头保留');
assert.deepEqual(staticSecHeaders(null), {}, '空入参返回空对象');

console.log('✔ console-etag-match：12 条断言通过（列表比对 + 安全头去缓存指令）');
