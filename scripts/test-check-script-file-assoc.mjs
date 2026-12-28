#!/usr/bin/env node
// check-script-file-assoc 的纯函数回归：注册表输出解析、open 命令判据、bin shebang 判据。
// 不读真机注册表（那是 check 自己的事），所以本测试在 CI / 非 Windows 上也能直接跑。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseRegValue, parseRegValueNames, judgeCommand, judgeBinEntries, collectBinEntries,
  pickGoverningProgId,
} from './check-script-file-assoc.mjs';

let pass = 0;
function ok(name, fn) {
  try { fn(); pass += 1; } catch (e) { console.error(`✗ ${name}：${e.message}`); process.exitCode = 1; }
}

// reg query 的真实输出是「名称 类型 值」三列，中间是空格对齐。
const ASSOC_OUT = `
HKEY_CURRENT_USER\\Software\\Classes\\.mjs
    (Default)    REG_SZ    NodeJSFile

`;

ok('parseRegValue 取到 ProgID', () => {
  assert.equal(parseRegValue(ASSOC_OUT), 'NodeJSFile');
});

ok('parseRegValue 支持 REG_EXPAND_SZ 与含空格的值', () => {
  const out = '\r\nHKEY_CURRENT_USER\\X\r\n    (Default)    REG_EXPAND_SZ    "\\node\\node.exe" "%1"\r\n';
  assert.equal(parseRegValue(out), '"\\node\\node.exe" "%1"');
});

ok('parseRegValue 键不存在时返回 null（reg 报错无 REG_SZ 行）', () => {
  assert.equal(parseRegValue('ERROR: The system was unable to find the specified registry key or value.'), null);
});

ok('parseRegValueNames 列出「打开方式」候选、跳过 (Default)', () => {
  const out = [
    'HKEY_CLASSES_ROOT\\.mjs\\OpenWithProgids',
    '    Trae CN.mjs    REG_SZ    ',
    '    com.qodercn.app.File    REG_NONE    ',
    '    (Default)    REG_SZ    ',
    '',
  ].join('\r\n');
  assert.deepEqual(parseRegValueNames(out), ['Trae CN.mjs', 'com.qodercn.app.File']);
});

ok('judgeCommand：node 的 open 命令判绿', () => {
  assert.equal(judgeCommand('"\\node\\node.exe" "%1"').ok, true);
});

ok('judgeCommand：整条链也是绿（node.exe "%1" %*）', () => {
  assert.equal(judgeCommand('"\\node\\node.exe" "%1" %*').ok, true);
});

// 2026-12-27 实锤的反向案例：编辑器抢到 .mjs 时 open 命令长这样，必须判红。
ok('judgeCommand：编辑器（"Trae CN.exe"）判红', () => {
  const r = judgeCommand('"\\trae-cn\\Trae\\Trae CN.exe" "%1"');
  assert.equal(r.ok, false);
  assert.match(r.why, /不是 node/);
});

ok('judgeCommand：读不到命令判红', () => {
  assert.equal(judgeCommand(null).ok, false);
});

// 本机 Win11 26H2（build 26300）实测：设置里选完 Node 之后写的是 UserChoiceLatest（带 Hash + ProgId 子键），
// 老的 UserChoice 反而没有。若判据只看 Classes 回退，这条真实生效的选择会被完全忽略。
ok('pickGoverningProgId：有 UserChoiceLatest 时以它为准（本机 26H2 形态）', () => {
  const r = pickGoverningProgId({ choiceLatest: 'NodeJSFile', choice: null });
  assert.deepEqual(r, { progId: 'NodeJSFile', source: 'UserChoiceLatest' });
});

ok('pickGoverningProgId：只有老式 UserChoice 时用它', () => {
  const r = pickGoverningProgId({ choiceLatest: null, choice: 'KWPS.PDF.9' });
  assert.deepEqual(r, { progId: 'KWPS.PDF.9', source: 'UserChoice' });
});

ok('pickGoverningProgId：两者都没有才退回 Classes 回退', () => {
  const r = pickGoverningProgId({ choiceLatest: null, choice: null });
  assert.deepEqual(r, { progId: null, source: 'Classes 回退' });
});

// 反向自证：用户选择被改成编辑器时，即便 Classes 回退还是 node，也必须判红（这条正是旧版的漏判口子）。
ok('反向：UserChoiceLatest 指向编辑器 → judgeCommand 判红，与 Classes 回退无关', () => {
  const r = pickGoverningProgId({ choiceLatest: 'Trae CN.mjs', choice: null });
  const cmd = r.progId === 'Trae CN.mjs' ? '"\\trae-cn\\Trae\\Trae CN.exe" "%1"' : '"\\node\\node.exe" "%1"';
  assert.equal(judgeCommand(cmd).ok, false);
});

ok('judgeBinEntries：带 shebang 的 bin 全绿', () => {
  const r = judgeBinEntries([
    { pkg: 'a', bin: 'a', target: 'src/a.mjs', firstLine: '#!/usr/bin/env node' },
  ]);
  assert.equal(r.bad.length, 0);
});

// 反向自证：没有 shebang 就是 2026-12-27 弹 Trae 的那条根因，必须判红。
ok('judgeBinEntries：缺 shebang 判红', () => {
  const r = judgeBinEntries([
    { pkg: 'privacy-scan', bin: 'privacy-scan', target: 'src/privacy-scan.mjs', firstLine: '// privacy-scan' },
    { pkg: 'x', bin: 'x', target: 'src/x.mjs', firstLine: '<文件缺失>' },
  ]);
  assert.equal(r.bad.length, 2);
});

ok('collectBinEntries：真扫一个临时包目录，拿得到首行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assoc-check-'));
  try {
    const pkg = path.join(dir, 'demo');
    fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'demo', bin: { demo: 'src/demo.mjs' } }));
    fs.writeFileSync(path.join(pkg, 'src', 'demo.mjs'), '#!/usr/bin/env node\nconsole.log(1);\n');
    const entries = collectBinEntries(dir);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].firstLine, '#!/usr/bin/env node');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-12-27 审查发现（中）：bin 指到目录时 readFileSync 抛 EISDIR，会把整道体检崩掉。
// 现在必须落成一条可判红的记录，而不是抛异常。
ok('collectBinEntries：bin 指向目录时不抛异常、判红', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assoc-eisdir-'));
  try {
    const pkg = path.join(dir, 'p');
    fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'p', bin: { p: 'src' } }));
    const entries = collectBinEntries(dir);
    assert.equal(entries.length, 1);
    assert.match(entries[0].firstLine, /^<读取失败:EISDIR>$/);
    assert.equal(judgeBinEntries(entries).bad.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(process.exitCode ? '✗ 有断言未过' : `✓ ${pass} 条断言全过`);
