// recon-gate 开工调研闸回归（2026-12-22；2026-12-24 对齐验笔迹新口径）。
// 覆盖：纯文档豁免、代码缺记录拦、有新鲜记录通过、过期拦、缺社区来源拦、缺本地现状拦、尾缀匹配、钩子算代码。
// 验笔迹（quote≥20 / bodyFile 可读且含 quote / fetched.status 2xx）的细粒度回归见 test-recon-gate-strict.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkRecon, RECON_DIR } from './recon-gate.mjs';

const PAGE = '虚拟滚动只渲染可视区域内的行，因此长列表的 DOM 节点数保持常量。';
const QUOTE = '虚拟滚动只渲染可视区域内的行，因此长列表的 DOM 节点数保持常量';

function makeRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-gate-'));
  fs.mkdirSync(path.join(dir, RECON_DIR), { recursive: true });
  // 现役记录把来源正文落盘成 bodyFile，闸拿 quote 去正文里 grep 复核；夹具预置一份供命中。
  fs.writeFileSync(path.join(dir, RECON_DIR, 'r1.body.txt'), PAGE);
  return dir;
}

function writeRecord(root, name, rec) {
  fs.writeFileSync(path.join(root, RECON_DIR, name + '.json'), JSON.stringify(rec));
}

const communityFresh = (over = {}) => ({
  finding: '社区口径结论',
  source: 'https://example.com/doc',
  quote: QUOTE,
  fetched: { kind: 'http', status: 200, finalUrl: 'https://example.com/doc', title: 'x', bytes: PAGE.length, at: new Date().toISOString() },
  bodyFile: `${RECON_DIR}/r1.body.txt`,
  ...over,
});

const fresh = (over = {}) => ({
  task: 'fix(x): 示例',
  at: new Date().toISOString(),
  files: ['scripts/x.mjs'],
  local: { finding: '本机现状结论' },
  community: communityFresh(),
  ...over,
});

test('纯文档/配置改动豁免调研闸', () => {
  const root = makeRoot();
  const res = checkRecon({ root, todo: ['README.md', 'settings.yml', 'note.txt'], message: 'docs: 改文档' });
  assert.equal(res.ok, true);
  assert.match(res.skip || '', /豁免/);
});

test('代码改动无调研记录 → 拦', () => {
  const root = makeRoot();
  const res = checkRecon({ root, todo: ['scripts/x.mjs'], message: 'fix(x): 没调研' });
  assert.equal(res.ok, false);
  assert.match(res.reason, /开工调研记录缺失/);
});

test('代码改动有匹配的新鲜记录 → 通过', () => {
  const root = makeRoot();
  writeRecord(root, 'r1', fresh());
  const res = checkRecon({ root, todo: ['scripts/x.mjs'], message: 'fix(x): 示例' });
  assert.equal(res.ok, true);
});

test('过期记录（超 2h）→ 拦', () => {
  const root = makeRoot();
  const old = fresh({ at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() });
  writeRecord(root, 'r1', old);
  const res = checkRecon({ root, todo: ['scripts/x.mjs'], message: 'fix(x): 示例' });
  assert.equal(res.ok, false);
  assert.match(res.reason, /开工调研记录缺失/);
});

test('记录缺社区来源 → 拦', () => {
  const root = makeRoot();
  writeRecord(root, 'r1', fresh({ community: communityFresh({ source: '' }) }));
  const res = checkRecon({ root, todo: ['scripts/x.mjs'], message: 'fix(x): 示例' });
  assert.equal(res.ok, false);
  assert.match(res.reason, /缺 source|社区来源/);
});

test('记录缺本地现状 → 拦', () => {
  const root = makeRoot();
  writeRecord(root, 'r1', fresh({ local: { finding: '' } }));
  const res = checkRecon({ root, todo: ['scripts/x.mjs'], message: 'fix(x): 示例' });
  assert.equal(res.ok, false);
  assert.match(res.reason, /local\.finding|本机查到什么/);
});

test('files 尾缀匹配代码文件 → 通过', () => {
  const root = makeRoot();
  writeRecord(root, 'r1', fresh({ files: ['x.mjs'] }));
  const res = checkRecon({ root, todo: ['scripts/x.mjs'], message: 'fix(x): 示例' });
  assert.equal(res.ok, true);
});

test('钩子文件算代码改动，需要调研记录', () => {
  const root = makeRoot();
  const noRecord = checkRecon({ root, todo: ['.githooks/pre-commit'], message: 'fix: 钩子' });
  assert.equal(noRecord.ok, false);
  writeRecord(root, 'r1', fresh({ files: ['.githooks/pre-commit'] }));
  const withRecord = checkRecon({ root, todo: ['.githooks/pre-commit'], message: 'fix: 钩子' });
  assert.equal(withRecord.ok, true);
});
