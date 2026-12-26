// 判据：把 dsh-world lifeStore.js 的 durableWrite 机制补进 atomic-write-sync.js
// TDD：先红（机制不存在），改完绿，反向验证退回必红。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const ROOT = 'D:/qq-bridge';
const SRC = path.join(ROOT, 'src/atomic-write-sync.js');
const svcUrl = pathToFileURL(SRC).href;
const src = fs.readFileSync(SRC, 'utf8');
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

await check('D1 renameWithRetry 默认 10 次', () => {
  assert(/renameWithRetry\([^)]*attempts\s*=\s*10/.test(src), '默认重试次数不是 10');
});

await check('D2 指数退避 min(100, 10 * 2 **)', () => {
  assert(/10\s*\*\s*2\s*\*\*/.test(src), '缺少指数退避公式');
  assert(/Math\.min\(100/.test(src), '缺少 100ms 封顶');
});

await check('D3 fsyncSync 进入写入路径', () => {
  assert(/fsyncSync\s*\(/.test(src), '未调用 fsyncSync');
});

await check('D4 导出 writePrivateFileSync', async () => {
  const mod = await import(svcUrl);
  assert(typeof mod.writePrivateFileSync === 'function', '未导出 writePrivateFileSync');
});

await check('D5 Windows ACL 设置当前用户 FullControl', () => {
  assert(/powershell\.exe/.test(src), '未用 powershell 设置 ACL');
  assert(/FullControl/.test(src), 'ACL 未写 FullControl');
});

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'durable-'));

await check('D6 真实写入：内容正确、无残留 tmp', async () => {
  const { atomicWriteTextSync } = await import(svcUrl);
  const f = path.join(tmpRoot, 'durable.md');
  atomicWriteTextSync(f, 'hello fsync');
  assert(fs.readFileSync(f, 'utf8') === 'hello fsync', '内容错误');
  assert(!fs.readdirSync(tmpRoot).some((n) => n.endsWith('.tmp')), '残留 tmp');
});

await check('D7 注入简化 fs 降级仍工作（autonomous 兼容）', async () => {
  const { atomicWriteTextSync } = await import(svcUrl);
  const mem = new Map();
  const fake = {
    mkdirSync() {},
    writeFileSync(p, t) { mem.set(p, t); },
    renameSync(a, b) { mem.set(b, mem.get(a)); mem.delete(a); },
    unlinkSync(p) { mem.delete(p); },
  };
  atomicWriteTextSync('X/fake.md', '注入写', fake);
  assert(mem.get('X/fake.md') === '注入写', '假 fs 降级失败');
});

let pass = 0;
for (const [name, ok, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '  :: ' + err : ''}`);
  if (ok) pass += 1;
}
console.log(`\n${pass}/${results.length} PASS`);
fs.rmSync(tmpRoot, { recursive: true, force: true });
if (pass !== results.length) process.exitCode = 1;
