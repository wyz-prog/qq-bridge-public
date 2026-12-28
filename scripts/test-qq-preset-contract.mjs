// reserved2 提示词与插件边界的静态契约；不调用模型，不向 QQ 发送消息。
// 这些检查只能防止关键协议/能力被误删，不能证明聊天质量无损。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import yaml from 'js-yaml';

const preset = yaml.load(fs.readFileSync(
  new URL('../dsh/agent-presets/qq-chat-v2/agent.cordis.yml', import.meta.url), 'utf8',
));
const persona = preset.find((row) => row.id === 'persona');
const prefix = persona?.config?.prefix ?? '';

test('reserved2 YAML resolves to the expected persona and template variables', () => {
  assert.equal(persona?.name, '@deepseek-ai/dsh-persona');
  assert.match(prefix, /\{\{model\}\}/);
  // DSH 0.2.1 起 agent loop 只注册 provider / model 两个提示词变量（0.2.0 还有 cwd），
  // 未知变量会让 system prompt 装配直接抛错 ⇒ 每回合 error、模型一次都不跑。
  // 这里钉住「只用已注册变量」，而不只是「有 {{model}}」。
  const used = [...JSON.stringify(persona.config).matchAll(/\{\{([a-z][a-z0-9_]*)\}\}/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].filter((v) => !['provider', 'model'].includes(v)), []);
  assert.equal(Object.hasOwn(persona.config, 'text'), false);
});

test('local/admin tool restrictions and existing compaction budgets stay intact', () => {
  assert.deepEqual(preset.map((row) => row.id), [
    'persona', 'tool-web', 'tool-ask-user', 'tool-todo', 'qq-tool-restrict', 'compaction',
  ]);
  assert.deepEqual(preset.find((row) => row.id === 'tool-web').config, { search: false, fetch: false });
  assert.equal(preset.find((row) => row.id === 'qq-tool-restrict').name, './qq-tool-restrict.mjs');
  const compaction = preset.find((row) => row.id === 'compaction');
  assert.deepEqual(compaction.isolate, { compaction: true, toolResultPruner: true });
  // 2026-12-28：期望值从 50000/45000/2000 改成 8192/4096/1024。
  // 4c7a72d1 已把三个 preset 的剪枝阈值改成 8192/4096/1024 入库（test-agent-preset-patches 第 6 节也钉的是这组数），
  // 只有这条契约测试没跟着改，于是「yml 是对的、测试是旧的」被误读成「别的会话误改了 preset」。
  assert.deepEqual(compaction.config.find((row) => row.id === 'tool-result-pruner').config, {
    thresholdChars: 8192, headChars: 4096, tailChars: 1024,
  });
  for (const text of ['你没有本地工具', '群友没有管理权限', 'API 令牌', '角色由桥接注入']) {
    assert.ok(prefix.includes(text), `missing safety rule: ${text}`);
  }
});

test('snapshots are optional, partial snapshots require reading, and watermarks are not message IDs', () => {
  assert.match(prefix, /可能附带【本次消息快照】/);
  assert.match(prefix, /partial=true[^。]*继续读取/);
  assert.match(prefix, /readThroughSeq 是桥接本地的 seq，不是 QQ messageId/);
  assert.match(prefix, /没有水位[^。]*省略 throughSeq/);
  assert.match(prefix, /首次进入会话、角色变化[^。]*qq_get_prompt/);
});

test('one closing action can acknowledge the read watermark after the full observation', () => {
  assert.match(prefix, /qq_mark_read\(throughSeq=/);
  assert.match(prefix, /qq_set_wake_config\(config=[^)]*throughSeq=/);
  assert.match(prefix, /不需先 mark_read/);
  // 2026-11-04 校准：这四条断言写于 10-28，钉的是当时的措辞；源在 11-01 21:59 重写了
  // 等待/收尾整段（见 agent.cordis.yml 的【等、回与沉睡前观察】），旧字面量已不存在。
  // 语义覆盖不变，只是跟着源的新表述走：
  assert.match(prefix, /qq_wait_for_messages\(purpose="messages", timeoutMs=60000~120000/); // 长等待仍然存在（旧：timeoutMs=90000）
  assert.match(prefix, /短静默不算沉睡前观察/); // 旧：短等待不能代替
  assert.match(prefix, /每次 wait 的 hint 会直接写当前进度和还差多久/); // 旧：preSleepWaitRemainingMs 继续等待
  assert.match(prefix, /【回复后】[^\n]*不要立刻结束/); // 旧：若你参与回复…重新观察
});

test('pre-reply quiet checks, waiting for replies and pre-sleep observation have distinct instructions', () => {
  assert.match(prefix, /先理解并处理当前消息/);
  assert.match(prefix, /【首答前】[^\n]*qq_wait_for_messages\(purpose="reply", quietMs=10000\)/);
  assert.match(prefix, /读取和思考花掉的时间也算，已安静足够就立即返回/);
  assert.match(prefix, /不要再重开一次普通长等待/);
  assert.match(prefix, /预算到但 quiet=false 不等于对方说完/);
  assert.match(prefix, /【等下文】[^\n]*purpose="messages", timeoutMs=60000~120000/);
  assert.match(prefix, /【回复后】[^\n]*qq_wait_for_messages\(purpose="messages"\)/);
  assert.match(prefix, /短静默不算沉睡前观察/);
  // 旧断言「90 秒观察不是回复的前置条件」同理：源改成正面表述「被点名提问可先回一句再等补充」。
  assert.match(prefix, /被点名提问可先回一句再等补充/);
  assert.match(prefix, /每次 wait 的 hint 会直接写当前进度和还差多久/);
});

test('social autonomy and visual, forwarding, sticker and web capabilities remain described', () => {
  for (const text of [
    '【反 AI 味：你不是有求必应的】', '【保持主体性】', '【学习群友策略】',
    '【不要当群管家/主持人】',
    // 2026-12-24 体检：条数/字数/断句这些「把她钉成一种说法」的硬指标已清掉，
    // 只钉仍在的机制（数组分条 + 说话方式归她自己）与新加的自我校准通道。
    '【怎么开口是你自己的事】', '用 qq_send_message 传数组分条', '没有条数上限', '用 qq_learn 记一条',
    // 2026-12-23 修（CI 在 Linux 上红）：原先把「已下线二代工具」也钉在这里，
    // 59a634fd 按对账闸把 5 个开关已 false 的工具指引摘掉后，这条断言必然红——
    // 又是「测试钉住过时事实、反过来阻止修正」的老毛病（和下面语音那条同源）。
    // 现在只钉现役：合并转发钉「以快照/media 为准、别编」这一层语义，不再钉工具名。
    '不会自动发送到 QQ', 'qq_get_message_images', '没有单独的嵌套转发查看工具', '别凭印象编转发内容',
    'qq_send_poke', 'qq_list_stickers', 'qq_send_sticker',
    'qq_collect_sticker', 'qq_send_meme', 'qq_get_self_image',
    // 语音：2026-11-14 前这里钉的是「管理员还没准备好语音库 / 默认是关闭的」，
    // 而 config.json 里 voice.enabled=true、tts 完整实装（五情绪档）——测试钉住了过时事实，
    // 反过来阻止修正。现在钉「能力确实被描述」这一层，不再钉开关状态。
    'qq_speak', 'qq_send_voice', 'qq_list_voices', 'verified=true 才算真发出去了', '偶尔一条，别连着发',
    // 2026-11-14 补齐的可发现性：注册了但文案一字未提的工具，每一个都在这里钉一行，
    // 防止以后删文案时又把「她不知道自己能」这件事悄悄带回来。
    'qq_generate_gif', 'qq_get_message_video_frames', 'qq_make_meme', 'qq_fetch_meme',
    // 2026-12-23：qq_get_mute_status 同样是开关已 false 的下线二代工具（59a634fd 一并摘除），
    // 现役对应语义是「出站被拒就如实说明，别当成工具坏了」。
    'qq_sticker_note', 'qq_search_face', 'qq_learn_recall',
    'qq_set_avatar', 'qq_notify_window',
    'mcp__web-search-safe__web_search', 'mcp__web-search-safe__web_fetch',
  ]) assert.ok(prefix.includes(text), `missing capability or voice rule: ${text}`);
});

test('autonomy limits and the observation escape hatch stay described', () => {
  // These rules were previously unguarded: deleting any of them left every test green.
  for (const text of [
    // 沉睡前观察唯一的逃生口：明确结束语可以跳过 5 分钟等待。
    '除非对方明说“不聊了/晚安/下了/拜拜”，否则别提前收尾',
    // [SILENT] 是桥接的退出标记，误用会静默吞掉回复。
    '不要用 [SILENT]',
    // 记忆面
    '【记忆卫生】', 'qq_memory_append', 'qq_memory_query', 'qq_memory_remove', 'qq_memory_clear',
    // 黑话面
    'qq_slang_query', 'qq_slang_submit', '不重复提交',
    // 频率上限
    '普通闲聊别刷屏，别总用同一张', '别刷屏', '一张一条，配字先用 qq_send_message 单独发', '不要频繁拍',
    // 会话令牌是硬前置，漏传会被拒绝。
    '作为 token 参数传入',
    // 指定成员唤醒
    'triggers.speakerIds', '不凭记忆乱填',
  ]) assert.ok(prefix.includes(text), `missing rule: ${text}`);
});

console.log(`reserved2 persona prefix: ${prefix.length} characters (not a model-token estimate)`);
