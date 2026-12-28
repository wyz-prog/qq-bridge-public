// 判据：原始 config.json 单一读取点 + 6 个散读模块接入
// TDD 纪律：先跑红（服务/接入不存在），改完跑绿，反向验证退回必须红。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const ROOT = 'D:/qq-bridge';
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rawcfg-'));
const svcUrl = pathToFileURL(path.join(ROOT, 'src/raw-config.js')).href;

await check('B1 读原始 JSON：返回完整对象', async () => {
  const f = path.join(tmpRoot, 'config.json');
  fs.writeFileSync(f, JSON.stringify({ ownerQQ: '123', dsh: { model: 'm1' } }), 'utf8');
  const { readRawConfig } = await import(svcUrl);
  const v = readRawConfig(f);
  assert(v && v.ownerQQ === '123' && v.dsh.model === 'm1', '内容错误');
});

await check('B2 BOM 处理：\\uFEFF 开头可读', async () => {
  const f = path.join(tmpRoot, 'bom.json');
  fs.writeFileSync(f, '\uFEFF' + JSON.stringify({ a: 1 }), 'utf8');
  const { readRawConfig } = await import(svcUrl);
  assert(readRawConfig(f)?.a === 1, 'BOM 未处理');
});

await check('B3 失败降级：文件不存在返回 null（不抛）', async () => {
  const { readRawConfig } = await import(svcUrl);
  assert(readRawConfig(path.join(tmpRoot, 'nope.json')) === null, '未降级为 null');
});

await check('B4 mtime 缓存：同 mtime 复用、内容变+mtime 变才重读', async () => {
  const f = path.join(tmpRoot, 'cached.json');
  fs.writeFileSync(f, JSON.stringify({ v: 1 }), 'utf8');
  const { readRawConfig } = await import(svcUrl);
  assert(readRawConfig(f, { cache: true }).v === 1, '首次读错');
  fs.writeFileSync(f, JSON.stringify({ v: 2 }), 'utf8');
  // NTFS mtime 精度有限：同秒连续写可能 mtimeMs 不变。显式前移 mtime 保证缓存键真的变化，
  // 否则测的是文件系统精度而非缓存逻辑（历史遗留 flaky，2026-12-10 修）。
  const st = fs.statSync(f);
  fs.utimesSync(f, new Date(st.mtimeMs + 5000), new Date(st.mtimeMs + 5000));
  assert(readRawConfig(f, { cache: true }).v === 2, 'mtime 变后未重读');
});

// 6 个散读点接入静态检查
const targets = [
  ['S1 mcp-host-server', 'src/mcp/mcp-host-server.js'],
  ['S2 mcp-snowluma-safe', 'src/mcp/mcp-snowluma-safe.js'],
  ['S3 mcp-memory', 'src/mcp/mcp-memory.js'],
  ['S4 self-test', 'src/self/self-test.js'],
  ['S5 voice-asr', 'src/voice-asr.js'],
  ['S6 web-search', 'src/web-search.js'],
];
for (const [name, rel] of targets) {
  await check(name + ' 接入 raw-config', () => {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // 【2026-12-19】mcp-snowluma-safe.js 的 cfg 已统一从 mcp-snowluma-core.mjs 取，
    // 该模块负责 import readRawConfig → 属「经入口间接接入」。判据改成：
    // 要么本文件直接 import，要么本文件确实用了从 core 导入的 cfg 且 core 接了 raw-config。
    const direct = /from ['"]\.\.?\/raw-config\.js['"]/.test(src) && /readRawConfig/.test(src);
    let indirect = false;
    if (!direct) {
      const viaCore = /from ['"]\.\/mcp-snowluma-core\.mjs['"]/.test(src) && /\bcfg\b/.test(src);
      const core = fs.readFileSync(path.join(ROOT, 'src/mcp/mcp-snowluma-core.mjs'), 'utf8');
      indirect = viaCore && /from ['"]\.\.?\/raw-config\.js['"]/.test(core) && /readRawConfig/.test(core);
    }
    assert(direct || indirect, `${rel} 未接入 raw-config（直接或经 mcp-snowluma-core 间接都没有）`);
    assert(!/readFileSync\([^)]*config\.json/.test(src), `${rel} 仍有裸读 config.json`);
  });
}

let pass = 0;
for (const [name, ok, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '  :: ' + err : ''}`);
  if (ok) pass += 1;
}
console.log(`\n${pass}/${results.length} PASS`);
process.exit(pass === results.length ? 0 : 1);
