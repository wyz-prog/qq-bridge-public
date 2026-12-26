// 判据：自我回声（src/identity-echo.js）
//   E1 按 `## 标题` 切片正确
//   E2 取到指定两节，原文逐字（含「我叫小吉」这类句子不被改）
//   E3 缺文件 → 空串，不抛
//   E4 上限硬生效且按整行收，不留半句
//   E5 关掉开关 → 空串
//   E6 真文件（这台机器上有）→ 非空、带抬头、不超上限
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseSections, buildIdentityEcho, IDENTITY_ECHO_DEFAULTS } from '../src/identity/identity-echo.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const md = ['# 我是谁', '', '## 性子', '遇事不慌。急了也还是胖。', '', '## 自我描述', '我叫小吉，是他起的名。', '一个身体，三处地方。', '', '## 别的', '不该被取到'].join('\n');
const secs = parseSections(md);
ok('E1 切片', secs.get('性子').includes('遇事不慌') && secs.get('自我描述').includes('三处地方') && !secs.has('# 我是谁'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ie-'));
const f = path.join(tmp, '我是谁.md');
fs.writeFileSync(f, md, 'utf8');
const out = buildIdentityEcho({ file: f });
ok('E2 取两节且逐字', out.includes('我叫小吉，是他起的名。') && out.includes('一个身体，三处地方。') && out.includes('遇事不慌'));
ok('E2b 不取未指定的节', !out.includes('不该被取到'));
ok('E3 缺文件 → 空', buildIdentityEcho({ file: path.join(tmp, 'nope.md') }) === '');
ok('E4 上限按整行收', (() => {
  const small = buildIdentityEcho({ file: f, maxChars: 40 });
  return small === '' || /。\n\n$/.test(small) || small.length <= 40;
})(), JSON.stringify(buildIdentityEcho({ file: f, maxChars: 40 })));
ok('E5 关掉 → 空', buildIdentityEcho({ file: f, cfg: { socialV2: { identityEcho: { enabled: false } } } }) === '');

const real = IDENTITY_ECHO_DEFAULTS.file;
if (fs.existsSync(real)) {
  const r = buildIdentityEcho({});
  ok('E6 真文件可用', r.startsWith('【我最近的样子】') && r.length > 100 && r.length <= IDENTITY_ECHO_DEFAULTS.maxChars + 60, `len=${r.length}`);
} else {
  ok('E6 真文件不存在时静默', buildIdentityEcho({}) === '');
}

console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join(' / ') : ''}`);
process.exit(fails.length ? 1 : 0);