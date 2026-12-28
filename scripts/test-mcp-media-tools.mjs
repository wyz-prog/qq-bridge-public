// mcp-snowluma-tools-media 的直测（2026-12-15 第八刀搬出的图片 / 视频帧 / 收藏表情 / 生图 12 个工具）。
// 这族和前面几刀不同：每个工具都包在条件块 if (cfg.socialV2?.tools?.xxx !== false) 里，
// 所以直测跑的是**当前 config 下**的注册面——换配置时这里的期望值也要跟着变，这是有意的：
// 它记录的是「开关全开时该注册哪些」。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registerMediaTools } from '../src/mcp/mcp-snowluma-tools-media.mjs';

function harness() {
  const tools = [];
  registerMediaTools({ tool: (...args) => tools.push(args) });
  return tools;
}

const EXPECT = [
  'qq_get_message_images',
  'qq_image_scan',
  'qq_image_crop',
  'qq_get_message_video_frames',
  'qq_list_stickers',
  'qq_get_sticker_image',
  'qq_send_sticker',
  'qq_collect_sticker',
  'qq_generate_image',
  'qq_generate_gif',
  'qq_get_gif_job',
  'qq_send_image',
];

test('当前 config（媒体族全开）下注册 12 个工具，顺序与源码一致', () => {
  assert.deepEqual(harness().map((t) => t[0]), EXPECT);
});

test('每个工具都带描述、参数表和 handler', () => {
  for (const [name, desc, shape, handler] of harness()) {
    assert.ok(desc && desc.length > 10, `${name} 缺描述`);
    assert.equal(typeof shape, 'object', `${name} 参数表不是对象`);
    assert.equal(typeof handler, 'function', `${name} 缺 handler`);
  }
});

test('收发类工具都要 key + token；只读工具可以不带（走一代模式）', () => {
  for (const name of ['qq_send_sticker', 'qq_send_image', 'qq_generate_image', 'qq_collect_sticker']) {
    const shape = harness().find((t) => t[0] === name)[2];
    assert.ok('key' in shape, `${name} 缺 key`);
    assert.ok('token' in shape, `${name} 缺 token`);
  }
  const images = harness().find((t) => t[0] === 'qq_get_message_images')[2];
  assert.deepEqual(Object.keys(images).sort(), ['key', 'messageId', 'token']);
});

test('qq_image_crop 的 zoom 只收数字，1~4 的上限写在描述里（schema 不夹）', () => {
  const [, desc, shape] = harness().find((t) => t[0] === 'qq_image_crop');
  assert.equal(shape.zoom.parse(2), 2);
  assert.throws(() => shape.zoom.parse('abc'));
  assert.match(desc, /zoom 给 2\s*[~-]\s*4/, '描述里应写明放大倍数范围，模型才知道边界');
});

test('qq_send_image 的 replyToMessageId 用 coerce.string 收负 id', () => {
  const send = harness().find((t) => t[0] === 'qq_send_image')[2];
  assert.equal(send.replyToMessageId.parse(-123), '-123');
});