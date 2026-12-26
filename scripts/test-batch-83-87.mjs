// test-batch-83-87.mjs —— 第 83~87 刀整函数搬出的直测（一批一个文件，避免每个模块开一份样板）
//   83 probeLingxiWithCookie → 见 test-lingxi-probe.mjs
//   84 resolveReplyInfo      → 缓存/本地优先/归属校验/成功解析
//   85 handlePokeNotice      → 非 poke 事件、模式闸、戳到别人、正常唤醒
//   86 runVideoGifJob        → 各兜底分支最终一定收尾
//   87 avoidSaturatedTier    → 没满不动、被挡则换、装不下不回
//   88 generateVideoGifViaZhipu → 入参/key 校验先抛
import { createResolveReplyInfo } from '../src/bridge-reply-info.js';
import { createHandlePokeNotice } from '../src/bridge-poke-notice.js';
import { createRunVideoGifJob } from '../src/bridge-video-gif-job.js';
import { createAvoidSaturatedTier } from '../src/bridge-avoid-saturated-tier.js';
import { createGenerateVideoGifViaZhipu } from '../src/bridge-video-gif-zhipu.js';

let n = 0;
const okA = (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

// ───────── 84 resolveReplyInfo ─────────
{
  const cache = new Map();
  let getMsgCalls = 0;
  const mk = (over = {}) => createResolveReplyInfo({
    replyInfoCache: cache,
    log: () => {},
    segmentsToText: async (segs) => (segs || []).map((s) => s?.data?.text ?? '').join(''),
    pruneReplyInfoCache: () => {},
    findLocalReplyInfo: () => null,
    resolveGroupMemberName: async (g, q) => '成员' + q,
    onebotHttpAction: async () => ({ ok: true }),
    REPLY_INFO_TTL_MS: 60000,
    REPLY_NEGATIVE_TTL_MS: 30000,
    bot: { getMessage: async () => { getMsgCalls += 1; return null; } },
    ...over,
  });

  // 缓存命中：不再调网关
  cache.set('group:100:7', { info: { sender: 'cached', text: 'x' }, ts: Date.now() });
  const hit = await mk()('group', '100', '7');
  okA(hit && hit.sender === 'cached', '引用: 缓存命中直接返回');
  okA(getMsgCalls === 0, '引用: 缓存命中不调网关');

  // 负缓存：info=null 也对，返回 null
  cache.set('group:100:8', { info: null, ts: Date.now() });
  okA((await mk()('group', '100', '8')) === null, '引用: 负缓存返回 null');

  // 本地账本优先
  const localInfo = { sender: '小吉', text: '本地', userId: '999', isSelf: true };
  okA((await mk({ findLocalReplyInfo: () => localInfo })('group', '100', '9')) === localInfo, '引用: 本地账本优先');

  // 非安全整数 → null 并记日志
  const logs = [];
  okA((await mk({ log: (m) => logs.push(m) })('group', '100', '99999999999999999999')) === null, '引用: 超长 id 返回 null');
  okA(logs.some((l) => String(l).includes('安全整数')), '引用: 超长 id 有日志');

  // 网关没这条 → null
  okA((await mk()('group', '100', '10')) === null, '引用: 网关查不到返回 null');

  // 群归属不符 → null
  const wrongGroup = mk({ bot: { getMessage: async () => ({ message_type: 'group', group_id: '200', sender: { user_id: 5 }, message: [] }) } });
  okA((await wrongGroup('group', '100', '11')) === null, '引用: 群归属不符拒绝');

  // 类型不符 → null
  const wrongType = mk({ bot: { getMessage: async () => ({ message_type: 'private', user_id: 5, message: [] }) } });
  okA((await wrongType('group', '100', '12')) === null, '引用: 群/私聊类型不符拒绝');

  // 私聊：发送者既不是会话对象也不是自己 → null
  const wrongUser = mk({ bot: { getMessage: async () => ({ message_type: 'private', user_id: '777', message: [] }) } });
  okA((await wrongUser('private', '555', '13', '999')) === null, '引用: 私聊发送者不符拒绝');

  // 正常：群消息解析出文本，并带 isSelf 标记
  const good = mk({
    bot: {
      getMessage: async () => ({
        message_type: 'group', group_id: '100', time: 1797000000,
        sender: { user_id: 999, card: '小吉' },
        message: [{ type: 'text', data: { text: '被引用的原文' } }],
      }),
    },
  });
  const info = await good('group', '100', '14', '999');
  okA(info && info.sender === '小吉', '引用: 成功解析出发送者');
  okA(info.text === '被引用的原文', '引用: 成功解析出原文');
  okA(info.isSelf === true, '引用: 自己发的标记 isSelf');
  okA(info.time === 1797000000000, '引用: 秒转毫秒');
  okA(info.source === 'gateway', '引用: 标 source=gateway');
  // 第二次走缓存
  const before = getMsgCalls;
  const again = await good('group', '100', '14', '999');
  okA(again && again.text === '被引用的原文', '引用: 二次调用命中缓存');
  okA(getMsgCalls === before, '引用: 二次调用不再打网关');

  // 网关抛错 → null 且写负缓存，不向上炸
  const boom = mk({ bot: { getMessage: async () => { throw new Error('gateway down'); } } });
  okA((await boom('group', '100', '15')) === null, '引用: 网关异常降级为 null');
}

// ───────── 85 handlePokeNotice ─────────
{
  const mk = (over = {}) => {
    const calls = [];
    const rec = (name) => (...a) => calls.push([name, ...a]);
    const deps = {
      log: () => {},
      modeAllowed: () => true,
      convKey: (kind, id) => `${kind}:${id}`,
      appendActivity: rec('appendActivity'),
      resolveGroupMemberName: async () => '某人',
      appendSocialV2Poke: (...a) => { calls.push(['appendSocialV2Poke', ...a]); return { text: '拍了拍' }; },
      getSocialV2State: () => ({ conversations: {} }),
      saveSocialV2State: rec('saveSocialV2State'),
      scheduleWakeV2: rec('scheduleWakeV2'),
      cfg: {},
      currentMode: 'reserved2',
      socialV2: { paused: false },
      ...over,
    };
    return { fn: createHandlePokeNotice(deps), names: () => calls.map((c) => c[0]) };
  };

  // 非 poke 事件：直接返回，零副作用
  {
    const { fn, names } = mk();
    await fn({ sub_type: 'other' });
    okA(names().length === 0, '戳一戳: 非 poke 事件零副作用');
    await fn(null);
    okA(names().length === 0, '戳一戳: 空事件零副作用');
  }

  // 模式闸挡下
  {
    const { fn, names } = mk({ modeAllowed: () => false });
    await fn({ sub_type: 'poke', group_id: 100, user_id: 5, target_id: 999 });
    okA(names().length === 0, '戳一戳: 模式不允许则不动作');
  }

  // 非 reserved2 模式（闸放行但模式不对）
  {
    const { fn, names } = mk({ currentMode: 'chat' });
    await fn({ sub_type: 'poke', group_id: 100, user_id: 5, target_id: 999 });
    okA(!names().includes('scheduleWakeV2'), '戳一戳: 非 reserved2 模式不排唤醒（只记活跃度）');
    okA(!names().includes('appendSocialV2Poke'), '戳一戳: 非 reserved2 模式不写进社交状态');
  }

  // paused
  {
    const { fn, names } = mk({ socialV2: { paused: true } });
    await fn({ sub_type: 'poke', group_id: 100, user_id: 5, target_id: 999 });
    okA(!names().includes('scheduleWakeV2'), '戳一戳: 暂停时不排唤醒');
  }
}

// ───────── 86 runVideoGifJob ─────────
{
  const mk = (over = {}) => {
    const calls = [];
    const deps = {
      log: () => {},
      appendActivity: () => calls.push(['appendActivity']),
      generateVideoGifV2: async () => { throw new Error('primary down'); },
      deliverGeneratedImageV2: async () => calls.push(['deliver']),
      generateVideoGifViaZhipu: async () => { throw new Error('zhipu down'); },
      generateVideoGifViaModal: async () => { throw new Error('modal down'); },
      generateGifV2: async () => { throw new Error('gif down'); },
      scheduleWakeV2: async () => calls.push(['wake']),
      pruneVideoJobs: () => calls.push(['prune']),
      saveVideoJobs: () => calls.push(['save']),
      ...over,
    };
    return { fn: createRunVideoGifJob(deps), names: () => calls.map((c) => c[0]) };
  };

  // 全链路都失败：必须仍然收尾（saveVideoJobs 被调用），不能把 job 卡死
  {
    const { fn, names } = mk();
    await fn({ key: 'private:1', prompt: 'p', kind: 'video' }).catch(() => {});
    okA(names().includes('save'), '视频任务: 失败也要落盘收尾');
  }

  // 主通道成功：投递一次
  {
    const { fn, names } = mk({
      generateVideoGifV2: async () => ({ imageId: 'img-1' }),
    });
    await fn({ key: 'private:1', prompt: 'p', kind: 'video' }).catch(() => {});
    okA(names().includes('deliver'), '视频任务: 主通道成功则投递');
    okA(names().includes('save'), '视频任务: 成功也落盘');
  }
}

// ───────── 87 avoidSaturatedTier ─────────
{
  const mk = (over = {}) => {
    let saved = 0;
    const deps = {
      concurrencyMovedAt: new Map(),
      modelChainCursor: new Map(),
      logThrottled: () => {},
      tierLoadSnapshot: () => new Map(),
      providerLoadSnapshot: () => new Map(),
      providerConcurrencyLimit: () => 0,
      tierConcurrencyLimit: () => 10,
      currentContextTokens: () => 1000,
      chainPolicy: () => ({ need: 0 }),
      isTierBlocked: () => false,
      modelWindowOf: () => 100000,
      CONCURRENCY_MOVE_DWELL_MS: 60000,
      concurrencyMoveLog: new Map(),
      CONCURRENCY_MOVE_MAX_PER_MIN: 5,
      saveModelChainState: () => { saved += 1; },
      ...over,
    };
    return { fn: createAvoidSaturatedTier(deps), savedCount: () => saved };
  };
  // 档位键是 provider/model 拼出来的，chain 项必须带 model，否则所有档都算「空档」
  const chain = [{ provider: 'p1', model: 'm1' }, { provider: 'p2', model: 'm2' }];

  // 当前档没满 → 原地不动
  {
    const { fn, savedCount } = mk();
    okA(fn('private:1', chain, 0) === 0, '换档: 没满不动');
    okA(savedCount() === 0, '换档: 没满不写盘');
  }

  // 当前档满、下一档被挡 → 原地不动（不能挪到一个同样用不了的档）
  {
    const { fn, savedCount } = mk({
      tierLoadSnapshot: () => new Map([['p1/m1', 10]]),
      tierConcurrencyLimit: () => 10,
      isTierBlocked: (t) => t === 'p2/m2',
    });
    const out = fn('private:1', chain, 0);
    okA(out === 0, '换档: 下游都被挡则原地不动');
    okA(savedCount() === 0, '换档: 原地不动不写盘');
  }

  // 当前档被挡但没满 → 也不挪（只在真满时挪，这是 12-15 防抖改动后的口径）
  {
    const { fn } = mk({ isTierBlocked: () => true });
    okA(fn('private:1', chain, 0) === 0, '换档: 没满即使被挡也不挪');
  }

  // 当前档满（档内并发到顶）→ 顺延到下一档并落盘
  {
    const { fn, savedCount } = mk({ tierLoadSnapshot: () => new Map([['p1/m1', 10]]), tierConcurrencyLimit: () => 10 });
    okA(fn('private:1', chain, 0) === 1, '换档: 档内并发满则顺延');
    okA(savedCount() === 1, '换档: 顺延后写盘一次');
  }

  // 所有档都被挡 → 原地不动
  {
    const { fn } = mk({ isTierBlocked: () => true });
    okA(fn('private:1', chain, 0) === 0, '换档: 全被挡则原地不动');
  }
}

// ───────── 88 generateVideoGifViaZhipu ─────────
{
  const mk = (over = {}) => createGenerateVideoGifViaZhipu({
    log: () => {},
    transcodeVideoToGif: async () => ({ ok: false, error: 'nope' }),
    pruneGeneratedImages: () => {},
    saveGeneratedIndex: () => {},
    ZHIPU_VIDEO: { pollIntervalMs: 1, maxPolls: 0 },
    VIDEO_GEN: {},
    modelMediaLimits: {},
    generatedImageStore: {},
    sleep: async () => {},
    STATE_DIR: 'D:/tmp',
    readCredential: () => '',
    ...over,
  });

  const e1 = await mk()({ key: 'private:1', prompt: '' }).then(() => null, (x) => x);
  okA(e1 && e1.message.includes('prompt 不能为空'), '智谱视频: 空 prompt 先抛');

  const e2 = await mk({ readCredential: () => '' })({ key: 'private:1', prompt: '猫' }).then(() => null, (x) => x);
  okA(e2 && e2.message.includes('智谱 key 不可用'), '智谱视频: 没 key 先抛');
}

console.log(`✓ ${n} 条断言全部通过`);