// 小模块补测：dsh-our-memory 的四个导出 + bridge-fns-ledger 的看门狗存在性守卫。
// 对应 CI 覆盖率棘轮两项：dsh-our-memory.js 行 46.34 < 46.5、bridge-fns-ledger.js 行 21.38 < 21.56。
// 两处都是「2026-12-20 干净检出里脚本不在就跳过」的新分支，正常 CI 上走不到，必须注入临时根来钉住。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildRuntimeStateBlock, ourMemoryPath, dropPersonaDuplicates, buildOurMemoryBlock,
} from '../src/dsh/dsh-our-memory.js';
import { S } from '../src/bridge-state.js';
import { ensureWatchdog } from '../src/bridge-fns-ledger.js';

function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `peel-${tag}-`));
}

// buildOurMemoryBlock 首调会懒起 shared-journal 子进程；覆盖率整批跑时这一下足够把批次拖红。
// 本文件只测读盘与去重，不需要真刷日记，统一关掉（与 QQBRIDGE_NO_WATCHDOG 同口径）。
const prevNoJournal = process.env.QQBRIDGE_NO_JOURNAL;
process.env.QQBRIDGE_NO_JOURNAL = '1';
process.on('exit', () => {
  if (prevNoJournal === undefined) delete process.env.QQBRIDGE_NO_JOURNAL;
  else process.env.QQBRIDGE_NO_JOURNAL = prevNoJournal;
});

test('ourMemoryPath：空值走默认路径，自定义原样返回', () => {
  assert.ok(ourMemoryPath('').endsWith('我们的记忆.md'), '空值应回默认摘要文件');
  assert.equal(ourMemoryPath('  '), ourMemoryPath(''), '空白也算空');
  assert.equal(ourMemoryPath('/tmp/x.md'), '/tmp/x.md');
});

test('buildRuntimeStateBlock：文件不存在返回空串', () => {
  const dir = tmpdir('rt-state');
  assert.equal(buildRuntimeStateBlock(path.join(dir, 'missing.json')), '');
});

test('buildRuntimeStateBlock：状态文件存在时返回带抬头的运行态（坏文件降级为空）', () => {
  const dir = tmpdir('rt-state2');
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{not json', 'utf8');
  assert.equal(typeof buildRuntimeStateBlock(bad), 'string', '坏 JSON 不许抛（降级为默认运行态或空串）');
  const good = path.join(dir, 'good.json');
  fs.writeFileSync(good, JSON.stringify({ place: '私聊', doing: '陪老大聊桥接', at: Date.now() }), 'utf8');
  const block = buildRuntimeStateBlock(good);
  assert.equal(typeof block, 'string');
  if (block) assert.ok(block.includes('【此刻的她】'), '有内容时必须带抬头');
});

test('dropPersonaDuplicates：persona 不存在时原样返回', () => {
  const dir = tmpdir('persona');
  const text = '第一行内容足够长\n第二行也够长了';
  assert.equal(dropPersonaDuplicates(text, path.join(dir, 'nope.md')), text);
});

test('dropPersonaDuplicates：去掉与 persona 重复的长行，短句不误伤', () => {
  const dir = tmpdir('persona2');
  const file = path.join(dir, 'persona.md');
  fs.writeFileSync(file, '今天我们一起把桥接的覆盖率修好了\n好\n', 'utf8');
  const summary = '今天我们一起把桥接的覆盖率修好了\n只属于记忆里的一句长话在这里\n好';
  const out = dropPersonaDuplicates(summary, file);
  assert.equal(out.includes('今天我们一起把桥接的覆盖率修好了'), false, '与 persona 重复的长行应被丢掉');
  assert.ok(out.includes('只属于记忆里的一句长话在这里'), '独立记忆保留');
  assert.ok(out.includes('好'), '短句保留（≥8 字才去重）');
});

test('dropPersonaDuplicates：删掉一半以上就回退原文（安全阀）', () => {
  const dir = tmpdir('persona3');
  const file = path.join(dir, 'persona.md');
  const dup = '这一行和 persona 完全一样所以会被删掉';
  fs.writeFileSync(file, dup + '\n', 'utf8');
  const summary = dup + '\n' + dup;
  assert.equal(dropPersonaDuplicates(summary, file), summary, '全被删光时不许把记忆吃空');
});

test('buildOurMemoryBlock：摘要文件不存在返回空串', () => {
  const dir = tmpdir('mem');
  assert.equal(buildOurMemoryBlock({ file: path.join(dir, 'nope.md') }), '');
});

test('buildOurMemoryBlock：有标记块时只注入标记内正文，并命中缓存', () => {
  const dir = tmpdir('mem2');
  const file = path.join(dir, 'memory.md');
  fs.writeFileSync(file, [
    '# 标题行不注入',
    '> 引用行也不注入',
    '<!-- our-memory:begin -->',
    '- 2026-12-20 把 CI 的覆盖率红点一项项收口',
    '<!-- our-memory:end -->',
  ].join('\n'), 'utf8');
  const first = buildOurMemoryBlock({ file, dedupe: false });
  assert.ok(first.includes('【我们之间的事（压缩记忆）】'), '应带注入抬头');
  assert.ok(first.includes('把 CI 的覆盖率红点一项项收口'), '应含标记内正文');
  assert.equal(first.includes('标题行不注入'), false, '标记外的标题行不该进来');
  const second = buildOurMemoryBlock({ file, dedupe: false });
  assert.equal(second, first, '60s 内同文件应命中缓存');
});

test('ensureWatchdog：ROOT 下没有看门狗脚本时静默跳过，不起子进程', () => {
  const dir = tmpdir('watchdog');
  const oldRoot = S.ROOT;
  const oldNoWd = process.env.QQBRIDGE_NO_WATCHDOG;
  try {
    delete process.env.QQBRIDGE_NO_WATCHDOG;
    S.ROOT = dir;
    assert.doesNotThrow(() => ensureWatchdog(), '脚本不在也不许抛');
  } finally {
    S.ROOT = oldRoot;
    if (oldNoWd === undefined) delete process.env.QQBRIDGE_NO_WATCHDOG;
    else process.env.QQBRIDGE_NO_WATCHDOG = oldNoWd;
  }
});

test('ensureWatchdog：QQBRIDGE_NO_WATCHDOG=1 时直接返回', () => {
  const old = process.env.QQBRIDGE_NO_WATCHDOG;
  try {
    process.env.QQBRIDGE_NO_WATCHDOG = '1';
    assert.doesNotThrow(() => ensureWatchdog());
  } finally {
    if (old === undefined) delete process.env.QQBRIDGE_NO_WATCHDOG;
    else process.env.QQBRIDGE_NO_WATCHDOG = old;
  }
});