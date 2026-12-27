#!/usr/bin/env node
// 共享日记隐私闸 / 去重 / 渲染 / 微信采集 / 多帧解码 回归测试（不碰真实数据，纯函数回放）。
// 跑法：node scripts/test-shared-journal-privacy.mjs
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
    collectQQ, parseHomeRows, renderJournalSection,
    isChatWorthy, dedupKey, cleanText, isOwnerStateGuess,
    parseWechatRows, wechatOwnerDmSessions, wechatOwnerChatIds, encodeSessionDir,
    WECHAT_MAX_AGE_MS, isSyncBadLine, SYNC_BAD_PREFIXES,
} from './shared-journal.mjs';
import { decodeZstdFrames, frameOffsets } from './zstd-frames.mjs';

const T = Date.parse('2026-11-12T00:00:00+08:00');
const OWNER = '<qq-id>';
let pass = 0;
let total = 0;
const t = (name, fn) => {
    total++;
    try { fn(); console.log(`PASS  ${name}`); pass++; }
    catch (e) { console.log(`FAIL  ${name}: ${e.message}`); process.exitCode = 1; }
};

const state = {
    conversations: {
        'group:<group-id>': {
            recentMessages: [{ at: T, isSelf: false, sender: '肥鱼', text: '群里的私话不许外传' }],
        },
        'private:<qq-id>': {
            recentMessages: [{ at: T, isSelf: false, sender: '大叔', text: '老大感冒了记得问他' }],
        },
        [`private:${OWNER}`]: {
            recentMessages: [
                { at: T, isSelf: false, sender: '老大', text: '今晚给你修通道' },
                { at: T + 1000, isSelf: true, sender: '我', text: '好，我等着' },
                { at: T + 2000, isSelf: true, sender: '我', text: '好，我等着' },
                { at: T + 3000, isSelf: true, sender: '我', text: '⚠️ 额度用尽，已自动切到 hfapi' },
                { at: T + 4000, isSelf: true, sender: '我', text: '日记写好了：[x](</home/user/.dsh/a.md' },
                { at: T + 5000, isSelf: true, sender: '我', text: 'https://example.com/foo' },
                { at: T + 6000, isSelf: true, sender: '我', text: '{"a":1}' },
                { at: T + 7000, isSelf: true, sender: '我', text: '请把 max_tokens 调到 512 以上，或改用非思考型模型' },
            ],
        },
    },
};

const homeRows = [
    { occurredAt: '2026-11-09T15:24:49.227Z', body: JSON.stringify({ role: 'user', content: '你和qq里的你，你觉得是同一个你不', occurredAt: '2026-11-09T15:24:49.227Z' }) },
    { occurredAt: '2026-11-09T15:24:56.923Z', body: JSON.stringify({ role: 'assistant', content: '不是。像一个人有两只手，各干各的，脑子不连。', occurredAt: '2026-11-09T15:24:56.923Z' }) },
    { occurredAt: '2026-11-11T12:35:00.000Z', body: JSON.stringify({ role: 'assistant', content: '今天翻完了。日记写好了：[2026-11-11](</home/user/.dsh/worlds/default/diary/2026-11-11.md', occurredAt: '2026-11-11T12:35:00.000Z' }) },
];

// 微信侧测试语料：两个 dm（一个 owner、一个陌生人）+ 一个群聊，外加系统注入与推理块。
const wxChannels = {
    channels: { weixin_x: { config: { allowedUserId: 'owner@im.wechat' } } },
    allowlist: { weixin_x: ['owner@im.wechat'] },
};
const wxSessions = {
    a: { kind: 'dm', chatId: 'owner@im.wechat', sessionId: 'im:weixin_x:dm:1:owner@im.wechat' },
    b: { kind: 'group', chatId: 'group-1', sessionId: 'im:weixin_x:group:1' },
    c: { kind: 'dm', chatId: 'stranger@im.wechat', sessionId: 'im:weixin_x:dm:2:stranger@im.wechat' },
};
const wxRows = [
    { type: 'user/message', time: T - 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '微信这边也修好了吗' }] } },
    { type: 'assistant/message', time: T - 500, data: { message: { content: [
        { type: 'text', text: '修好了，我这边也看得见家里的事' },
        { type: 'reasoning', text: '内部思考绝不能进日记' },
    ] } } },
    { type: 'user/message', time: T - 400, data: { source: { kind: 'dsh-mnemon', form: 'recall' }, content: [{ type: 'text', text: 'MNEMON RUNTIME MEMORY SNAPSHOT' }] } },
    { type: 'user/message', time: T - 300, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Instructions from: AGENTS.md ' + '人设正文'.repeat(80) }] } },
    { type: 'tool/call', time: T - 200, data: { name: 'read_file', arguments: {} } },
    { type: 'user/message', time: T - 100, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'https://example.com/foo' }] } },
    { type: 'user/message', time: T - (40 * 86400000), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '四十天前的旧事' }] } },
];

const qq = collectQQ(OWNER, state);
const home = parseHomeRows(homeRows);
const wx = parseWechatRows(wxRows, { now: T });
const all = [...qq, ...home, ...wx];

t('群聊一条都不进（20261102 泄露反例）', () => {
    assert.equal(qq.filter((e) => e.key?.startsWith('group:')).length, 0);
    assert.ok(!all.some((e) => String(e.text).includes('群里的私话')));
});

t('非 owner 私聊一条都不进（20261109 串台反例）', () => {
    assert.equal(qq.filter((e) => e.key === 'private:<qq-id>').length, 0);
    assert.ok(!all.some((e) => String(e.text).includes('老大感冒')));
});

t('owner 私聊正常进，who 用 self/partner 不用「你/我」', () => {
    assert.ok(qq.some((e) => e.text === '今晚给你修通道' && e.who === 'partner'));
    assert.ok(qq.some((e) => e.text === '好，我等着' && e.who === 'self'));
});

t('系统播报 / 路径 / URL / JSON / 模型参数回显全被过滤', () => {
    for (const s of [
        '⚠️ 额度用尽，已自动切到 hfapi', '日记写好了：[x](</home/user/.dsh/a.md',
        'https://example.com/foo', '{"a":1}',
        '请把 max_tokens 调到 512 以上，或改用非思考型模型',
    ]) {
        assert.equal(isChatWorthy(s), false, `应过滤: ${s}`);
    }
    assert.equal(isChatWorthy('今晚给你修通道'), true);
});

t('自述鱼身的调情话不进日记（2026-11-30 外形认知污染），正常玩梗照留', () => {
    for (const s of [
        '打住。我下半截是鱼尾，没布料给你脱，摸到的全是滑的。',
        '上面也没有，一身蓝皮，扣子扣到脖子，你解不开。',
        '我下半截是鱼尾',
    ]) {
        assert.equal(isChatWorthy(s), false, `应过滤自述鱼身: ${s}`);
    }
    for (const s of [
        '倒把鱼尾巴画出来了',
        '我就发了条鲸鱼尾巴，你倒先急着撇清，越描越黑',
        '那让我捏捏鱼尾巴',
        '鲸鱼娘啊，蓝白长发、女仆裙，我不是水里的鱼',
    ]) {
        assert.equal(isChatWorthy(s), true, `不应误伤正常玩梗/正面示范: ${s}`);
    }
});

t('家侧归档里的路径输出被过滤，正常对话留下', () => {
    assert.equal(home.length, 2);
    assert.ok(home.some((e) => e.text.includes('两只手')));
});

t('同会话 + 同 who + 同句 + 5 分钟窗只留一条', () => {
    const dup = qq.filter((e) => e.text === '好，我等着');
    assert.equal(dup.length, 2); // 采集层保留原始事实
    assert.equal(new Set(dup.map(dedupKey)).size, 1); // 落盘层去重
});

t('每条摘要不超过 80 字', () => {
    assert.ok(all.every((e) => cleanText(e.text).length <= 80));
});

t('渲染跨窗口可见（家 + QQ + 微信同时出现）', () => {
    const s = renderJournalSection(all, T);
    assert.ok(s.includes('[家·'), '缺家侧');
    assert.ok(s.includes('[QQ·'), '缺 QQ 侧');
    assert.ok(s.includes('[微信·'), '缺微信侧');
    assert.ok(s.includes('今晚给你修通道'));
    assert.ok(s.includes('两只手'));
    assert.ok(s.includes('修好了，我这边也看得见家里的事'));
});

t('渲染不含群聊 / 非 owner 内容，且不用「你：」标签', () => {
    const s = renderJournalSection(all, T);
    assert.ok(!s.includes('群里的私话'));
    assert.ok(!s.includes('老大感冒'));
    assert.ok(!s.includes('你：'));
    assert.ok(s.includes('我方') || s.includes('老大'));
});

// 2026-12-27：旧标记必须是绝对日期，不能带「N天前」。
// 带相对天数时渲染结果每天都变一天，sync-identity-core 的「期望==目标」永远不成立，
// 三处关系摘要天天 DRIFT、一次也写不进去（12-26 23:16 之后就没更新过）。
t('旧标记是绝对日期：不含「N天前/N小时前」，且同一输入隔天渲染不变', () => {
    const long = 40 * 24 * 60 * 60_000;
    const entries = [{ who: 'self', text: '很早的一件事', ts: T - long, source: 'qq' }];
    const today = renderJournalSection(entries, T);
    assert.match(today, /·旧\(\d{2}-\d{2}\)/, '旧标记应是 MM-DD：' + today);
    assert.ok(!/\d+\s*(天|小时|分钟)前/.test(today), '不该出现相对时间：' + today);
    assert.equal(renderJournalSection(entries, T + 24 * 60 * 60_000), today, '隔一天渲染应一字不差（幂等）');
});

// 2026-12-27 审查提出：ADOPT_PENDING 没登记进 syncBad 白名单，心跳会只剩 syncOk:false + 空 syncBad。
// 审查 11d6c89 建议：状态词别再手写一份——从 shared-journal.mjs 导入 SYNC_BAD_PREFIXES 直接遍历，
// 这样以后白名单新增状态词时这条用例自动跟着覆盖，不会出现「代码加了、测试没加」的漏网。
// 审查 1e21271 补充（对）：只遍历实现导出的常量等于用实现验实现，白名单一旦漏词测试也跟着漏。
// 所以两头都要：已知必须的 10 个词写成字面量逐个断言（防漏词），再遍历全部（防新增未覆盖）。
t('syncBad 认得出每一种同步异常状态（含 ADOPT_PENDING）', () => {
    const KNOWN_BAD = [
        'BOTH_CHANGED', 'LOCAL_EDIT', 'DRIFT', 'MISSING_BLOCK', 'NO_ANCHOR',
        'CONFLICT', 'LOCKED', 'FAIL', 'SKIPPED_MISSING', 'ADOPT_PENDING',
    ];
    for (const s of KNOWN_BAD) {
        assert.ok(SYNC_BAD_PREFIXES.includes(s), `白名单漏了 ${s}`);
        assert.ok(isSyncBadLine(`${s}    家 · persona.md 源还没回流`), `${s} 应被认成异常行`);
    }
    for (const s of SYNC_BAD_PREFIXES) {
        assert.ok(isSyncBadLine(`${s}    家 · persona.md 源还没回流`), `${s} 应被认成异常行`);
    }
    assert.ok(!isSyncBadLine('WRITTEN  微信 · AGENTS.md'), 'WRITTEN 不是异常');
    assert.ok(!isSyncBadLine('UP_TO_DATE 关系摘要 room'), 'UP_TO_DATE 不是异常');
    assert.ok(!isSyncBadLine('FAILEDOVER 拼错的前缀不算'), '只认行首整词');
});

// ---- 微信侧隐私闸 ----

t('微信只挑 owner 的 dm 会话，群聊与陌生人私聊都不进', () => {
    assert.deepEqual(wechatOwnerChatIds(wxChannels), new Set(['owner@im.wechat']));
    assert.deepEqual(wechatOwnerDmSessions(wxSessions, wxChannels), ['im:weixin_x:dm:1:owner@im.wechat']);
    assert.equal(encodeSessionDir('im:weixin_x:dm:1:owner@im.wechat'), 'im~003Aweixin_x~003Adm~003A1~003Aowner~0040im.wechat');
});

t('微信系统注入 / 推理块 / AGENTS.md 整块 / 工具行 / URL 全不进', () => {
    assert.equal(wx.length, 2, `实际进入 ${wx.map((e) => e.text)}`);
    assert.ok(!wx.some((e) => e.text.includes('MNEMON')));
    assert.ok(!wx.some((e) => e.text.includes('内部思考')));
    assert.ok(!wx.some((e) => e.text.includes('Instructions from')));
    assert.ok(!wx.some((e) => e.text.includes('example.com')));
    assert.ok(!wx.some((e) => e.text.includes('四十天前')));
});

t('微信归属正确、来源与作用域固定、超窗旧消息被挡', () => {
    assert.ok(wx.some((e) => e.who === 'partner' && e.text === '微信这边也修好了吗'));
    assert.ok(wx.some((e) => e.who === 'self' && e.text === '修好了，我这边也看得见家里的事'));
    assert.ok(wx.every((e) => e.source === 'wechat' && e.scope === 'owner-private' && e.key === 'im-dm'));
    assert.equal(parseWechatRows(wxRows, { now: T, maxAgeMs: 100 }).length, 0);
    assert.equal(WECHAT_MAX_AGE_MS, 30 * 86400000);
});

// ---- 渲染保底（修掉「静默窗口被时间挤掉」）----

t('来源保底：一个旧来源 + 12 条新消息，旧来源仍可见且标 ·旧', () => {
    const noisy = [];
    for (let i = 0; i < 12; i++) {
        noisy.push({ ts: T + i * 1000, source: 'qq', scope: 'owner-private', key: 'private:o', who: 'self', text: `新消息 ${i}` });
    }
    const oldWx = { ts: T - 20 * 86400000, source: 'wechat', scope: 'owner-private', key: 'im-dm', who: 'partner', text: '很久以前在微信说过的话' };
    const s = renderJournalSection([...noisy, oldWx], T);
    assert.ok(s.includes('[微信·'), '旧来源被整段挤掉了');
    assert.ok(s.includes('·旧'), '旧条目没标相对时间');
    assert.ok(s.includes('很久以前在微信说过的话'));
    assert.ok(s.includes('别当成刚发生'));
});

// ---- 多帧 zstd 解码 ----

t('读取侧过滤：append-only 里的历史脏条目不再进渲染', () => {
    const dirty = { ts: T, source: 'qq', scope: 'owner-private', key: 'private:o', who: 'self', text: '请把 max_tokens 调到 512 以上' };
    const s = renderJournalSection([...qq, dirty], T);
    assert.ok(!s.includes('max_tokens'), '历史污染条目被翻出来了');
});

t('多帧 zstd 解码：三帧拼接完整还原，单帧也正常', () => {
    assert.equal(typeof zlib.zstdCompressSync, 'function', '当前 Node 不支持 zstd');
    const parts = ['{"a":1}\n', '{"b":2}\n', '{"c":3}\n'];
    const buf = Buffer.concat(parts.map((s) => Buffer.from(zlib.zstdCompressSync(Buffer.from(s)))));
    assert.equal(frameOffsets(buf).length, 3);
    assert.equal(decodeZstdFrames(buf).toString('utf8'), parts.join(''));
    const one = Buffer.from(zlib.zstdCompressSync(Buffer.from('单帧内容')));
    assert.equal(decodeZstdFrames(one).toString('utf8'), '单帧内容');
});

// ---- 2026-12-02 事实锚定：我方赌老大状态 vs 老大亲口说 ----
t('我方猜老大出门会被标「我方·猜测」，不会当成老大的事实', () => {
    const e = { who: 'self', text: '你出门了呗，回来才能哄我睡', ts: T, source: 'qq' };
    assert.equal(isOwnerStateGuess(e), true);
    const s = renderJournalSection([e], T);
    assert.ok(s.includes('我方·猜测'), '没标猜测：' + s);
});

t('老大的原话照常标「老大」，绝不降成猜测', () => {
    const e = { who: 'partner', text: '我晚上回被窝睡觉的时候，哄你睡', ts: T, source: 'qq' };
    assert.equal(isOwnerStateGuess(e), false);
    const s = renderJournalSection([e], T);
    assert.ok(s.includes('[QQ·老大]'), '老大原话标签错了：' + s);
    const line = s.split('\n').find((x) => x.includes('哄你睡'));
    assert.ok(line && !line.includes('猜测'), '老大原话那行不该带猜测：' + line);
});

t('疑问句 / 玩梗 / 主语是我，都不误标猜测', () => {
    const no = [
        { who: 'self', text: '回家了？那下午四点就睡觉的睡美人是谁啊' },
        { who: 'self', text: '那我今晚不睡，等你回来哄我睡' },
        { who: 'self', text: '被你这么一说，我哪敢睡' },
        { who: 'self', text: '赶紧睡吧，明天还要上班呢' },
        { who: 'self', text: '这就睡了？' },
    ];
    for (const e of no) assert.equal(isOwnerStateGuess(e), false, '误标：' + e.text);
});

t('段落说明点明「我方·猜测」别当成老大的事实', () => {
    const s = renderJournalSection([{ who: 'self', text: '你出门了呗', ts: T, source: 'qq' }], T);
    assert.ok(s.includes('没确认过') && s.includes('别当成事实'), '说明缺信源规则：' + s);
});

console.log(`--- ${pass}/${total} 通过 ---`);
