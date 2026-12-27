// Agnes 生图判据（2026-12-10）：锁住「draw 真跑走本机账号池 POST，不碰第三方免费额度」。
// 内存 fs + 假 fetch：不读真实密钥文件、不联网、不烧额度。
import assert from 'node:assert/strict';
import {
  resolveAgnesConfig, loadAgnesAccounts, applyNoBorder, generateAgnesImage, DEFAULTS
} from '../src/autonomous/autonomous-agnes-image-lib.js';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}
async function checkAsync(name, fn) {
  try { await fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

// 夹具路径必须与被测代码 path.join(homeDir, file) 的结果一致（Windows 下是 \home\.dsh\...）。
import nodePath from 'node:path';
const ACCOUNT_FILE = DEFAULTS.accountFile;
const HOME_DIR = nodePath.join(nodePath.sep, 'home', '.dsh');
function makeFs(accounts) {
  const files = { [nodePath.join(HOME_DIR, ACCOUNT_FILE)]: JSON.stringify({ accounts }) };
  return {
    readFileSync(p) {
      if (files[String(p)] === undefined) { const e = new Error('ENOENT'); throw e; }
      return files[String(p)];
    }
  };
}
const GOOD_ACCOUNTS = [
  { endpoint: 'https://api.agnes-ai.cn/v1', key: 'sk-TEST-DO-NOT-LOG', disabled: false },
  { endpoint: 'https://other.example/v1', key: 'sk-OTHER', disabled: true }
];

check('resolveAgnesConfig 默认模型来自 socialV2.media.imageModel', () => {
  const c = resolveAgnesConfig({ socialV2: { media: { imageModel: 'agnes-image-2.1-flash' } } });
  assert.equal(c.model, 'agnes-image-2.1-flash');
  assert.equal(c.size, '1K');
});
check('resolveAgnesConfig 显式 draw.agnes 覆盖媒体默认', () => {
  const c = resolveAgnesConfig({
    socialV2: { media: { imageModel: 'agnes-image-2.1-flash' } },
    autonomous: { creative: { draw: { agnes: { model: 'agnes-image-2.5-flash', size: '2K' } } } }
  });
  assert.equal(c.model, 'agnes-image-2.5-flash');
  assert.equal(c.size, '2K');
});
check('loadAgnesAccounts 过滤 disabled，不返回密钥以外的字段', () => {
  const a = loadAgnesAccounts({ homeDir: HOME_DIR, fsImpl: makeFs(GOOD_ACCOUNTS) });
  assert.equal(a.length, 1);
  assert.equal(a[0].endpoint, 'https://api.agnes-ai.cn/v1');
});
check('loadAgnesAccounts 账号池为空时抛可诊断错误', () => {
  assert.throws(() => loadAgnesAccounts({ homeDir: HOME_DIR, fsImpl: makeFs([]) }), /账号池为空/);
});
check('applyNoBorder 无框词时补去框后缀，有框词时尊重原文', () => {
  assert.match(applyNoBorder('一只鲸'), /no border/);
  assert.equal(applyNoBorder('带边框的海报'), '带边框的海报');
});

await checkAsync('generateAgnesImage 走 POST /images/generations，密钥只在 header', async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    if (opts && opts.method === 'POST') {
      return { ok: true, status: 200, json: async () => ({ data: [{ url: 'https://cdn.test/img.png' }] }) };
    }
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('IMGBYTES') };
  };
  const r = await generateAgnesImage({
    prompt: '窗台看雨的猫', homeDir: HOME_DIR, fsImpl: makeFs(GOOD_ACCOUNTS), fetchImpl: fakeFetch, at: 1000
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.agnes-ai.cn/v1/images/generations');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-TEST-DO-NOT-LOG');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.model, 'agnes-image-2.5-flash');
  assert.equal(body.size, '1K');
  assert.equal(body.extra_body.response_format, 'url');
  assert.match(body.prompt, /no border/);
  assert.equal(calls[1].url, 'https://cdn.test/img.png');
  assert.equal(r.buffer.toString(), 'IMGBYTES');
  assert.equal(r.meta.bytes, 8);
  assert.equal(r.meta.dryRun, false);
  assert.ok(!JSON.stringify(r.meta).includes('sk-TEST'), 'meta 不得含密钥');
});

await checkAsync('generateAgnesImage 支持 b64_json 回退', async () => {
  const fakeFetch = async (url, opts) => {
    if (opts && opts.method === 'POST') {
      return { ok: true, json: async () => ({ data: [{ b64_json: Buffer.from('B64IMG').toString('base64') }] }) };
    }
    throw new Error('不该有第二次下载');
  };
  const r = await generateAgnesImage({ prompt: '鲸', homeDir: HOME_DIR, fsImpl: makeFs(GOOD_ACCOUNTS), fetchImpl: fakeFetch });
  assert.equal(r.buffer.toString(), 'B64IMG');
});

await checkAsync('generateAgnesImage 默认不联网（无 fetchImpl 直接拒绝）', async () => {
  await assert.rejects(
    () => generateAgnesImage({ prompt: '鲸', homeDir: HOME_DIR, fsImpl: makeFs(GOOD_ACCOUNTS) }),
    /缺少 fetchImpl/
  );
});

await checkAsync('generateAgnesImage 空 prompt 拒绝', async () => {
  await assert.rejects(
    () => generateAgnesImage({ prompt: '  ', fetchImpl: async () => ({ ok: true }) }),
    /prompt 为空/
  );
});

console.log(`\n结果 ${pass}/${pass + fail} 通过` + (fail ? `（${fail} 失败）` : ''));
process.exit(fail ? 1 : 0);
