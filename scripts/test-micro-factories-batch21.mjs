// 微型搬运工厂批量直测（第 21 批）：10 个模块。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';

import { appendRecallArchive, recallArchivePath } from '../src/recall-archive.js';
import { lateNote, LATE_MS } from '../src/late-note.js';
import { createApplyPinnedChain } from '../src/bridge-apply-pinned-chain.js';
import { createQuotaRatioOf } from '../src/bridge-quota-ratio-of.js';
import { createClearSocialV2Timers } from '../src/bridge-clear-social-v2-timers.js';
import { createScopeCfg } from '../src/bridge-scope-cfg.js';
import { createResolveFilePathForV2 } from '../src/bridge-resolve-file-path-for-v2.js';
import { createTakeMemeJobNotices } from '../src/bridge-take-meme-job-notices.js';
import { createPruneMediaCache } from '../src/bridge-prune-media-cache.js';
import { createHandleToolAuthVerdict } from '../src/bridge-handle-tool-auth-verdict.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) recall-archive
{
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'recall-arc-'));
  assert.equal(recallArchivePath(dir), nodePath.join(dir, 'recall-archive.jsonl'));
  assert.equal(appendRecallArchive(dir, { a: 1 }), true);
  const body = fs.readFileSync(nodePath.join(dir, 'recall-archive.jsonl'), 'utf8');
  assert.equal(body, '{"a":1}\n', '一条记录一行 JSON');
  const nested = nodePath.join(dir, 'deep', 'er');
  assert.equal(appendRecallArchive(nested, { b: 2 }), true, '目录不存在会自动建');
  assert.equal(fs.existsSync(nodePath.join(nested, 'recall-archive.jsonl')), true);
  // 超过 5MB 先轮转
  fs.writeFileSync(nodePath.join(dir, 'recall-archive.jsonl'), Buffer.alloc(5 * 1024 * 1024 + 1));
  assert.equal(appendRecallArchive(dir, { c: 3 }), true);
  assert.equal(fs.existsSync(nodePath.join(dir, 'recall-archive.1.jsonl')), true, '超 5MB 轮转成 .1');
  assert.deepEqual(JSON.parse(fs.readFileSync(nodePath.join(dir, 'recall-archive.jsonl'), 'utf8').trim()), { c: 3 });
  // 目标位置被一个文件占住 → mkdir 失败 → 返回 false（不抛）
  const blocker = nodePath.join(dir, 'file-as-dir');
  fs.writeFileSync(blocker, 'x');
  assert.equal(appendRecallArchive(blocker, { d: 4 }), false, '写不进去只返回 false');
  fs.rmSync(dir, { recursive: true, force: true });
  ok('recall-archive：一行一 JSON、自动建目录、超 5MB 轮转、写失败返回 false');
}

// 2) late-note
{
  const now = Date.parse('2025-05-05T12:00:00Z');
  assert.equal(LATE_MS, 300000);
  assert.equal(lateNote(undefined, now), undefined);
  assert.equal(lateNote(null, now), undefined);
  assert.equal(lateNote('', now), undefined);
  assert.equal(lateNote('不是时间', now), undefined, '解析不出来就不标');
  assert.equal(lateNote(now + 60000, now), undefined, '未来时间不标');
  assert.equal(lateNote(now - 60000, now), undefined, '没超 5 分钟不标');
  assert.equal(lateNote(now - 5 * 60000, now), '这条是 5 分钟前发的，不是刚刚说的。');
  assert.equal(lateNote(String(new Date(now - 7 * 60000).toISOString()), now), '这条是 7 分钟前发的，不是刚刚说的。');
  assert.equal(lateNote(now - 59 * 60000, now), '这条是 59 分钟前发的，不是刚刚说的。');
  assert.equal(lateNote(now - 60 * 60000, now), '这条是 1 小时前发的，不是刚刚说的。');
  assert.equal(lateNote(now - 150 * 60000, now), '这条是 3 小时前发的，不是刚刚说的。', '2.5 小时四舍五入到 3');
  assert.equal(lateNote(now - 20000, now), undefined, '20 秒前算刚刚');
  ok('late-note：空值/坏时间/未来/未超阈值都不标，分钟与小时两种口径');
}

// 3) apply-pinned-chain
{
  const chain = [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, { provider: 'c', model: '3' }];
  let manual = null;
  const cfg = { dsh: {} };
  const f = createApplyPinnedChain({ manualPinOf: () => manual, cfg });
  assert.equal(f(chain, 'k'), chain, '无人工指定无 pinnedModel 时原链返回');
  cfg.dsh.pinnedModel = { provider: 'a', model: '1' };
  assert.equal(f(chain, 'k'), chain, 'pinned 就在链首，不用动');
  cfg.dsh.pinnedModel = { provider: 'c', model: '3' };
  const moved = f(chain, 'k');
  assert.deepEqual(moved, [chain[2], chain[0], chain[1]], 'pinned 提到链首');
  assert.deepEqual(chain, [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, { provider: 'c', model: '3' }], '原链不被就地改');
  cfg.dsh.pinnedModel = { provider: 'x', model: '9' };
  assert.equal(f(chain, 'k'), chain, 'pinned 不在链里也不动链');
  cfg.dsh.pinnedModel = { provider: 'c' };
  assert.equal(f(chain, 'k'), chain, '只给 provider 不算 pinned');
  manual = { provider: 'b', model: '2' };
  assert.deepEqual(f(chain, 'k'), [chain[1], chain[0], chain[2]], '人工指定优先于 pinnedModel');
  manual = { provider: 'a', model: '1' };
  assert.equal(f(chain, 'k'), chain, '人工指定已在链首则原链返回');
  manual = { provider: 'z', model: '0' };
  const grown = f(chain, 'k');
  assert.deepEqual(grown[0], { provider: 'z', model: '0' }, '人工指定链外档也要顶到最前');
  assert.equal(grown.length, 4, '链外档是插进来的，不是替换');
  ok('apply-pinned-chain：人工优先、pinned 提链首、不改原链、链外档插入');
}

// 4) quota-ratio-of
{
  let loaded = 0;
  const st = { tiers: {} };
  const mk = (o = {}) => createQuotaRatioOf({
    loadQuotaMonitorState: () => { loaded += 1; if (o.loadThrows) throw new Error('文件坏了'); },
    quotaMonitorState: o.state ?? st,
  });
  assert.equal(mk()('p'), null, '没数据返回 null');
  assert.equal(loaded, 1, '空表会尝试加载一次');
  st.tiers = { 'p/1': { ratio: 0.3 }, 'p/2': { ratio: 0.7 }, 'q/1': { ratio: 0.99 } };
  assert.equal(mk()('p'), 0.7, '取同 provider 最差档');
  assert.equal(mk()('q'), 0.99, '别的 provider 不混进来');
  st.tiers = { 'p/1': { ratio: 0.2, reqRatio: 0.85 } };
  assert.equal(mk()('p'), 0.85, 'reqRatio 也参与取最差');
  st.tiers = { 'p/1': { ratio: '不是数', reqRatio: null } };
  // 坑：`Number(null) === 0` 是有限数，所以 reqRatio 为 null 时会当 0 参与取最差（现状契约）
  assert.equal(mk()('p'), 0, 'null 的 reqRatio 被当 0');
  st.tiers = { 'p/1': { balance: 3, balanceTotal: 100 } };
  assert.equal(Math.abs(mk()('p') - 0.97) < 1e-9, true, '只有余额时按已花比例');
  st.tiers = { 'p/1': { balance: 30, balanceTotal: 100, ratio: 0.1 } };
  assert.equal(Math.abs(mk()('p') - 0.7) < 1e-9, true, '余额比例与 ratio 取最差');
  st.tiers = { 'p/1': { balance: 100, balanceTotal: 0 } };
  assert.equal(mk()('p'), null, 'total 为 0 不算');
  st.tiers = { 'p/1': { balance: 200, balanceTotal: 100 } };
  assert.equal(mk()('p'), 0, '已花比例夹到 0 以上');
  assert.equal(mk({ state: {}, loadThrows: true })('p'), null, '加载炸了也返回 null');
  ok('quota-ratio-of：同 provider 取最差、reqRatio 与余额比例、异常吞掉');
}

// 5) clear-social-v2-timers
{
  const realClear = globalThis.clearTimeout;
  const cleared = [];
  globalThis.clearTimeout = (h) => cleared.push(h);
  try {
    const conversations = new Map();
    const f = createClearSocialV2Timers({ socialV2: { conversations } });
    f('nope');
    assert.equal(cleared.length, 0, '没这个会话就什么都不做');
    const reasons = ['a', 'b'];
    conversations.set('group:1', {
      pendingWakeTimer: 'p1', pendingWakeReason: 'r1', sleepTimer: 'p2',
      replyCheckTimer: 'p3', proactiveTimer: 'p4', rateLimitRetryTimer: 'p5',
      pendingWakeReasons: reasons,
    });
    f('group:1');
    const st = conversations.get('group:1');
    assert.deepEqual(cleared, ['p1', 'p2', 'p3', 'p4', 'p5'], '六个定时器挨个清');
    assert.equal(st.pendingWakeTimer, null);
    assert.equal(st.pendingWakeReason, null);
    assert.equal(st.sleepTimer, null);
    assert.equal(st.replyCheckTimer, null);
    assert.equal(st.proactiveTimer, null);
    assert.equal(st.rateLimitRetryTimer, null);
    assert.equal(reasons.length, 0, 'pendingWakeReasons 是就地清空');
    assert.equal(st.pendingWakeReasons, reasons, '不是换新数组');
    conversations.set('group:2', { pendingWakeReasons: 'not-array' });
    f('group:2');
    assert.equal(conversations.get('group:2').pendingWakeReasons, 'not-array', '非数组不碰');
  } finally {
    globalThis.clearTimeout = realClear;
  }
  ok('clear-social-v2-timers：六个定时器全清、数组就地清空、没会话直接返回');
}

// 6) scope-cfg
{
  const cfg = {
    socialV2: {
      scope: {
        maxLines: 9,
        group: { enabled: false, maxLines: 999 },
        private: { enabled: true, maxLines: '7.6' },
        default: { enabled: false, maxLines: 'abc' },
      },
    },
  };
  const f = createScopeCfg({ cfg });
  const g = f('group:1');
  assert.equal(g.on('enabled'), false, '群聊段关掉');
  assert.equal(g.on('enabled', true), false, '显式 false 不受 fallback 影响');
  assert.equal(g.on('missing'), true, '缺省 true');
  assert.equal(g.on('missing', false), false, '可以给别的 fallback');
  assert.equal(g.num('maxLines', 5, 1, 20), 20, '超上限夹到 20');
  const p = f('private:9');
  assert.equal(p.on('enabled'), true);
  assert.equal(p.num('maxLines', 5, 1, 20), 8, '字符串数字四舍五入');
  const d = f('someone');
  assert.equal(d.on('enabled'), false, '非群非私聊走 default');
  assert.equal(d.num('maxLines', 6, 1, 20), 6, '数字解析不出来用 fallback');
  const o = f('session-xyz');
  assert.equal(o.on('enabled'), false, '无前缀未知键也走 default');
  const noBucket = createScopeCfg({ cfg: { socialV2: { scope: { topLevel: 3, enabled: false } } } });
  assert.equal(noBucket('group:x').on('enabled'), false, '最后兜到 scope 顶层');
  assert.equal(noBucket('group:x').num('topLevel', 1, 0, 10), 3);
  const empty = createScopeCfg({ cfg: {} });
  assert.equal(empty('group:x').on('x'), true);
  assert.equal(empty(undefined).num('x', 4, 0, 9), 4, 'key 空也当 default 处理');
  ok('scope-cfg：群/私聊/默认三层回退、on 缺省 true、num 夹范围与取整');
}

// 7) resolve-file-path-for-v2
{
  const fc = { dir: '/srv/\files' };
  const mk = (o = {}) => createResolveFilePathForV2({
    path: nodePath,
    normalizeLocalFilePath: (raw) => raw.replace(/^file:\/\//i, '').replace(/^~/, '/srv/\files'),
    voicePathInsideLibrary: (c, abs) => (abs.startsWith(c.dir) ? abs : null),
    fileLibraryLookup: (c, name) => (o.hit ? `${c.dir}\\${name}` : null),
    fs: {
      readdirSync: () => { if (o.readThrows) throw new Error('目录读不了'); return o.list ?? ['a.mp3', 'b.txt']; },
      statSync: (p) => ({ isFile: () => !/dir$/.test(p) }),
    },
    fileCfg: () => fc,
  });
  assert.throws(() => mk()(''), /缺少文件：给文件库里的文件名/);
  assert.throws(() => mk()(null), /缺少文件/);
  assert.throws(() => mk()('base64://abc'), /不接受 base64:\/\/、data: 或 http\(s\):\/\//);
  assert.throws(() => mk()('data:text/plain;base64,aa'), /不接受/);
  assert.throws(() => mk()('https://x/y.mp3'), /不接受/);
  assert.deepEqual(mk()('/srv/\files\\a.mp3'), { path: '/srv/\files\\a.mp3', via: 'file-dir-confined', resolvedFrom: '/srv/\files\\a.mp3' }, '库内绝对路径放行');
  assert.deepEqual(mk()('file:///srv/\files\\a.mp3').via, 'file-dir-confined', 'file:// 也按绝对路径处理');
  assert.deepEqual(mk()('~\\a.mp3').resolvedFrom, '~\\a.mp3', '~ 开头算绝对路径');
  assert.throws(() => mk()('/srv/\other\\a.mp3'), /文件只能从文件库取（文件库目录：files）/, '库外绝对路径拒绝');
  assert.deepEqual(mk({ hit: true })('b.txt'), { path: '/srv/\files\\b.txt', via: 'file-dir-safe', resolvedFrom: 'b.txt' });
  assert.throws(() => mk()('..\\..\\windows\\win.ini'), /路径里出现了「\.\.」/);
  assert.throws(() => mk()('缺的文件.mp3'), /文件库里找不到「缺的文件\.mp3」。文件库里现有：a\.mp3、b\.txt/);
  assert.throws(() => mk({ list: [] })('缺.mp3'), /目前是空的，先把文件放进去/);
  assert.throws(() => mk({ readThrows: true })('缺.mp3'), /文件库里找不到/);
  ok('resolve-file-path-for-v2：拒 base64/data/http、库外绝对路径拒绝、.. 拒绝、缺文件给清单');
}

// 8) take-meme-job-notices
{
  const jobs = new Map();
  let saved = 0;
  const f = createTakeMemeJobNotices({
    saveMemeJobs: () => { saved += 1; },
    memeJobs: jobs,
    MEME_NOTICE_REPEAT_MS: 1000,
    MEME_NOTICE_EXPIRE_MS: 60000,
  });
  assert.equal(f('group:1'), '', '没有待通知返回空串');
  assert.equal(saved, 0, '没变化不落盘');
  const now = Date.now();
  jobs.set('j1', { key: 'group:1', noticePending: true, prompt: '一只很长的猫猫描述会被截断到三十个字以内吧真的', status: 'failed', error: '画崩了' });
  jobs.set('j2', { key: 'group:1', noticePending: true, prompt: '第二张', sendError: '发不出去' });
  jobs.set('j3', { key: 'group:1', noticePending: true, prompt: '第三张', sent: true });
  jobs.set('j4', { key: 'group:1', noticePending: true, prompt: '第四张', memeId: 'm4' });
  jobs.set('j5', { key: 'group:2', noticePending: true, prompt: '别人家的' });
  const out = f('group:1');
  assert.match(out, /^【造表情回执】/);
  assert.match(out, /那张表情没造出来：画崩了/);
  assert.match(out, /自动发送失败：发不出去/);
  assert.match(out, /已经自动发到本会话了/);
  assert.match(out, /id=m4/);
  assert.doesNotMatch(out, /别人家的/, '别的会话不串');
  assert.equal(jobs.get('j5').noticeShownAt, undefined, '没动别的会话');
  assert.equal(saved, 1, '有变化落一次盘');
  // 间隔太短不重复提示
  assert.equal(f('group:1'), '', '重复窗口内不重复刷');
  // 超过过期窗口直接作废
  jobs.set('j6', { key: 'group:1', noticePending: true, prompt: '老的', noticeShownAt: now - 120000 });
  const out2 = f('group:1');
  assert.equal(out2, '', '过期的不再提示');
  assert.equal(jobs.get('j6').noticePending, false, '过期的标成已处理');
  // 过了重复窗口但没过期 → 再提示一次
  jobs.set('j7', { key: 'group:1', noticePending: true, prompt: '重提', noticeShownAt: now - 5000 });
  assert.match(f('group:1'), /重提/);
  assert.equal(out.includes(String(jobs.get('j1').prompt).slice(0, 30)), true, '回执里是截到 30 字的描述');
  ok('take-meme-job-notices：四类回执、按会话过滤、重复窗口、过期作废');
}

// 9) prune-media-cache
{
  const now = Date.now();
  let pruneAt = now;
  const unlinked = [];
  const mk = (o = {}) => createPruneMediaCache({
    fs: {
      readdirSync: () => { if (o.readThrows) throw new Error('目录没了'); return o.names ?? ['old.jpg', 'mid.jpg', 'new.jpg', 'bad.jpg']; },
      statSync: (p) => {
        if (p.endsWith('bad.jpg')) throw new Error('文件刚被删');
        if (p.endsWith('old.jpg')) return { mtimeMs: now - 10 * 86400000 };
        if (p.endsWith('mid.jpg')) return { mtimeMs: now - 1000 };
        return { mtimeMs: now };
      },
      unlinkSync: (p) => unlinked.push(p),
    },
    path: nodePath,
    setMediaCachePruneAt: (v) => { pruneAt = v; },
    getMediaCachePruneAt: () => o.pruneAt ?? pruneAt,
    MEDIA_CACHE_DIR: '/srv/\media',
    MEDIA_CACHE_MAX_AGE_MS: 7 * 86400000,
    MEDIA_CACHE_MAX_FILES: 3,
    MEDIA_CACHE_KEEP_FILES: 2,
  });
  mk({ pruneAt: now })();
  assert.equal(unlinked.length, 0, '10 分钟内不重复清');
  mk({ pruneAt: 0 })();
  assert.deepEqual(unlinked, [nodePath.join('/srv/\media', 'old.jpg')], '过期文件删掉');
  assert.equal(pruneAt > 0, true, '清一次就记时间');
  unlinked.length = 0;
  pruneAt = 0;
  mk({ pruneAt: 0, names: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'] })();
  assert.equal(unlinked.length, 2, '超过上限按最旧删到 KEEP 数');
  unlinked.length = 0;
  pruneAt = 0;
  mk({ pruneAt: 0, readThrows: true })();
  assert.equal(unlinked.length, 0, '目录读不了整段吞掉');
  ok('prune-media-cache：10 分钟节流、过期删、超量按最旧删、异常全吞');
}

// 10) handle-tool-auth-verdict
{
  let rows = [];
  const issued = [];
  const sent = [];
  let savedRows = null;
  const f = createHandleToolAuthVerdict({
    readToolPending: () => rows,
    issueToolToken: (tool, ttl, key) => issued.push({ tool, ttl, key }),
    sendToQQ: async (key, text) => { sent.push({ key, text }); },
    saveToolPending: (r) => { savedRows = r; },
  });
  const now = Date.now();
  assert.equal(f('同意', 'private:1', false), false, '非主人不处理');
  assert.equal(f('同意', 'private:1', true), false, '没有待批直接 false');
  rows = [
    { id: '1', tool: 'qq_send_file', status: 'pending', expiresAt: now + 60000 },
    { id: '2', tool: 'qq_send_meme', status: 'pending', expiresAt: now - 1 },
    { id: '3', tool: 'qq_send_image', status: 'approved', expiresAt: now + 60000 },
  ];
  assert.equal(f('今天天气不错', 'private:1', true), false, '不是表态就不管');
  assert.equal(f('同意', 'private:1', true), true);
  assert.deepEqual(issued[0], { tool: 'qq_send_file', ttl: 600000, key: 'private:1' }, '只批没过期的那条');
  assert.equal(rows[0].status, 'approved');
  assert.equal(rows[0].decidedAt > 0, true);
  assert.equal(rows[1].status, 'pending', '过期的没被动');
  assert.match(sent[0].text, /已授权 qq_send_file 一次，10 分钟内有效/);
  assert.equal(savedRows, rows, '结论要落盘');
  rows = [
    { id: '1', tool: 'qq_send_file', status: 'pending', expiresAt: now + 60000 },
    { id: '2', tool: 'qq_send_meme', status: 'pending', expiresAt: now + 60000 },
  ];
  assert.equal(f('ok qq_send_meme', 'private:1', true), true, '英文同意也能识别');
  assert.equal(rows[1].status, 'approved');
  assert.equal(rows[0].status, 'pending');
  rows = [{ id: '9', tool: 'qq_probe', status: 'pending', expiresAt: now + 60000 }];
  assert.equal(f('拒绝', 'private:1', true), true);
  assert.equal(rows[0].status, 'denied');
  assert.match(sent[sent.length - 1].text, /这次不授权 qq_probe/);
  rows = [
    { id: '9', tool: 'qq_probe', status: 'pending', expiresAt: now + 60000 },
    { id: '10', tool: 'qq_send_file', status: 'pending', expiresAt: now + 60000 },
  ];
  assert.equal(f('同意 xyz', 'private:1', true), true, '给了不认识的名字就落到最后一条');
  assert.equal(rows[1].status, 'approved', '落到 pending 的最后一条');
  assert.equal(rows[0].status, 'pending', '前面那条没被动');
  assert.equal(issued.length, 3, '拒绝不签发 token：三次同意签发、一次拒绝零签发');
  ok('handle-tool-auth-verdict：主人限定、过期过滤、按工具名选中、拒绝不签发');
}

console.log(`\n${n} 条全绿`);