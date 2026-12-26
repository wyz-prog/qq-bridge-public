// T0 内容源回归：B 站公开接口的解析、白名单、配额、退避、落盘与「看到≠喜欢」。
//
// 约定同本仓库其他测试：测真实源码（import ../src/content-source-lib.js），
// 网络全部注入假 fetch，绝不发真请求；写盘一律 mkdtemp 隔离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveContentConfig, contentPaths, buildBiliUrl, assertAllowedUrl,
  normalizeBiliItems, fetchContent, recordItems, readItems, chooseItem,
  listChosen, consumeQuota
} from '../src/content-source-lib.js';

const T = Date.parse('2026-12-06T10:00:00+08:00');
const BVID = 'BV1xx411c7mD';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'content-test-'));
}

function fakeFetch(payload, { status = 200, plan = null } = {}) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const step = plan ? plan[Math.min(calls.length - 1, plan.length - 1)] : null;
    const st = step ? step.status : status;
    const body = step ? step.payload : payload;
    return { ok: st >= 200 && st < 300, status: st, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

const popularPayload = {
  code: 0,
  data: {
    list: [{
      bvid: BVID,
      title: '<em>标题</em> &amp; 更多',
      owner: { name: '某UP' },
      duration: 123
    }]
  }
};

test('① URL 只允许 https + api.bilibili.com', () => {
  assert.ok(assertAllowedUrl('https://api.bilibili.com/x/web-interface/popular'));
  assert.throws(() => assertAllowedUrl('http://api.bilibili.com/x'), /https/);
  assert.throws(() => assertAllowedUrl('https://evil.example.com/x'), /白名单/);
  assert.throws(() => assertAllowedUrl('https://api.bilibili.com.evil.com/x'), /白名单/);
});

test('② URL 构造：popular/ranking/view/comment 与参数校验', () => {
  assert.match(buildBiliUrl('popular', { page: 2, size: 10 }), /popular\?ps=10&pn=2$/);
  assert.match(buildBiliUrl('ranking'), /ranking\/v2\?rid=0&type=all$/);
  assert.match(buildBiliUrl('view', { bvid: BVID }), new RegExp(`bvid=${BVID}$`));
  assert.match(buildBiliUrl('comment', { aid: 123, page: 2, size: 20 }), /reply\?type=1&oid=123&pn=2&ps=20$/);
  assert.throws(() => buildBiliUrl('view', { bvid: 'bad' }), /bvid/);
  assert.throws(() => buildBiliUrl('comment', { aid: 0 }), /aid/);
  assert.throws(() => buildBiliUrl('nope'), /未知/);
});

test('③ 解析：HTML 清洗、字段齐全、评论单独归一', () => {
  const items = normalizeBiliItems('popular', popularPayload, { at: T });
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.id, `bilibili:${BVID}`);
  assert.equal(it.source, 'bilibili');
  assert.equal(it.kind, 'popular');
  assert.equal(it.title, '标题 & 更多');
  assert.equal(it.author, '某UP');
  assert.equal(it.duration, 123);
  assert.equal(it.chosenBySelf, false);
  assert.equal(it.started, false);
  assert.equal(it.finished, false);
  assert.equal(it.liked, false);
  assert.equal(it.whyChosen, '');

  const comments = normalizeBiliItems('comment', {
    code: 0,
    data: { replies: [{ rpid: 456, content: { message: '<b>好</b>看' }, member: { uname: '甲' } }] }
  }, { at: T, bvid: BVID });
  assert.equal(comments.length, 1);
  assert.equal(comments[0].id, 'bilibili:comment:456');
  assert.equal(comments[0].title, '好看');
  assert.equal(comments[0].author, '甲');
  assert.match(comments[0].url, /#reply456$/);
});

test('④ 开关关闭时不发请求', async () => {
  const dir = tmp();
  const fetchImpl = fakeFetch(popularPayload);
  const r = await fetchContent(dir, { kind: 'popular', cfg: { content: { enabled: false } }, fetchImpl, at: T });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'off');
  assert.equal(fetchImpl.calls.length, 0);
  assert.deepEqual(readItems(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑤ 成功抓取：带 UA/Referer、不带 Cookie、不跟随跳转，并落盘', async () => {
  const dir = tmp();
  const fetchImpl = fakeFetch(popularPayload);
  const cfg = { content: { enabled: true, dailyQuota: 5, retries: 0 } };
  const r = await fetchContent(dir, { kind: 'popular', cfg, fetchImpl, at: T });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(fetchImpl.calls.length, 1);
  const opts = fetchImpl.calls[0].opts;
  assert.equal(opts.credentials, 'omit');
  assert.equal(opts.redirect, 'error');
  assert.ok(opts.headers['User-Agent']);
  assert.equal(opts.headers.Referer, 'https://www.bilibili.com/');
  assert.equal(readItems(dir).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑥ 日配额：第三次不再发请求', async () => {
  const dir = tmp();
  const fetchImpl = fakeFetch(popularPayload);
  const cfg = { content: { enabled: true, dailyQuota: 2, retries: 0 } };
  assert.equal((await fetchContent(dir, { kind: 'popular', cfg, fetchImpl, at: T })).ok, true);
  assert.equal((await fetchContent(dir, { kind: 'popular', cfg, fetchImpl, at: T })).ok, true);
  const third = await fetchContent(dir, { kind: 'popular', cfg, fetchImpl, at: T });
  assert.equal(third.ok, false);
  assert.equal(third.reason, 'quota-exceeded');
  assert.equal(fetchImpl.calls.length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑦ 退避：500 后重试成功；404 不重试', async () => {
  const dir = tmp();
  const retryFetch = fakeFetch(null, { plan: [{ status: 500, payload: {} }, { status: 200, payload: popularPayload }] });
  const cfg = { content: { enabled: true, dailyQuota: 5, retries: 1, backoffMs: 0 } };
  const r = await fetchContent(dir, { kind: 'popular', cfg, fetchImpl: retryFetch, at: T, sleep: async () => {} });
  assert.equal(r.ok, true);
  assert.equal(retryFetch.calls.length, 2);

  const dir2 = tmp();
  const notFound = fakeFetch({}, { status: 404 });
  const r2 = await fetchContent(dir2, { kind: 'popular', cfg, fetchImpl: notFound, at: T, sleep: async () => {} });
  assert.equal(r2.ok, false);
  assert.equal(notFound.calls.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
});

test('⑧ 看到≠喜欢：推送来的不算，写明理由自己挑的才算', () => {
  const dir = tmp();
  const cfg = { content: { enabled: true } };
  const items = normalizeBiliItems('popular', popularPayload, { at: T });
  recordItems(dir, items, { cfg });
  assert.equal(listChosen(dir).length, 0);

  const noWhy = chooseItem(dir, { id: items[0].id, why: '   ' }, { cfg });
  assert.equal(noWhy.ok, false);
  assert.equal(noWhy.reason, 'no-why');

  const picked = chooseItem(dir, { id: items[0].id, why: '想看看他怎么讲这个题' }, { cfg });
  assert.equal(picked.ok, true);
  assert.equal(picked.item.chosenBySelf, true);
  assert.equal(picked.item.whyChosen, '想看看他怎么讲这个题');
  assert.equal(listChosen(dir).length, 1);

  // 第二次拉取不能把她自己的判断冲掉
  recordItems(dir, items, { cfg });
  const back = readItems(dir)[0];
  assert.equal(back.chosenBySelf, true);
  assert.equal(back.whyChosen, '想看看他怎么讲这个题');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑨ 同 id 去重，不重复开行', () => {
  const dir = tmp();
  const cfg = { content: { enabled: true } };
  const items = normalizeBiliItems('popular', popularPayload, { at: T });
  const a = recordItems(dir, items, { cfg });
  const b = recordItems(dir, items, { cfg });
  assert.equal(a.added, 1);
  assert.equal(b.added, 0);
  assert.equal(b.updated, 1);
  assert.equal(readItems(dir).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('⑩ 配额文件按 Asia/Shanghai 自然日重置', () => {
  const dir = tmp();
  const cfg = { content: { enabled: true, dailyQuota: 2 } };
  assert.equal(consumeQuota(dir, { at: T, cfg }).ok, true);
  assert.equal(consumeQuota(dir, { at: T + 1000, cfg }).ok, true);
  const over = consumeQuota(dir, { at: T + 2000, cfg });
  assert.equal(over.ok, false);
  // 第二天（+24h）重新从 0 开始
  assert.equal(consumeQuota(dir, { at: T + 86400000, cfg }).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
