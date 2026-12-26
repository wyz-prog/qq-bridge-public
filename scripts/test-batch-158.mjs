// 第 158 刀：main() 里三个中等闭包搬出（archiveRecallEvent 29 / probeDshPort 24 / handleProcessVerdict 39）
import fs from 'node:fs';
import assert from 'node:assert';
import { bridgeSource } from './lib/bridge-source.mjs';

const main = bridgeSource();
const cases = [
  { file: 'src/bridge-archive-recall-event.js', factory: 'createArchiveRecallEvent', varName: 'archiveRecallEvent', kind: 'arrow' },
  { file: 'src/bridge-probe-dsh-port.js', factory: 'createProbeDshPort', varName: 'probeDshPort', kind: 'arrow' },
  { file: 'src/bridge-process-verdict.js', factory: 'createHandleProcessVerdict', varName: 'handleProcessVerdict', kind: 'fn' },
];

console.log('\n── 三个模块都在，且都不超 800 行 ──');
for (const c of cases) {
  const src = fs.readFileSync(c.file, 'utf8');
  assert.ok(src.includes(`export function ${c.factory}(deps)`), `${c.file} 缺工厂`);
  assert.ok(!/(?:from\s+|import\s*\(\s*|import\s+)['"](?:\.\.?\/)*bridge\.js['"]/.test(src), `${c.file} 不许反向依赖 bridge.js`);
  const n = src.split('\n').length;
  assert.ok(n < 800, `${c.file} ${n} 行超限`);
  console.log(`✓ ${c.file.split('/').pop()}: ${n} 行`);
}

console.log('\n── 主文件里只留装配，不留函数体 ──');
for (const c of cases) {
  assert.ok(new RegExp(`if \\(!${c.factory}Impl\\) ${c.factory}Impl = ${c.factory}\\(\\{`).test(main) || new RegExp(`= ${c.factory}\\(\\{`).test(main), `${c.factory} 装配器缺失`);
  if (c.kind === 'fn') {
    assert.ok(new RegExp(`  async function ${c.varName}\\(\\.\\.\\.args\\) \\{`).test(main), `${c.varName} 必须是 hoisted 函数声明`);
  } else {
    assert.ok(new RegExp(`  const ${c.varName} = ${c.factory}\\(\\{`).test(main) || new RegExp(`const ${c.varName} = .*${c.factory}`).test(main), `${c.varName} 装配行缺失`);
  }
}
console.log('✓ 三处装配齐全');

console.log('\n── deps 与装配行一一对应 ──');
for (const c of cases) {
  const src = fs.readFileSync(c.file, 'utf8');
  const deps = [...src.matchAll(/^ {2}const (\w+) = deps\.\1;$/gm)].map((m) => m[1]);
  const asmLine = main.split('\n').find((l) => l.includes(`${c.factory}Impl = ${c.factory}({`) || l.includes(`= ${c.factory}({`));
  assert.ok(asmLine, `${c.factory} 找不到装配行`);
  const missing = deps.filter((d) => !new RegExp(`\\b${d}\\b`).test(asmLine));
  assert.deepStrictEqual(missing, [], `${c.factory} 装配行漏传：${missing.join(', ')}`);
  assert.ok(!deps.includes('ignore'), `${c.factory} 把注释里的 ignore 当依赖了`);
  console.log(`✓ ${c.factory}: ${deps.length} 个依赖全传`);
}

console.log('\n✓ 第 158 刀直测通过：三块都搬干净，装配与依赖对得上');