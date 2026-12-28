// 微型搬运工厂批量直测（第 43 批）：stage-06c / imports-06c 装配链旧封装清残留。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const imp = fs.readFileSync(path.join(ROOT, 'src/bridge-imports-06c.js'), 'utf8');
assert.doesNotMatch(imp, /isPrivateKey|isPrivateV2|isGroupKey/, 'imports-06c 不再 re-export 旧封装');
ok('imports-06c：旧封装 re-export 已清');

const stage = fs.readFileSync(path.join(ROOT, 'src/bridge-stage-06c.js'), 'utf8');
assert.doesNotMatch(stage, /isPrivateKey|isPrivateV2|isGroupKey/, 'stage-06c 不再 import/传参旧封装');
ok('stage-06c：旧封装 import 与装配传参已清');

console.log(`\n${n} 条全绿`);
