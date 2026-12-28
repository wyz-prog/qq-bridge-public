/** 判据：auto-viewed-image-lib（方案 A：收图自动识图落盘）。反向用例门禁要求。 */
import assert from 'node:assert/strict';
import { isImageMedia, pickDescribable, autoRememberImages } from '../src/auto-viewed-image-lib.js';

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ✓', name); pass++; } catch (e) { console.log('  ✗', name, '→', e.message); fail++; } };
const ta = async (name, fn) => { try { await fn(); console.log('  ✓', name); pass++; } catch (e) { console.log('  ✗', name, '→', e.message); fail++; } };

console.log('=== isImageMedia ===');
t('image/sticker 认，face 与空不认', () => {
  assert.equal(isImageMedia({ kind: 'image' }), true);
  assert.equal(isImageMedia({ kind: 'sticker' }), true);
  assert.equal(isImageMedia({ kind: 'face' }), false);
  assert.equal(isImageMedia(null), false);
  assert.equal(isImageMedia('image'), false);
});

console.log('=== pickDescribable ===');
t('只挑有 image/* base64 的项', () => {
  const imgs = [
    { data: 'AAA', mimeType: 'image/jpeg', text: '图1' },
    { data: 'BBB', mimeType: 'image/png' },
    { data: 'CCC', mimeType: 'application/pdf' },
    { mimeType: 'image/jpeg' }, // 无 data
    null,
  ];
  const picked = pickDescribable(imgs);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].label, '图1');
  assert.equal(picked[1].mimeType, 'image/png');
});
t('反向：空数组/非数组返回空', () => {
  assert.deepEqual(pickDescribable([]), []);
  assert.deepEqual(pickDescribable(null), []);
  assert.deepEqual(pickDescribable('x'), []);
});

console.log('=== autoRememberImages（编排）===');
await ta('正常：desc 产出→record 被调用，统计正确', async () => {
  const calls = [];
  const stats = await autoRememberImages({
    images: [{ data: 'AAA', mimeType: 'image/jpeg', text: '图1' }],
    key: 'private:1', messageRef: 'abc',
    desc: async ({ label }) => `画面里有${label}`,
    record: (r) => { calls.push(r); return { ok: true }; },
  });
  assert.equal(stats.seen, 1);
  assert.equal(stats.described, 1);
  assert.equal(stats.failed, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].key, 'private:1');
  assert.ok(calls[0].label.includes('abc'));
  assert.ok(calls[0].via.includes('自动识图'));
});
await ta('降级：desc 先失败不影响另一张，失败的计入 failed', async () => {
  const calls = [];
  const stats = await autoRememberImages({
    images: [
      { data: 'AAA', mimeType: 'image/jpeg', text: '图1' },
      { data: 'BBB', mimeType: 'image/jpeg', text: '图2' },
    ],
    key: 'group:1',
    desc: async ({ label }) => { if (label === '图1') throw new Error('视觉挂了'); return '图2的描述'; },
    record: (r) => { calls.push(r); return { ok: true }; },
  });
  assert.equal(stats.seen, 2);
  assert.equal(stats.described, 1);
  assert.equal(stats.failed, 1);
  assert.equal(calls.length, 1);
});
await ta('反向：desc 返回空 → 不落盘，计入 failed', async () => {
  let recorded = 0;
  const stats = await autoRememberImages({
    images: [{ data: 'AAA', mimeType: 'image/jpeg' }],
    key: 'private:1',
    desc: async () => '   ',
    record: () => { recorded++; return { ok: true }; },
  });
  assert.equal(stats.described, 0);
  assert.equal(stats.failed, 1);
  assert.equal(recorded, 0);
});
await ta('反向：开关关 → 完全不做事，返回 disabled', async () => {
  let called = 0;
  const stats = await autoRememberImages({
    images: [{ data: 'AAA', mimeType: 'image/jpeg' }],
    enabled: false,
    desc: async () => { called++; return 'x'; },
    record: () => { called++; return { ok: true }; },
  });
  assert.equal(stats.disabled, true);
  assert.equal(called, 0);
});
await ta('反向：desc 非函数 → 吞掉返回 failed，不抛', async () => {
  const stats = await autoRememberImages({ images: [{ data: 'AAA', mimeType: 'image/jpeg' }], desc: null });
  assert.equal(stats.failed, 1);
});
await ta('反向：record 抛错 → 吞掉，不影响统计返回', async () => {
  const stats = await autoRememberImages({
    images: [{ data: 'AAA', mimeType: 'image/jpeg' }],
    desc: async () => '描述',
    record: () => { throw new Error('磁盘满'); },
  });
  assert.equal(stats.failed, 1);
  assert.equal(stats.described, 0);
});
await ta('反向：desc 整段抛错(非单张) → 仍不 throw', async () => {
  const stats = await autoRememberImages({
    images: [{ data: 'AAA', mimeType: 'image/jpeg' }],
    desc: () => { throw new Error('boom'); },
    record: () => ({ ok: true }),
  });
  assert.equal(stats.failed, 1);
});

await ta('同图已看过 → 直接跳过，不调视觉、不落盘（2026-12-11 复读正解）', async () => {
  let descCalled = 0;
  let recCalled = 0;
  const stats = await autoRememberImages({
    images: [{ data: 'SAME_BASE64', mimeType: 'image/jpeg' }],
    key: 'private:1',
    desc: async () => { descCalled += 1; return '另一套措辞的描述'; },
    record: () => { recCalled += 1; return { ok: true }; },
    seenBefore: () => true,
  });
  assert.equal(stats.dupImage, 1);
  assert.equal(stats.described, 0);
  assert.equal(descCalled, 0);
  assert.equal(recCalled, 0);
});
await ta('同图查询抛错 → 照常识图，不阻断主流程', async () => {
  let descCalled = 0;
  const stats = await autoRememberImages({
    images: [{ data: 'AAA', mimeType: 'image/jpeg' }],
    key: 'private:1',
    desc: async () => { descCalled += 1; return '描述'; },
    record: () => ({ ok: true }),
    seenBefore: () => { throw new Error('读文件失败'); },
  });
  assert.equal(descCalled, 1);
  assert.equal(stats.described, 1);
});
await ta('落盘必须带 imgHash（图身份），否则下次查不到', async () => {
  let got = null;
  await autoRememberImages({
    images: [{ data: 'XYZ', mimeType: 'image/jpeg' }],
    key: 'private:1',
    desc: async () => '描述文本',
    record: (row) => { got = row; return { ok: true }; },
    seenBefore: () => false,
  });
  assert.ok(got && got.imgHash, 'imgHash 缺失');
});

console.log(`\n=== 自动识图落盘：${pass}/${pass + fail} PASS ===`);
process.exit(fail ? 1 : 0);
