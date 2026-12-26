// 装配键对账的守门测试（同单带上它，是为了满足 [src-change-needs-test]，
// 也为了这条判据自己能被变红验证——只会绿的闸等于没有）。
//
// 来回验的事故：src/mux/mux-handle-tool-events.js 声明 toolTurnRepeat / forceBreakStuckTurn / cfg
// 三个注入键进了库，装配 src/bridge-stage-01b.js 只在工作树里补、没入库 → 本机绿、CI 红。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkWiring, declaredKeys, passedKeys, loadSrc } from './lib/wiring-keys.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('声明键抽取：只认 const X = deps.X;，顺序按出现位置', () => {
  const src = [
    'export function createFoo(deps) {',
    '  const alpha = deps.alpha;',
    '  const beta = deps.beta;',
    '  const notADep = 1;',
    '  const gamma = deps.gamma;',
    '}',
  ].join('\n');
  assert.deepEqual(declaredKeys(src), ['alpha', 'beta', 'gamma']);
});

test('负样本能被抓红：装配少传一个键必须报 missing（这是会炸的那类）', () => {
  const files = [
    {
      rel: 'mux/foo.js',
      text: 'export function createFoo(deps) {\n  const alpha = deps.alpha;\n  const beta = deps.beta;\n}\n',
    },
    { rel: 'stage-01.js', text: 'createFoo({ alpha: scope.alpha });\n' },
  ];
  const bad = checkWiring(files);
  assert.equal(bad.length, 1);
  assert.deepEqual(bad[0].missing, ['beta']);
  assert.deepEqual(bad[0].extra, []);

  const fixed = [
    files[0],
    { rel: 'stage-01.js', text: 'createFoo({ alpha: scope.alpha, beta: scope.beta });\n' },
  ];
  assert.deepEqual(checkWiring(fixed), []);
});

test('装配多传键只报告不判红：历史模块签名比装配窄，多传的是死键不炸', () => {
  const files = [
    { rel: 'mux/foo.js', text: 'export function createFoo(deps) {\n  const alpha = deps.alpha;\n}\n' },
    { rel: 'stage-01.js', text: 'createFoo({ alpha: scope.alpha, ghost: scope.ghost });\n' },
  ];
  const bad = checkWiring(files);
  assert.equal(bad.length, 1);
  assert.deepEqual(bad[0].extra, ['ghost']);
  assert.deepEqual(bad[0].missing, []);
});

test('装配处找不到调用就不判（不能把「还没接线」当成错）', () => {
  const files = [
    { rel: 'mux/bar.js', text: 'export function createBar(deps) {\n  const alpha = deps.alpha;\n}\n' },
  ];
  assert.deepEqual(checkWiring(files), []);
  assert.equal(passedKeys('const x = 1;', 'createBar').calls, 0);
});

test('真实 src 全量对账：模块声明的注入键必须都被装配传进来（本事故的复发闸）', () => {
  const bad = checkWiring(loadSrc(path.join(ROOT, 'src')));
  const missing = bad.filter((b) => b.missing.length);
  const brief = missing
    .map((b) => `${b.file} → ${b.factory}：声明了但装配没传 [${b.missing.join(',')}]`)
    .join('\n');
  assert.deepEqual(missing, [], `有注入键声明了却没接线（运行到就是 undefined）：\n${brief}`);
});
