#!/usr/bin/env node
// bridge.js 第一刀（纯函数层）的接线测试（2026-12-12）
//
// 这一刀的特点是"零风险但零收益"——只搬了不读闭包状态的两个函数和一个常量。
// 它的价值是先把流水线跑通：AST 定位 → 剪切 → 自动补 import → 门禁。
// 因此断言分两半：一半查结构（名字、单向依赖、bridge 里真的没有了），
// 一半查行为（图像尺寸解析、换档决策的四种早退），后者才是"搬完没搬坏"的证据。
//
// 为什么不 dedent：搬出来的函数体保留原 2 空格缩进。统一去两格会改到**模板串里的正文**
// （桥接的提示词全在模板串里，缩进也是内容）。宁可难看不改字，这是硬底线。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
const pure = await import(pathToFileURL(path.join(ROOT, 'src', 'bridge-pure.js')).href);

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label} ${extra}`); }
};

console.log('\n【bridge 纯函数层】');

// 1. 导出面
ok('导出 3 个名字', ['decideSmartSwitch', 'getImageDimensions', 'SMART_REGULATE_DEFAULTS'].every((n) => typeof pure[n] !== 'undefined'));
ok('默认配置是冻结的（外部改不动）', Object.isFrozen(pure.SMART_REGULATE_DEFAULTS));
ok('默认配置里那几个关键阈值还在', pure.SMART_REGULATE_DEFAULTS.avoidBelow === 60 && pure.SMART_REGULATE_DEFAULTS.recoverAbove === 75);

// 2. bridge.js 侧：真的搬走了，且靠 import 拿
const bridge = [
  'bridge.js',
  ...fs.readdirSync(path.join(ROOT, 'src')).filter((f) => /^bridge-(imports|stage|wiring)-[\w.-]+\.js$/.test(f)),
].map((f) => read(f)).join('\n');
ok('bridge.js 不再定义 decideSmartSwitch', !/function\s+decideSmartSwitch\s*\(/.test(bridge));
ok('bridge.js 不再定义 SMART_REGULATE_DEFAULTS', !/const\s+SMART_REGULATE_DEFAULTS\s*=/.test(bridge));
const pureWire = [
  ...fs.readdirSync(path.join(ROOT, 'src')).filter((f) => /^bridge-(imports|stage|wiring)-[\w.-]+\.js$/.test(f)).map((f) => read(f)),
  read('bridge-smart-regulate.js'),
].join('\n');
ok('bridge.js 从 bridge-pure.js 导入这三个名字', /import\s*\{[^}]*decideSmartSwitch[^}]*\}\s*from\s*'\.\/bridge-pure\.js'/.test(pureWire));

// 3. 单向依赖 + 体量
ok('bridge-pure.js 不 import 任何东西（它是叶子）', !/^\s*import\s/m.test(read('bridge-pure.js')));
for (const f of ['bridge-pure.js']) {
  const n = read(f).split('\n').length;
  ok(`${f} ${n} 行 < 800`, n < 800);
}

// 4. 行为：图像尺寸（PNG / GIF / 垃圾数据）
const png = Buffer.alloc(30);
Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(png, 0);
png.writeUInt32BE(32, 16); png.writeUInt32BE(48, 20);
const d1 = pure.getImageDimensions(png);
ok('认得 PNG 头并读出 32×48', d1 && d1.width === 32 && d1.height === 48, JSON.stringify(d1));

const gif = Buffer.alloc(32);
gif.write('GIF89a', 0, 'ascii');
gif.writeUInt16LE(7, 6); gif.writeUInt16LE(9, 8);
const d2 = pure.getImageDimensions(gif);
ok('认得 GIF89a 头并读出 7×9', d2 && d2.width === 7 && d2.height === 9, JSON.stringify(d2));

ok('缓冲区太短返回 null（不抛）', pure.getImageDimensions(Buffer.alloc(4)) === null);
ok('传 null/undefined 不抛', pure.getImageDimensions(null) === null && pure.getImageDimensions(undefined) === null);

// 5. 行为：换档决策的四个早退分支（都是纯函数，能逐个钉）
ok('关掉就返回 null', pure.decideSmartSwitch({ chain: [{ provider: 'p', model: 'm' }, { provider: 'q', model: 'm' }], cur: 0, cfg: { ...pure.SMART_REGULATE_DEFAULTS, enabled: false } }) === null);
ok('空链返回 null', pure.decideSmartSwitch({ chain: [], cur: 0 }) === null);
ok('cur 越界返回 null', pure.decideSmartSwitch({ chain: [{ provider: 'p', model: 'm' }], cur: 3 }) === null);
ok('当前档健康（分数高于 avoidBelow）返回 null', pure.decideSmartSwitch({ chain: [{ provider: 'p', model: 'm' }, { provider: 'q', model: 'm' }], cur: 0, scoreOf: () => 90 }) === null);

// 6. 行为：真的该换时，挑的是分更高的那一档
const pick = pure.decideSmartSwitch({
  chain: [{ provider: 'pa', model: 'm' }, { provider: 'pb', model: 'm' }, { provider: 'pc', model: 'm' }],
  cur: 0,
  scoreOf: (i) => [40, 85, 78][i],
  need: 0
});
ok('当前档 40 分、另有 85/78 分两档时给出换档建议', !!pick && pick.index === 1 && pick.to === 85, JSON.stringify(pick));
ok('建议里带 from/to/reason（日志要念得出来）', !!pick && typeof pick.from === 'number' && typeof pick.reason === 'string', JSON.stringify(pick));

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);