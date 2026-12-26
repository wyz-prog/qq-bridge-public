// 判据：同步原子写共享服务 + 四个模块接入
// TDD 纪律：先跑红（模块/接入不存在），改完跑绿，反向验证退回必须红。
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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sync-'));
const svcUrl = pathToFileURL(path.join(ROOT, 'src/atomic-write-sync.js')).href;

await check('B1 JSON 原子写：内容正确、无残留 tmp', async () => {
  const f = path.join(tmpRoot, 'state.json');
  const { atomicWriteJsonSync } = await import(svcUrl);
  atomicWriteJsonSync(f, { a: 1, b: [2, 3] });
  assert(fs.existsSync(f), '目标文件不存在');
  assert(JSON.parse(fs.readFileSync(f, 'utf8')).a === 1, '内容错误');
  assert(!fs.readdirSync(tmpRoot).some((n) => n.endsWith('.tmp')), '残留 tmp 文件');
});

await check('B2 随机 tmp 名：8 写者顺序写不丢', async () => {
  const f = path.join(tmpRoot, 'concurrent.json');
  const { atomicWriteJsonSync } = await import(svcUrl);
  for (let i = 0; i < 8; i += 1) atomicWriteJsonSync(f, { n: i });
  assert(JSON.parse(fs.readFileSync(f, 'utf8')).n === 7, '末次写丢失');
  assert(!fs.readdirSync(tmpRoot).some((n) => n.endsWith('.tmp')), '残留 tmp');
});

await check('B3 文本原子写：内容不做 JSON 序列化', async () => {
  const f = path.join(tmpRoot, 'note.md');
  const { atomicWriteTextSync } = await import(svcUrl);
  atomicWriteTextSync(f, '# 标题\n正文');
  assert(fs.readFileSync(f, 'utf8') === '# 标题\n正文', '文本被改写');
});

await check('B4 mode 0o600 参数在源码里（Windows 运行时不认 mode，故查静态）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/atomic-write-sync.js'), 'utf8');
  assert(/mode:\s*0o600/.test(src), '未传 mode 0o600');
});

const targets = [
  ['S1 peer-emotion 接入共享服务', 'src/peer-emotion-state-lib.js', 'atomicWriteJsonSync'],
  ['S2 shared-runtime 接入共享服务', 'src/shared-runtime-state-lib.js', 'atomicWriteJsonSync'],
  ['S3 scene-diary 接入共享服务', 'src/scene-diary.js', 'atomicWriteTextSync'],
  ['S4 diary-attribution 接入共享服务', 'src/diary-attribution-check.js', 'atomicWriteTextSync'],
];
for (const [name, rel, fn] of targets) {
  await check(name, () => {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert(src.includes(fn), `${rel} 未出现 ${fn}`);
    assert(/from ['"]\.\/atomic-write-sync\.js['"]/.test(src), `${rel} 未 import 共享服务`);
    assert(!/`\$\{[^}]+\}\.tmp`/.test(src), `${rel} 仍有固定 .tmp 名写入`);
  });
}

let pass = 0;
for (const [name, ok, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '  :: ' + err : ''}`);
  if (ok) pass += 1;
}
console.log(`\n${pass}/${results.length} PASS`);
fs.rmSync(tmpRoot, { recursive: true, force: true });
if (pass !== results.length) process.exitCode = 1;
