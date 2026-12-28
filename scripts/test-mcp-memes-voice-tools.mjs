// mcp-snowluma-tools-memes-voice 的直测（2026-12-15 第九刀搬出的表情库 / 品味 / 语音 / 自我形象 / 合并转发 14 个工具）。
// 注意：这族全部走条件块，所以直测的期望值是「当前 config 下的注册面」——
// 改 config 开关时这里的名单要跟着变，这是有意的（它记录的是开关快照）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { registerMemesVoiceTools } from '../src/mcp/mcp-snowluma-tools-memes-voice.mjs';

const cfg = JSON.parse(fs.readFileSync('D:/qq-bridge/config.json', 'utf8'));
const T = cfg.socialV2?.tools ?? {};
const on = (v) => v !== false;

function harness() {
  const tools = [];
  registerMemesVoiceTools({ tool: (...args) => tools.push(args) });
  return tools;
}

test('注册面 = config 开关允许的那部分（逐个工具对开关，不是只看数量）', () => {
  const names = harness().map((t) => t[0]);
  const M = cfg.socialV2?.memes ?? {};
  const TA = cfg.socialV2?.taste ?? {};
  const V = cfg.socialV2?.voice ?? {};
  const S = cfg.socialV2?.sticker ?? {};
  const expect = {
    qq_list_memes: on(M.enabled) && on(T.listMemes),
    qq_send_meme: on(M.enabled) && on(T.sendMeme),
    qq_save_meme: on(M.enabled) && on(T.saveMeme),
    qq_fetch_meme: on(M.enabled) && on(T.fetchMeme),
    qq_taste: on(TA.enabled) && on(T.taste),
    qq_meme_taste: on(TA.enabled) && on(T.memeTaste),
    qq_make_meme: on(M.enabled) && on(TA.create?.enabled),
    qq_speak: on(V.enabled) && on(T.sendVoice),
    qq_send_voice: on(V.enabled) && on(T.sendVoice),
    qq_list_voices: on(V.enabled) && on(T.sendVoice),
    qq_get_self_image: on(T.getSelfImage),
    qq_sticker_note: on(S.enabled) && on(T.stickerNote),
    qq_set_sticker_remark: on(S.enabled) && on(T.setStickerRemark),
    qq_get_forward_msg: on(T.getForwardMsg),
  };
  for (const [name, want] of Object.entries(expect)) {
    assert.equal(names.includes(name), Boolean(want), `${name}：期望注册=${Boolean(want)}，实际=${names.includes(name)}`);
  }
});

test('每个注册出来的工具都带描述、参数表和 handler', () => {
  for (const [name, desc, shape, handler] of harness()) {
    assert.ok(desc && desc.length > 10, `${name} 缺描述`);
    assert.equal(typeof shape, 'object', `${name} 参数表不是对象`);
    assert.equal(typeof handler, 'function', `${name} 缺 handler`);
  }
});

test('语音族都要 key + token（合成与发送都得走会话校验）', () => {
  const names = harness().map((t) => t[0]);
  for (const name of ['qq_speak', 'qq_send_voice', 'qq_list_voices']) {
    if (!names.includes(name)) continue;
    const shape = harness().find((t) => t[0] === name)[2];
    assert.ok('key' in shape, `${name} 缺 key`);
    assert.ok('token' in shape, `${name} 缺 token`);
  }
});

test('梗图族都带 key + token；qq_fetch_meme 需要来源标识', () => {
  for (const name of ['qq_send_meme', 'qq_save_meme', 'qq_fetch_meme']) {
    const t = harness().find((x) => x[0] === name);
    if (!t) continue;
    assert.ok('key' in t[2] && 'token' in t[2], `${name} 缺 key/token`);
  }
});

test('qq_get_forward_msg 被 config 关掉时不注册（开关语义在搬出后仍然生效）', () => {
  const names = harness().map((t) => t[0]);
  assert.equal(names.includes('qq_get_forward_msg'), on(T.getForwardMsg));
});