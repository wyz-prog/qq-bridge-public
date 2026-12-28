import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readArtifact } from '../src/artifact-lib.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-out-'));
const md = path.join(root, 'note-a.md');
fs.writeFileSync(md, '# 便签\n这是一个测试便签。\n', 'utf8');
const png = path.join(root, 'shot-a.png');
fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'));
const txt = path.join(root, 'long.txt');
fs.writeFileSync(txt, 'x'.repeat(100), 'utf8');
const secret = path.join(outside, 'secret.md');
fs.writeFileSync(secret, '不该读到', 'utf8');
const exe = path.join(root, 'evil.exe');
fs.writeFileSync(exe, 'MZ', 'utf8');
const dirAsMd = path.join(root, 'dir.md');
fs.mkdirSync(dirAsMd);

test('A① 白名单内的 md 可读，返回正文与元信息', () => {
  const r = readArtifact(md, { roots: [root] });
  assert.equal(r.kind, 'text');
  assert.equal(r.name, 'note-a.md');
  assert.match(r.content, /测试便签/);
  assert.equal(r.truncated, false);
});

test('A② 超长文本按上限截断并标记 truncated', () => {
  const r = readArtifact(txt, { roots: [root], maxText: 10 });
  assert.equal(r.content, 'x'.repeat(10));
  assert.equal(r.truncated, true);
});

test('A③ 目录外路径（含 .. 穿越）一律拒绝', () => {
  assert.throws(() => readArtifact(secret, { roots: [root] }), /只允许读时间线产物目录/);
  assert.throws(() => readArtifact(path.join(root, '..', 'artifact-out-x.md'), { roots: [root] }), /只允许读时间线产物目录/);
});

test('A④ 不支持的类型不开口子', () => {
  assert.throws(() => readArtifact(exe, { roots: [root] }), /不支持的文件类型/);
});

test('A⑤ 图片返回 dataUrl', () => {
  const r = readArtifact(png, { roots: [root] });
  assert.equal(r.kind, 'image');
  assert.match(r.dataUrl, /^data:image\/png;base64,/);
});

test('A⑥ 文件不存在时报 ENOENT，不编造内容', () => {
  assert.throws(() => readArtifact(path.join(root, 'gone.md'), { roots: [root] }), (e) => e.code === 'ENOENT');
});

// 2026-12-11：失效旧路径（如 /home/user\DSH-FridayGuoJia...）报不存在时，
// 给出"去哪找"的提示，而不是干巴巴一句"文件已不在了"让人以为桥接坏了。
test('A⑧ 文件不存在的提示带出路（指向真实日记目录），不误导成桥接故障', () => {
  assert.throws(
    () => readArtifact(path.join(root, 'gone.md'), { roots: [root] }),
    (e) => e.code === 'ENOENT' && /日记|diary/.test(e.message)
  );
});

test('A⑨ 越界路径提示也是可行动文案（说明只允许产物目录）', () => {
  assert.throws(
    () => readArtifact(secret, { roots: [root] }),
    (e) => e.code === 'EDENY' && /产物目录|playground/.test(e.message)
  );
});

test('A⑦ 目录不是文件，拒绝', () => {
  assert.throws(() => readArtifact(dirAsMd, { roots: [root] }), /只能打开文件/);
});
