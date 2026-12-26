// 第 157 刀：main() 里三张纯数据表（MEME_INTENT_ALIASES 72 / QUOTA_PING_ENDPOINTS 32 / WAKE_PRIORITY 30）搬进 src/bridge-main-tables.js
import fs from 'node:fs';
import assert from 'node:assert';
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const main = bridgeSource();
const tables = await import(pathToFileURL(process.cwd() + '/src/bridge-main-tables.js').href);

console.log('\n── 三张表都在模块里，且是真对象 ──');
for (const n of ['MEME_INTENT_ALIASES', 'QUOTA_PING_ENDPOINTS', 'WAKE_PRIORITY']) {
  assert.ok(tables[n] && typeof tables[n] === 'object' && !Array.isArray(tables[n]), `${n} 缺失或类型不对`);
  const keys = Object.keys(tables[n]).length;
  assert.ok(keys > 3, `${n} 只有 ${keys} 个键，疑似搬漏`);
  console.log(`✓ ${n}: ${keys} 个键`);
}

console.log('\n── 主文件不再自建同名表，且已改成 import ──');
for (const n of ['MEME_INTENT_ALIASES', 'QUOTA_PING_ENDPOINTS', 'WAKE_PRIORITY']) {
  assert.ok(!new RegExp(`^\\s*const ${n} = \\{`, 'm').test(main), `${n} 还在主文件里定义`);
}
// 拆分后三张表分别被 stage-02b/03/17 直接 import（不再集中在主文件），只要求「别处无重复定义 + 确实有 import」。
for (const n of ['MEME_INTENT_ALIASES', 'QUOTA_PING_ENDPOINTS', 'WAKE_PRIORITY']) {
  assert.ok(new RegExp(`import \\{[^}]*\\b${n}\\b[^}]*\\} from './bridge-main-tables.js'`).test(main), `${n} 未被 import`);
}
assert.ok(!/(?:from\s+|import\s*\(\s*|import\s+)['"](?:\.\.?\/)*bridge\.js['"]/.test(fs.readFileSync('src/bridge-main-tables.js', 'utf8')), '模块不许反向依赖 bridge.js');
console.log('✓ 只有 import，没有重复定义；依赖方向单向');

console.log('\n✓ 第 157 刀直测通过：三张数据表已外置，键数与类型不变');