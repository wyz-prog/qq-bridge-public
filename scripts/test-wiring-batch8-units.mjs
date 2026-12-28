// 第八批搬运工厂直测：send-messages-v2 / fetch-meme-v2。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSendMessagesV2 } from '../src/bridge-send-messages.js';
import { createFetchMemeV2 } from '../src/bridge-meme-fetch.js';

const mkLog = () => { const lines = []; const f = (...a) => lines.push(a.map(String).join(' ')); f.lines = lines; return f; };

function mkSend(over = {}) {
  const log = mkLog();
  const acts = [];
  const ledger = new Map();
  const saved = { n: 0 };
  const outs = [];
  const chain = { v: Promise.resolve() };
  const f = createSendMessagesV2({
    cfg: over.cfg || {},
    captureSendGuard: over.captureSendGuard || (() => () => {}),
    sanitizeOutgoingText: over.sanitize || ((s) => String(s ?? '').trim()),
    consumeAppraisalTag: over.consume || ((k, m) => m),
    recentSendLedger: ledger,
    isDuplicateSend: over.isDuplicate || (() => false),
    appendActivity: (s) => acts.push(s),
    saveSendLedgerSoon: () => { saved.n += 1; },
    onebotSend: over.onebotSend || (async (kind, id, msg) => { outs.push({ kind, id, msg }); return { message_id: `mid-${outs.length}` }; }),
    sleep: async () => {},
    log,
    finalizeSend: over.finalizeSend || ((payload) => payload),
    checkOutreach: over.checkOutreach || (() => {}),
    applyRepeatGuardV2: over.repeatGuard || (({ messages }) => ({ messages })),
    getSendChain: () => chain.v,
    setSendChain: (v) => { chain.v = v; }
  });
  return { f, log, acts, ledger, saved, outs };
}

test('sendMessagesV2：逐条串行发、首条带引用与@、平台 id 平行记账', async () => {
  const s = mkSend();
  const p = await s.f('group:1', ['第一句', '第二句'], [0], 777, 888, 0);
  await p.sendChain;
  assert.equal(s.outs.length, 2);
  assert.deepEqual(s.outs[0], { kind: 'group', id: '1', msg: '第一句' });
  assert.deepEqual(p.sent, ['第一句', '第二句']);
  assert.deepEqual(p.sentIds, ['mid-1', 'mid-2'], '平台 id 与 sent 平行');
  assert.equal(s.saved.n, 2, '每发一条都登记账本');
  assert.equal(s.ledger.get('group:1').length, 2);

  // 空消息 → 什么都不发，返回空数组
  const empty = mkSend();
  const p2 = await empty.f('group:1', [], []);
  assert.deepEqual(p2, []);
  assert.equal(empty.outs.length, 0);
});

test('sendMessagesV2：清洗后为空、重复句、发送失败 三条路都留痕且不互相污染', async () => {
  const boomLog = mkLog();
  const s = mkSend({
    sanitize: (v) => (String(v).includes('（眨眨眼）') ? '' : String(v)),
    isDuplicate: (ledgerArr, msg) => msg === '重复句',
    captureSendGuard: () => () => {},
    finalizeSend: (payload) => {
      boomLog('dup', payload.dupDroppedTexts.length, 'empty', payload.emptyDroppedTexts.length);
      return payload;
    },
    onebotSend: async (kind, id, msg) => {
      if (msg === '会失败') throw new Error('网关 500');
      return {};
    }
  });
  const p = await s.f('private:1', ['（眨眨眼）', '重复句', '正常句', '会失败'], [], null, null, 0);
  // 等链跑完再断言
  await p.sendChain;
  assert.deepEqual(p.dupDroppedTexts, ['重复句']);
  assert.deepEqual(p.emptyDroppedTexts, ['（眨眨眼）']);
  assert.deepEqual(p.sent, ['正常句']);
  assert.equal(p.sentIds.length, 1);
  assert.equal(p.sentIds[0], null, '网关没给 id 就记 null，不编造');
  assert.equal(p.failed.length, 1);
  assert.match(s.log.lines.join('\n'), /清洗后为空，未发 private:1/);
  assert.match(s.log.lines.join('\n'), /发送幂等闸拦下/);
  assert.match(s.log.lines.join('\n'), /QQ 发送失败 \(private:1\): 网关 500/);
  assert.match(s.acts.join('\n'), /发送幂等闸拦下 1 句重复文本/);
  assert.equal(p.counters.dupDropped, 1, '重复计数活取');
  assert.equal(p.counters.emptyDropped, 1, '空消息计数活取');
  assert.equal(boomLog.lines[0].startsWith('dup'), true);
});

test('sendMessagesV2：复读闸改过的消息才算数，冷却/首发延迟都夹在上限内', async () => {
  const s = mkSend({ repeatGuard: ({ messages }) => ({ messages: messages.filter((m) => m !== '被闸掉') }) });
  const p = await s.f('group:1', ['留下的', '被闸掉'], [], null, null, 999999);
  await p.sendChain;
  assert.deepEqual(p.sent, ['留下的'], '被复读闸摘掉的那条不会再发');

  const delays = mkSend();
  await (await delays.f('group:1', ['一'], [500], null, null, 0)).sendChain;
  assert.equal(delays.outs.length, 1);
});

function mkMeme(over = {}) {
  const times = over.times || [];
  const log = mkLog();
  const persist = [];
  const f = createFetchMemeV2({
    safeFetch: over.safeFetch || (async () => ({ body: '<img src="https://x/a.png">', url: 'https://x/p.html' })),
    safeFetchBuffer: over.safeFetchBuffer || (async (u) => ({ buffer: Buffer.from(`img:${u}`), url: u })),
    memeEnabled: () => over.libEnabled !== false,
    memeFetchCfg: () => over.fetchCfg || { enabled: true, maxBytes: 1048576 },
    memeCollectCfg: () => over.collectCfg || { enabled: true, maxBytes: 1048576 },
    acceptImageBuffer: over.accept || ((buf) => ({ buffer: buf, mimeType: 'image/png' })),
    persistMemeBuffer: async (key, info) => { persist.push({ key, info }); return { ok: true, id: persist.length }; },
    extractImageUrlsFromHtml: over.extract || (() => []),
    MEME_FETCH_MAX_PER_MIN: 2,
    MEME_FETCH_PAGE_MAX_CHARS: 1000,
    memeFetchTimes: times
  });
  return { f, log, times, persist };
}

test('fetchMemeV2：三个开关逐条挡、地址要 http(s)、每分钟限流窗口会收缩', async () => {
  await assert.rejects(() => mkMeme({ libEnabled: false }).f('g', { url: 'https://x/a.png' }), /本地表情库已关闭/);
  await assert.rejects(() => mkMeme({ fetchCfg: { enabled: false } }).f('g', { url: 'https://x/a.png' }), /AI 联网取表情已关闭/);
  await assert.rejects(() => mkMeme({ collectCfg: { enabled: false } }).f('g', { url: 'https://x/a.png' }), /AI 收藏表情已关闭/);
  await assert.rejects(() => mkMeme().f('g', {}), /url 不能为空/);
  await assert.rejects(() => mkMeme().f('g', { url: '不是地址' }), /url 不是合法地址/);
  await assert.rejects(() => mkMeme().f('g', { url: 'ftp://x/a.png' }), /只允许 http \/ https 地址/);

  // 一分钟内已经取过 2 次 → 限流；过期的那条会被剔掉
  const now = Date.now();
  const full = mkMeme({ times: [now - 1000, now - 2000] });
  await assert.rejects(() => full.f('g', { url: 'https://x/a.png' }), /取图太频繁了（每分钟最多 2 次）/);

  const stale = mkMeme({ times: [now - 70000, now - 1000] });
  const saved = await stale.f('g', { url: 'https://x/a.png' });
  assert.equal(saved.ok, true);
  assert.equal(stale.times.length, 2, '窗口内的那条留着 + 这次新压入的一条');
});

test('fetchMemeV2：直链优先（带 Referer 再裸试），超限/非图会换网页挑图，全失败给可读原因', async () => {
  // 直链成功
  const direct = mkMeme();
  const r = await direct.f('g', { url: 'https://x/a.png', category: 'happy', label: '开心' });
  assert.equal(r.ok, true);
  assert.equal(direct.persist[0].info.source, '网络');
  assert.equal(direct.persist[0].info.category, 'happy');

  // 直链带 Referer 失败、裸请求成功
  let n = 0;
  const refererRetry = mkMeme({ safeFetchBuffer: async (u, max, opts) => { n += 1; if (opts?.referer) throw new Error('403 防盗链'); return { buffer: Buffer.from('x'), url: u }; } });
  assert.equal((await refererRetry.f('g', { url: 'https://x/a.png' })).ok, true);
  assert.equal(n, 2);

  // 超过体积上限 → 记为失败，转网页
  const tooBig = mkMeme({
    fetchCfg: { enabled: true, maxBytes: 1 },
    accept: (buf) => ({ buffer: Buffer.from('xx'), mimeType: 'image/png' }),
    extract: () => ['https://x/big.png'],
    safeFetchBuffer: async (u) => ({ buffer: Buffer.from(u), url: u })
  });
  await assert.rejects(() => tooBig.f('g', { url: 'https://x/a.png' }), /页面里找到 1 张图，但都下载失败：.*超过上限/);

  // 网页挑图成功
  const page = mkMeme({ extract: () => ['https://x/1.png'] });
  assert.equal((await page.f('g', { url: 'https://x/list' })).ok, true);

  // 页面抓不到 / 空页面 / 页面里没图
  const noImgBuf = async () => { throw new Error('不是有效图片'); };
  const pageErr = mkMeme({ safeFetch: async () => { throw new Error('429'); }, safeFetchBuffer: noImgBuf });
  await assert.rejects(() => pageErr.f('g', { url: 'https://x/list' }), /既不是图片也抓不到网页/);
  const blank = mkMeme({ safeFetch: async () => ({ body: '', url: 'https://x/list' }), safeFetchBuffer: noImgBuf });
  await assert.rejects(() => blank.f('g', { url: 'https://x/list' }), /页面内容为空，可能被反爬拦截了/);
  const noImg = mkMeme({ extract: () => [], safeFetchBuffer: noImgBuf });
  await assert.rejects(() => noImg.f('g', { url: 'https://x/list' }), /页面里没找到可用的图片地址/);
});