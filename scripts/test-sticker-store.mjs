#!/usr/bin/env node
/**
 * test-sticker-store.mjs — 表情库的读写两条路径（2026-12-11 补）。
 *
 * 为什么要单独测：`sticker-lib.js` 的其余函数早有 `test-stickers.mjs` 覆盖（90%），
 * 唯独 `loadStickerStore` / `saveStickerStore` 这两块文件 IO 从没被测过——而这正是
 * 文件里注释花了最长篇幅讲的那件事：
 *
 *   「文件不存在」和「文件读坏了」必须分开。旧实现把两者都吞成 []，调用方拿到空库后
 *   照常合并再写回同一个文件 → 一次截断/占用/磁盘满，就能把积累的备注和标签永久清零，
 *   而且没有任何提示。
 *
 * 这条性质一旦回退，损失是"静默丢数据"，没有任何线上报错会提醒你。所以必须钉住：
 *   · 文件不存在 → []（首次使用，正常）
 *   · 读不动 / JSON 坏 / 顶层不是数组 → 抛错（绝不返回空库）
 *   · 带 BOM 的文件要能读
 *   · 写盘用临时文件 + rename，失败时自己清理，不留 .tmp 垃圾
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadStickerStore, saveStickerStore } from '../src/sticker-lib.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-store-'));

test('文件不存在 → 空数组（首次使用，不报错）', () => {
  const dir = tmpDir();
  assert.deepEqual(loadStickerStore(path.join(dir, 'nope.json')), []);
});

test('内容损坏 → 抛错，绝不静默返回空库（否则会覆盖已有收藏）', () => {
  const dir = tmpDir();
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '[{"id":"1"},', 'utf8'); // 截断的 JSON
  assert.throws(() => loadStickerStore(bad), /表情库内容损坏/);
});

test('顶层不是数组 → 抛错', () => {
  const dir = tmpDir();
  const obj = path.join(dir, 'obj.json');
  fs.writeFileSync(obj, '{"stickers":[]}', 'utf8');
  assert.throws(() => loadStickerStore(obj), /表情库内容损坏/);
});

test('带 BOM 的文件能读，非法条目被过滤掉', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'bom.json');
  fs.writeFileSync(f, '\ufeff[{"id":"a","desc":"笑"},{"noid":1}]', 'utf8');
  const got = loadStickerStore(f);
  assert.equal(got.length, 1, '没有 id 的条目应被 normalizeStickerEntry 过滤');
  assert.equal(got[0].id, 'a');
  assert.equal(got[0].desc, '笑');
});

test('写盘 → 读回一致，且不留 .tmp 残file', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'state', 'stickers.json');
  saveStickerStore(f, [{ id: 'a', resId: 'a', desc: '笑', useCount: 3 }]);
  const back = loadStickerStore(f);
  assert.equal(back.length, 1);
  assert.equal(back[0].useCount, 3);
  const leftovers = fs.readdirSync(path.dirname(f)).filter((n) => n.includes('.tmp'));
  assert.deepEqual(leftovers, [], '写成功后不该留下临时文件');
});

test('写盘失败 → 抛错且自己清理临时文件', () => {
  const dir = tmpDir();
  // 目标路径是个目录 → rename 必然失败，模拟磁盘/占用类错误
  const asDir = path.join(dir, 'stickers.json');
  fs.mkdirSync(asDir);
  assert.throws(() => saveStickerStore(asDir, [{ id: 'a' }]));
  const leftovers = fs.readdirSync(dir).filter((n) => n.includes('.tmp'));
  assert.deepEqual(leftovers, [], '失败后必须自己删掉 .tmp，别让它在 state/ 里躺到下次排查');
});