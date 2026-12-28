// 微型搬运工厂批量直测（第 44 批）：拆除 misc 三旧封装本体，venueOf 行为不变。
import assert from 'node:assert/strict';
import path from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import * as misc from '../src/bridge-pure-utils-misc.js';

const LEGACY = ['isPrivateV2', 'isPrivateKey', 'isGroupKey'];
const legacyRe = new RegExp(`export (function|const) (${LEGACY.join('|')})\\b`);
const importRe = /^\s*(import|export)\b[^;]*\bfrom\b/;

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 旧封装已不再从 misc 导出
for (const name of LEGACY) {
  assert.equal(misc[name], undefined, `misc 不再导出 ${name}`);
}
ok('misc 三旧封装导出已拆除');

const miscSrc = readFileSync(path.join(import.meta.dirname, '..', 'src/bridge-pure-utils-misc.js'), 'utf8');
assert.doesNotMatch(miscSrc, legacyRe, '源码不再定义旧封装');
ok('源码不再定义旧封装本体');

// 全仓扫描：src 下没有任何模块再 import / re-export 这三个已删导出（identity-quota-lib 局部同名正则不在 import 行）
const srcDir = path.join(import.meta.dirname, '..', 'src');
const offenders = [];
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) {
      const text = readFileSync(full, 'utf8');
      for (const line of text.split('\n')) {
        if (importRe.test(line) && LEGACY.some((name) => line.includes(name))) offenders.push(`${path.relative(srcDir, full)}: ${line.trim()}`);
      }
    }
  }
})(srcDir);
assert.deepEqual(offenders, [], 'src 内无对旧封装的 import/re-export 残留');
ok('全仓 src 无旧封装导入或再导出残留');

// venueOf 行为回归
assert.deepEqual(misc.venueOf('private:<qq-id>'), { kind: 'private', isPrivate: true, isGroup: false, audience: 'one-on-one' });
assert.deepEqual(misc.venueOf('group:<group-id>'), { kind: 'group', isPrivate: false, isGroup: true, audience: 'multi' });
assert.deepEqual(misc.venueOf('other'), { kind: 'other', isPrivate: false, isGroup: false, audience: 'unknown' });
ok('venueOf 三类键行为不变');

console.log(`\n${n} 条全绿`);
