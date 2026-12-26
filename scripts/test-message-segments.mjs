// message-segments.js 的行为证明（第二十四刀）。
//
// 这四个符号原来埋在 bridge.js 里，只能靠起整个 bot 才能碰到；搬出来后每个判据都要有断言。
// 重点守三类错：
// ① 入站段类型漏一个 → 模型看到 `[undefined]`，等于这条消息没读；
// ② 语音/引用的降级链断掉 → 转写失败或引用解析失败时整条消息抛错；
// ③ 表情表所有权搬走后 get/set 没接对 → 表情全退化成 `[QQ表情#14·无图]`。
import assert from 'node:assert/strict';
import {
  segmentsToText, sanitizeMediaSummary, extractMediaFromSegments, getFaceTable, setFaceTable,
} from '../src/message-segments.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { pass++; const r = fn(); if (r && typeof r.then === 'function') throw new Error('测试函数不能返回 Promise'); console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

const FACE_TABLE = {
  faces: [{ id: '14', name: '微笑' }],
  byId: new Map([['14', { id: '14', name: '微笑' }]]),
  byName: new Map([['微笑', '14']]),
  aliases: new Map(),
  loadedAt: 1,
  source: 'test',
};

(async () => {
  console.log('【segmentsToText：入站段渲染】');
  await ta('null → 空串', async () => assert.equal(await segmentsToText(null), ''));
  await ta('字符串入参直接 trim', async () => assert.equal(await segmentsToText('  你好  '), '你好'));
  await ta('text 段拼接', async () => assert.equal(
    await segmentsToText([{ type: 'text', data: { text: 'a' } }, { type: 'text', data: { text: 'b' } }]), 'ab'));
  await ta('@全体成员', async () => assert.equal(await segmentsToText([{ type: 'at', data: { qq: 'all' } }]), '@全体成员'));
  await ta('@ 能解析出群名片就用名字', async () => assert.equal(
    await segmentsToText([{ type: 'at', data: { qq: '10001' } }], { resolveAtName: async () => '阿伟' }), '@阿伟'));
  await ta('@ 解析抛错回退 QQ 号（不能断消息）', async () => assert.equal(
    await segmentsToText([{ type: 'at', data: { qq: '10001' } }], { resolveAtName: async () => { throw new Error('x'); } }), '@10001'));
  await ta('@ 未注入解析器时直接用 QQ 号', async () => assert.equal(
    await segmentsToText([{ type: 'at', data: { qq: '10001' } }]), '@10001'));
  await ta('face 段能翻成表情名', async () => {
    setFaceTable(FACE_TABLE);
    assert.equal(await segmentsToText([{ type: 'face', data: { id: '14' } }]), '[QQ表情:微笑]');
    setFaceTable(null); // 不覆盖，保持上一步
  });
  await ta('face 段查不到表时给出可读占位', async () => {
    setFaceTable({ faces: [], byId: new Map(), byName: new Map(), aliases: new Map() });
    assert.equal(await segmentsToText([{ type: 'face', data: { id: '14' } }]), '[QQ表情#14·无图]');
  });
  // 2026-12-15：入站文案统一成「[表情包:名字]」，与 QQ 自带表情的「[QQ表情:名字]」区分开
  //（否则她会把「对方发了个表情包」理解成「用了 QQ 表情」或「戳了我一下」）。
  // 这两条断言跟随新契约，别退回旧的「[表情:…]」。
  await ta('mface 带 summary', async () => assert.equal(
    await segmentsToText([{ type: 'mface', data: { summary: '猫猫' } }]), '[表情包:猫猫]'));
  await ta('mface 无 summary', async () => assert.equal(await segmentsToText([{ type: 'mface', data: {} }]), '[表情包]'));
  await ta('image / video 是占位符', async () => assert.equal(
    await segmentsToText([{ type: 'image' }, { type: 'video' }]), '[图片][视频]'));
  await ta('file 带文件名', async () => assert.equal(
    await segmentsToText([{ type: 'file', data: { name: '报告.pdf' } }]), '[文件报告.pdf]'));
  await ta('json 卡片', async () => assert.equal(await segmentsToText([{ type: 'json' }]), '[卡片消息]'));
  await ta('markdown 优先读 text', async () => assert.equal(
    await segmentsToText([{ type: 'markdown', data: { text: 'T', content: 'C' } }]), 'T'));
  await ta('markdown 回退 content（SnowLuma 旧版只发 content）', async () => assert.equal(
    await segmentsToText([{ type: 'markdown', data: { content: 'C' } }]), 'C'));
  await ta('forward 带 id', async () => assert.match(
    await segmentsToText([{ type: 'forward', data: { id: 'abc' } }]), /^\[转发消息 id=abc\]$/));
  await ta('forward 无 id 也不崩', async () => assert.equal(
    await segmentsToText([{ type: 'forward', data: {} }]), '[转发消息]'));
  await ta('未知段类型降级成方括号占位', async () => assert.equal(
    await segmentsToText([{ type: 'weird' }]), '[weird]'));
  await ta('null 段类型', async () => assert.equal(await segmentsToText([{}]), '[未知]'));
  await ta('record 未注入通道 → [语音]', async () => assert.equal(
    await segmentsToText([{ type: 'record', data: { file: 'a.silk' } }]), '[语音]'));
  await ta('reply 默认关闭时不渲染引用', async () => assert.equal(
    await segmentsToText([{ type: 'reply', data: { id: '1' } }, { type: 'text', data: { text: '正文' } }], { includeReply: false }), '正文'));
  await ta('reply 未注入解析器 → [引用消息]', async () => assert.equal(
    await segmentsToText([{ type: 'reply', data: { id: '1' } }]), '[引用消息]'));
  await ta('reply 自己说的话标「我方」', async () => {
    const out = await segmentsToText([{ type: 'reply', data: { id: '1' } }], {
      resolveReply: async () => ({ isSelf: true, sender: '小吉', text: '刚说的', time: Date.now() }),
    });
    assert.match(out, /我方·小吉/);
    assert.match(out, /刚说的/);
  });
  await ta('reply 别人的话标「对方·名字」', async () => {
    const out = await segmentsToText([{ type: 'reply', data: { id: '1' } }], {
      resolveReply: async () => ({ isSelf: false, sender: '阿伟', text: '在吗', time: Date.now() }),
    });
    assert.match(out, /对方·阿伟/);
  });
  await ta('reply 只有发送者、没有正文时仍渲染（只要 sender 或 text 有一个就要给出引用）', async () => {
    const out = await segmentsToText([{ type: 'reply', data: { id: '1' } }], {
      resolveReply: async () => ({ isSelf: false, sender: '阿伟', text: '' }),
    });
    assert.match(out, /对方·阿伟/);
  });
  await ta('reply 解析抛错不断消息', async () => assert.equal(
    await segmentsToText([{ type: 'reply', data: { id: '1' } }], { resolveReply: async () => { throw new Error('boom'); } }), '[引用消息]'));
  await ta('整体结果 trim 掉首尾空白', async () => assert.equal(
    await segmentsToText([{ type: 'text', data: { text: '  x  ' } }]), 'x'));

  console.log('【sanitizeMediaSummary：摘要进上下文前的清洗】');
  t('换行与控制字符压成空格', () => assert.equal(sanitizeMediaSummary('a\nb\u0001c'), 'a b c'));
  t('普通空格原样保留（只压控制字符，不吞正文空格）', () => assert.equal(sanitizeMediaSummary('a    b'), 'a    b'));
  t('默认限长 60', () => assert.equal(sanitizeMediaSummary('x'.repeat(200)).length, 60));
  t('自定义限长', () => assert.equal(sanitizeMediaSummary('x'.repeat(200), 10).length, 10));
  t('null → 空串', () => assert.equal(sanitizeMediaSummary(null), ''));
  t('全空白 → 空串', () => assert.equal(sanitizeMediaSummary('   '), ''));

  console.log('【extractMediaFromSegments：媒体定位信息】');
  t('null → 空数组', () => assert.deepEqual(extractMediaFromSegments(null), []));
  t('image 段读 snake_case 的 sub_type', () => assert.deepEqual(
    extractMediaFromSegments([{ type: 'image', data: { file: 'a.jpg', url: 'http://x', sub_type: '1' } }]),
    [{ kind: 'image', file: 'a.jpg', url: 'http://x', subType: '1', summary: '', emojiId: '', emojiPackageId: '', emojiKey: '' }]));
  t('image 段读 camelCase 的 subType', () => assert.equal(
    extractMediaFromSegments([{ type: 'image', data: { subType: '2' } }])[0].subType, '2'));
  t('emoji 字段 snake_case', () => {
    const m = extractMediaFromSegments([{ type: 'image', data: { emoji_id: 'e1', emoji_package_id: 'p1', key: 'k1' } }])[0];
    assert.deepEqual([m.emojiId, m.emojiPackageId, m.emojiKey], ['e1', 'p1', 'k1']);
  });
  t('emoji 字段 camelCase', () => {
    const m = extractMediaFromSegments([{ type: 'image', data: { emojiId: 'e2', emojiPackageId: 'p2' } }])[0];
    assert.deepEqual([m.emojiId, m.emojiPackageId], ['e2', 'p2']);
  });
  t('mface 记成 sticker', () => assert.equal(
    extractMediaFromSegments([{ type: 'mface', data: { url: 'u' } }])[0].kind, 'sticker'));
  t('face 段带 faceId', () => assert.deepEqual(
    extractMediaFromSegments([{ type: 'face', data: { id: '14' } }])[0], { kind: 'face', faceId: '14', url: '', summary: '' }));
  t('非对象项被跳过', () => assert.deepEqual(extractMediaFromSegments([null, 'x', 5]), []));
  t('summary 走 sanitize（换行不留）', () => assert.equal(
    extractMediaFromSegments([{ type: 'face', data: { id: '1', summary: 'a\nb' } }])[0].summary, 'a b'));

  console.log('【faceTable：所有权在模块内，外部只经 get/set】');
  t('默认拿到的是空表', () => assert.equal(Array.isArray(getFaceTable().faces), true));
  t('set 之后 get 返回同一引用', () => {
    setFaceTable(FACE_TABLE);
    assert.equal(getFaceTable(), FACE_TABLE);
  });
  t('set(null) 不会把表清空（防止异步加载失败时丢表）', () => {
    setFaceTable(FACE_TABLE);
    setFaceTable(null);
    assert.equal(getFaceTable(), FACE_TABLE);
  });

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  if (fail) process.exit(1);
})();