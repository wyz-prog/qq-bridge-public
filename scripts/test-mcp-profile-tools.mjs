// mcp-snowluma-tools-profile 的直测（2026-12-15 第六刀搬出的「账号资料 / QQ 空间 / 表情」13 个工具）。
// 两个层面：① 注册面（13 个名字、顺序、关键参数）；② 唯一有分支的辅助函数 resolveAvatarFile 的归一化行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { registerProfileTools, resolveAvatarFile } from '../src/mcp/mcp-snowluma-tools-profile.mjs';

function harness() {
  const tools = [];
  registerProfileTools({ tool: (...args) => tools.push(args) });
  return tools;
}

const EXPECT = [
  'qq_set_avatar',
  'qq_set_signature',
  'qq_set_nickname',
  'qq_set_gender',
  'qq_post_qzone',
  'qq_get_qzone_feeds',
  'qq_get_my_qzone',
  'qq_like_qzone',
  'qq_comment_qzone',
  'qq_delete_qzone',
  'qq_send_profile_like',
  'qq_handle_friend_request',
  'qq_search_face',
];

test('注册 13 个工具，名字与顺序都不变', () => {
  assert.deepEqual(harness().map((t) => t[0]), EXPECT);
});

test('每个工具都带描述、参数表和 handler', () => {
  for (const [name, desc, shape, handler] of harness()) {
    assert.ok(desc && desc.length > 6, `${name} 缺描述`);
    assert.equal(typeof shape, 'object', `${name} 参数表不是对象`);
    assert.equal(typeof handler, 'function', `${name} 缺 handler`);
  }
});

test('qq_set_gender 只收 0/1/2；qq_search_face 带 key/token 可选（走 socialV2 校验）', () => {
  const tools = harness();
  const gender = tools.find((t) => t[0] === 'qq_set_gender')[2];
  for (const v of [0, 1, 2]) assert.equal(gender.sex.parse(v), v);
  assert.throws(() => gender.sex.parse(3));

  const face = tools.find((t) => t[0] === 'qq_search_face')[2];
  assert.deepEqual(Object.keys(face).sort(), ['count', 'key', 'query', 'token']);
});

test('resolveAvatarFile：直链 / file:// / base64:// 原样透传，不读盘', async () => {
  for (const s of ['https://a/b.png', 'http://a/b.jpg', 'file:///D:/x.png', 'base64://AAAA']) {
    assert.equal(await resolveAvatarFile(s), s);
  }
});

test('resolveAvatarFile：空值、非图片扩展名、不存在的文件都要报错', async () => {
  await assert.rejects(() => resolveAvatarFile(''), /图片来源为空/);
  await assert.rejects(() => resolveAvatarFile('D:/tmp/note.txt'), /不是支持的图片格式/);
  await assert.rejects(() => resolveAvatarFile('D:/tmp/不存在的图.png'), /图片文件不存在/);
});

test('resolveAvatarFile：本机图片读成 base64://，~ 能展开到家目录', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const out = await resolveAvatarFile(file);
  assert.ok(out.startsWith('base64://'));
  assert.equal(Buffer.from(out.slice(9), 'base64').length, 4);

  // ~ 展开：把家目录下的相对路径写法喂进去，路径不存在时报的错里应含家目录
  await assert.rejects(() => resolveAvatarFile('~/.no-such-avatar-x9.png'), (e) => e.message.includes(os.homedir()));
  fs.rmSync(dir, { recursive: true, force: true });
});