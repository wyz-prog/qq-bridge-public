// 判据：8 个核心账本/状态文件的 writeFileSync 迁移到共享原子写
// TDD：先红，改完绿，反向验证退回必红。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/qq-bridge';
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function check(name, fn) {
  try { fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

const targets = [
  'affinity/affinity-axis-selfeval', 'affinity/affinity-shadow', 'content-source-lib', 'desire-lib',
  'egress-guard-lib', 'emotion/emotion-semantic', 'self/self-lib', 'self/self-spontaneous-lib'
];

for (const f of targets) {
  check(`${f} 接入 atomic-write-sync 且无裸 fs.writeFileSync`, () => {
    const src = fs.readFileSync(path.join(ROOT, `src/${f}.js`), 'utf8');
    assert(/import\s*\{[^}]*atomicWriteTextSync[^}]*\}\s*from\s*['"]\.\.?\/atomic-write-sync\.js['"]/.test(src), `${f} 未 import 共享服务`);
    assert(/atomicWriteTextSync\(/.test(src), `${f} 未调用 atomicWriteTextSync`);
    assert(!/fs\.writeFileSync\(/.test(src), `${f} 仍有裸 fs.writeFileSync`);
  });
}

let pass = 0;
for (const [name, ok, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '  :: ' + err : ''}`);
  if (ok) pass += 1;
}
console.log(`\n${pass}/${results.length} PASS`);
process.exit(pass === results.length ? 0 : 1);
