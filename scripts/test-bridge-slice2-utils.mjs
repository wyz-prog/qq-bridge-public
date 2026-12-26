// 第二刀（bridge-text-utils / bridge-io-utils）的直测。
// 除了常规断言，重点盯两件静态检查看不出来的事：
//   1. 搬出来的函数在**新的模块作用域**里还认不认识自己的依赖（require / fs / path）；
//   2. IO 函数真的碰磁盘，就用真临时文件跑，不用 mock 骗自己。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildImageNudge, recentMentionsFoodOrMoney, flattenPrompt, directDescribePair,
  hasMessageContent, canonStableForHash, isPromptOverflowError,
} from '../src/bridge-text-utils.js';

import {
  sanitizeSendFileName, lastJsonLineMatches, officeAceLocalGet, newestBackupMtime,
  appendJsonLine, qoderStateDirs, readCredential, listDshSessionDirs,
  workspaceRegisteredSessionIds, deleteSlangSessionFiles,
  sessionFileMtime, ofmGatewayKey, officeAceEndpoint, lingxiCookieCandidates,
} from '../src/bridge-io-utils.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slice2-'));

test('sanitizeSendFileName: 控制字符/路径分隔符替换成下划线', () => {
  assert.equal(sanitizeSendFileName('a<b>c:d.txt'), 'a_b_c_d.txt');
  assert.equal(sanitizeSendFileName('path/to\\x.txt'), 'path_to_x.txt');
});

test('sanitizeSendFileName: 空名退回 fallback，前导点去掉', () => {
  assert.equal(sanitizeSendFileName('', 'fallback'), 'fallback');
  assert.equal(sanitizeSendFileName('...hidden.txt'), 'hidden.txt');
});

test('canonStableForHash: 相对时间被抹平，绝对日期与正文保留', () => {
  assert.equal(canonStableForHash('3 分钟前 2026-11-13 正文'), '· 2026-11-13 正文');
  assert.equal(canonStableForHash('2 小时前'), '·');
  assert.equal(canonStableForHash('刚刚'), '·');
  assert.equal(canonStableForHash('5 天前'), '·');
});

test('isPromptOverflowError: 1261 / exceeds max length 都算溢出', () => {
  assert.equal(isPromptOverflowError('error 1261'), true);
  assert.equal(isPromptOverflowError('prompt exceeds max length'), true);
  assert.equal(isPromptOverflowError('Something exceeds max length here'), true);
  assert.equal(isPromptOverflowError('rate limit 429'), false);
  assert.equal(isPromptOverflowError('12610'), false);
});

test('flattenPrompt: 字符串与 content 数组两种形态都摊平', () => {
  const out = flattenPrompt({
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ text: 'a' }, { text: 'b' }] },
      { role: 'system', content: [] },
    ],
  });
  assert.equal(out, '用户：hi\n\n助手：ab\n\n系统：');
  assert.equal(flattenPrompt(null), '');
});

test('hasMessageContent: 只吐 reasoning 的空正文要判假', () => {
  assert.equal(hasMessageContent('{"choices":[{"message":{"content":"x"}}]}'), true);
  assert.equal(hasMessageContent('{"choices":[{"message":{"content":"   "}}]}'), false);
  assert.equal(hasMessageContent('{"choices":[{"message":{"content":[{"text":"ok"}]}}]}'), true);
  assert.equal(hasMessageContent('不是 json'), false);
  assert.equal(hasMessageContent(''), false);
});

test('directDescribePair: 图片+描述并存，表情/无描述退回单段', () => {
  const part = { type: 'image', name: 'a.png' };
  const pair = directDescribePair(part, '一只猫');
  assert.equal(pair.length, 2);
  assert.equal(pair[0].type, 'text');
  assert.match(pair[0].text, /一只猫/);
  assert.equal(pair[1], part);
  assert.deepEqual(directDescribePair(part, ''), [part]);
  assert.deepEqual(directDescribePair({ type: 'image', name: 'face-12' }, 'x').length, 1);
});

test('recentMentionsFoodOrMoney: 命中吃/钱，空列表不命中', () => {
  assert.equal(recentMentionsFoodOrMoney({ recentMessages: [{ text: '我饿了' }] }, ['饿', '饭']), true);
  assert.equal(recentMentionsFoodOrMoney({ recentMessages: [{ text: '今天代码写完了' }] }, ['饿', '饭']), false);
  assert.equal(recentMentionsFoodOrMoney({}, ['饿']), false);
});

test('recentMentionsFoodOrMoney: 只看最近 12 条', () => {
  const old = { text: '我饿了' };
  const recent = Array.from({ length: 12 }, () => ({ text: '写代码' }));
  assert.equal(recentMentionsFoodOrMoney({ recentMessages: [old, ...recent] }, ['饿']), false);
});

test('buildImageNudge: 没有带图消息返回空串，有图才拼提示', () => {
  assert.equal(buildImageNudge('k', { recentMessages: [] }), '');
  assert.equal(buildImageNudge('k', {}), '');
  const now = Date.now();
  const out = buildImageNudge('k', { recentMessages: [{ seq: 42, hasMedia: true, isSelf: false, time: now, sender: '老大' }] });
  assert.match(out, /seq 42/);
  assert.match(out, /最近有图/);
});

test('buildImageNudge: 自己发的图、超 30 分钟的图都不提醒', () => {
  const now = Date.now();
  assert.equal(buildImageNudge('k', { recentMessages: [{ seq: 1, hasMedia: true, isSelf: true, time: now }] }), '');
  assert.equal(buildImageNudge('k', { recentMessages: [{ seq: 2, hasMedia: true, isSelf: false, time: now - 31 * 60_000 }] }), '');
});

test('appendJsonLine + lastJsonLineMatches: 真写盘再回读', () => {
  const file = path.join(tmp, 'deep', 'a.jsonl');
  appendJsonLine(file, { sessionId: 's1' });
  appendJsonLine(file, { sessionId: 's2' });
  assert.equal(lastJsonLineMatches(file, 's2'), true);
  assert.equal(lastJsonLineMatches(file, 's1'), false);
  assert.equal(lastJsonLineMatches(path.join(tmp, 'nope.jsonl'), 's2'), false);
});

test('newestBackupMtime: 取最新 zip 时间，非 zip 与不存在目录不影响', () => {
  const dir = path.join(tmp, 'bk');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 's-1.zip'), 'x');
  fs.writeFileSync(path.join(dir, 's-2.zip'), 'x');
  fs.writeFileSync(path.join(dir, 'ignore.txt'), 'x');
  const t = newestBackupMtime(dir, 's-');
  assert.ok(t > 0);
  assert.equal(newestBackupMtime(path.join(tmp, 'missing'), 's-'), 0);
});

test('qoderStateDirs: 认 DSH_HOME，也认默认 home', () => {
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = path.join(tmp, 'dshhome');
  assert.equal(qoderStateDirs().home, path.join(tmp, 'dshhome'));
  delete process.env.DSH_HOME;
  assert.ok(path.isAbsolute(qoderStateDirs().home));
  if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
});

test('readCredential: 环境变量优先于凭据文件', () => {
  process.env.SLICE2_PROBE_KEY = 'from-env';
  assert.equal(readCredential('SLICE2_PROBE_KEY'), 'from-env');
  delete process.env.SLICE2_PROBE_KEY;
  assert.equal(typeof readCredential('SLICE2_PROBE_KEY'), 'string');
});

test('listDshSessionDirs / workspaceRegisteredSessionIds: 环境不全时不抛', () => {
  const dirs = listDshSessionDirs();
  assert.ok(Array.isArray(dirs));
  const ids = workspaceRegisteredSessionIds();
  assert.ok(ids === null || ids instanceof Set);
});

test('deleteSlangSessionFiles: 不存在的会话静默跳过', () => {
  assert.doesNotThrow(() => deleteSlangSessionFiles('session-does-not-exist-xyz'));
});

test('officeAceLocalGet: 依赖 require 真的存在（不是「require is not defined」）', async () => {
  // 这条是本刀最重要的回归：ESM 里没有 require，原来它一直抛 ReferenceError
  // 被上层 try/catch 吞掉，表现成「读不到积分」。这里只要错误不是 require 未定义，
  // 就说明搬运后它真的能发出请求（端口 1 必拒，属于预期的网络错误）。
  const err = await officeAceLocalGet(1, 'sid').then(() => null, (e) => e);
  assert.ok(err, '端口 1 应该连接失败而不是成功');
  assert.doesNotMatch(String(err.message), /require is not defined/);
  assert.doesNotMatch(String(err.message), /require is not a function/);
});

test.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

// ── 读 ~/.dsh 的那批函数 ───────────────────────────────────────────────
// 2026-12-19：这些函数原来硬编码 os.homedir()，本机有真 ~/.dsh 所以覆盖率好看，
// CI 干净检出全走 catch（覆盖率为 0），覆盖率棘轮在 CI 上必跌 12 个百分点。
// 现在它们都认 DSH_HOME，这里造一套完整样本，两个环境走同一条路径。
const dshHome = path.join(tmp, 'dsh');
const withHome = (fn) => {
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  try { return fn(); } finally {
    if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
  }
};
const w = (rel, body) => {
  const f = path.join(dshHome, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body, 'utf8');
  return f;
};

test('sessionFileMtime: 认 DSH_HOME 下的两种会话布局，找不到返回 0', () => {
  w('sessions/proj-a/s1.jsonl', '{}');
  w('sessions/proj-b/b/session.v4.jsonl.zstd', 'z');
  assert.ok(withHome(() => sessionFileMtime('s1')) > 0, '平铺 jsonl 要能找到');
  assert.ok(withHome(() => sessionFileMtime('b')) > 0, '新版的目录布局要能找到');
  assert.equal(withHome(() => sessionFileMtime('nope')), 0);
  assert.equal(withHome(() => sessionFileMtime('')), 0);
});

test('workspaceRegisteredSessionIds: 从 workspace.json 读出登记过的会话', () => {
  w('storages/workspace.json', JSON.stringify({
    tables: { workspaces: { w1: { sessionIds: ['s1', 's2', null] }, w2: { sessionIds: [] }, w3: {} } },
  }));
  const ids = withHome(() => workspaceRegisteredSessionIds());
  assert.ok(ids instanceof Set);
  assert.deepEqual([...ids].sort(), ['s1', 's2']);
});

test('workspaceRegisteredSessionIds: 坏 JSON 返回 null（宁可不过滤也不能停摆）', () => {
  w('storages/workspace.json', '{不是 json');
  assert.equal(withHome(() => workspaceRegisteredSessionIds()), null);
});

test('listDshSessionDirs: 只列出真实存在的会话目录', () => {
  w('sessions/proj-a/s1.jsonl', '{}');
  fs.mkdirSync(path.join(dshHome, 'storages', 'session_projcache', 'sessions'), { recursive: true });
  const dirs = withHome(() => listDshSessionDirs());
  assert.equal(dirs.length, 2, '两个候选目录都在，应都列出');
  fs.rmSync(path.join(dshHome, 'storages', 'session_projcache', 'sessions'), { recursive: true, force: true });
  assert.equal(withHome(() => listDshSessionDirs()).length, 1, '删掉一个就只剩一个');
});

test('readCredential: 没有环境变量时从 .credentials.yaml 读，并去引号', () => {
  w('.credentials.yaml', 'SLICE2_YAML_KEY: "from-yaml"\nOTHER: x\n');
  delete process.env.SLICE2_YAML_KEY;
  assert.equal(withHome(() => readCredential('SLICE2_YAML_KEY')), 'from-yaml');
  assert.equal(withHome(() => readCredential('SLICE2_NOT_THERE')), '');
});

test('ofmGatewayKey: 环境变量优先，否则读 DSH_HOME 下的 api-key', () => {
  w('openai-gateway/api-key', ' gw-from-file \n');
  const old = process.env.DSH_OPENAI_GATEWAY_API_KEY;
  delete process.env.DSH_OPENAI_GATEWAY_API_KEY;
  assert.equal(withHome(() => ofmGatewayKey()), 'gw-from-file');
  process.env.DSH_OPENAI_GATEWAY_API_KEY = 'gw-from-env';
  assert.equal(withHome(() => ofmGatewayKey()), 'gw-from-env');
  if (old === undefined) delete process.env.DSH_OPENAI_GATEWAY_API_KEY;
  else process.env.DSH_OPENAI_GATEWAY_API_KEY = old;
});

test('officeAceEndpoint: 只认 platform=officeace 且有 base/appKey/appSecret 的账号', () => {
  w('.huawei-connect/accounts.json', JSON.stringify({
    accounts: {
      a: { platform: 'other' },
      b: { platform: 'officeace', officeAce: { gateway: { base: 'http://gw.invalid/', appKey: 'k', appSecret: 's' } } },
    },
  }));
  const ep = withHome(() => officeAceEndpoint());
  assert.equal(ep.url, 'http://gw.invalid/chat/completions', '尾部斜杠要去掉，不能拼成 //chat');
  assert.equal(ep.basicAuth, Buffer.from('k:s').toString('base64'));
  fs.rmSync(path.join(dshHome, '.huawei-connect'), { recursive: true, force: true });
  assert.equal(withHome(() => officeAceEndpoint()), null);
});

test('lingxiCookieCandidates: selected.json 选中的排第一，其余按 savedAtMs 新到旧', () => {
  w('lingxi-vault/accounts/a.json', JSON.stringify({ accountId: 'a', cookie: 'ca', savedAtMs: 1 }));
  w('lingxi-vault/accounts/b.json', JSON.stringify({ accountId: 'b', cookie: 'cb', savedAtMs: 9 }));
  w('lingxi-vault/accounts/c.json', JSON.stringify({ accountId: 'c', cookie: '' }));
  w('lingxi-vault/accounts/broken.json', '不是 json');
  w('lingxi-vault/selected.json', JSON.stringify({ accountId: 'a' }));
  const list = withHome(() => lingxiCookieCandidates());
  assert.deepEqual(list.map((x) => x.id), ['a', 'b'], 'a 被选中排第一，c 空 cookie 与坏文件都不进列表');
});

test('deleteSlangSessionFiles: 真的删掉投影文件与原始会话目录', () => {
  const proj = w('slang-proj.jsonl', '{"sessionId":"session-x"}');
  const raw = path.join(dshHome, 'sessions', '--D-qq-bridge-state-slang-agent--', 'x');
  fs.mkdirSync(raw, { recursive: true });
  fs.writeFileSync(path.join(raw, 's.jsonl'), 'x');
  withHome(() => deleteSlangSessionFiles('session-x', proj));
  assert.equal(fs.existsSync(proj), false, '投影文件要删掉');
  assert.equal(fs.existsSync(raw), false, '原始会话目录也要删掉');
});