// 节拍 / 陈词 / 场景 / 引导族探针（15 条）：beat、stale、self-said、fold、scene、steer、repeat-gate。
// 2026-12-17 从 src/live-check.mjs 的 behaviorProbes（原 508 行单函数）按探针族搬出。
// 只挪位置不改逻辑：每条探针的 what/expect/run 原文照搬，拆完用 probe-fingerprint 逐字节比对。
import fs from 'node:fs';
import path from 'node:path';
import { retainSeenSeqs } from '../repeat-guard.js';
import { SRC_ROOT, readAllSrc } from './live-check-probe-utils.mjs';

export function beatProbes(ctx) {
  const { saidFn, sceneFn, steerFn, t9 } = ctx;

  return [
    {
      // 2026-12-06 老大「原来的栏杆不用也拆了」：三道事后语义闸全拆。
      // 这条不再测「闸还会拦」，改为钉死「三道闸没接在生产发送路径上」——
      // 重复回已由生成端预防（buildSelfSaidNudge + answered）从源头解决。
      id: 'beat-repeat-guard',
      what: '三道事后语义闸已拆：applyRepeatGuardV2 不再调用逐字/同拍/二次开口闸',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        const at = s.indexOf('function applyRepeatGuardV2');
        const m = s.slice(at).match(/\)\s*\{/);
        let i = at + m.index + m[0].length - 1, d = 0, end = -1;
        for (; i < s.length; i += 1) {
          if (s[i] === '{') d += 1;
          else if (s[i] === '}' && --d === 0) { end = i; break; }
        }
        const body = s.slice(at, end + 1);
        return !/findRepeat\s*\(/.test(body) && !/findBeatRepeat\s*\(/.test(body)
          && !/findStaleTurnReply\s*\(/.test(body) && !/dropped\.push\(/.test(body);
      },
    },
    {
      id: 'beat-repeat-negative',
      what: '拆闸后发送恒放行：applyRepeatGuardV2 返回 messages 原样 + dropped 空',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        return /return\s*\{\s*messages:\s*list,\s*dropped:\s*\[\]\s*\}/.test(s);
      },
    },
    {
      id: 'stale-turn-guard',
      what: '拆闸但记账留着：recentSelfSent.push 仍在（生成端预防唯一数据源）',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        return /recentSelfSent\.push\(/.test(s);
      },
    },
    {
      id: 'stale-turn-first-reply',
      what: '有用留着：发送幂等闸 isDuplicateSend 仍在（防工具层机械重发）',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        return /isDuplicateSend\(ledger/.test(s);
      },
    },
    {
      // 2026-12-05 老大：「拦住也是花我 token，我要的是她别产生重复。」
      // 前三道闸都是事后擦，这条钉的是**事前**那一层真的在出话。
      id: 'self-said-nudge',
      what: '生成前预防：把「你刚说过的原话 + 已用骨架」喂回去，逼她换角度',
      expect: (r) => r !== null && r.repeated === true && r.text.includes('床上'),
      run: () => saidFn({
        said: [
          { text: '床上等好久了？那敲门三下，你听不听得见啊', time: t9 - 80_000 },
          { text: '别害羞，我又不会真过去', time: t9 - 60_000 },
          { text: '我可不知道你在床上等我', time: t9 - 20_000 },
        ],
        incoming: '真过来挺好的，过来就不让你走了',
        now: t9,
      }),
    },
    {
      id: 'self-said-negative',
      what: '生成前预防不许把正常接话当成同一拍（今天下大雨 / 伞忘在公司）',
      expect: (r) => r !== null && r.repeated === false,
      run: () => saidFn({
        said: [
          { text: '今天下了好大雨', time: t9 - 90_000 },
          { text: '伞忘在公司了', time: t9 - 40_000 },
        ],
        now: t9,
      }),
    },
    {
      id: 'self-said-wired',
      what: '预防层真的接进了三条路径（唤醒 prompt / wait 返回 / 发送返回）',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        return /selfSaidLine/.test(s) && /youAlreadySaid/.test(s) && /repeatWarning/.test(s);
      },
    },
    {
      // 2026-12-05 回复错位（20:41 私聊）：折叠补发旧判据只看「回过话」，
      // 把从没进过快照的「怎么谢」判已处理丢掉，拖 2 分钟才补回。钉私聊判据收紧。
      id: 'fold-handled-strict',
      what: '私聊折叠补发：回过话但模型没见过 → 不许判已处理（回复错位）',
      expect: (r) => r === true,
      run: () => {
        // B-2 已把 replayPendingWakeReasonsV2 外移到 memory-domain.js；判据跟着代码走，
        // 只看 bridge.js 会把「实现搬家」误报成「判据被改坏」。
        const s = ['bridge.js', 'memory/memory-domain.js']
          .map((f) => fs.readFileSync(path.join(SRC_ROOT, f), 'utf8')).join('\n');
        return s.includes('? (repliedAfter && seenByModel)')
          && !s.includes('(readPast ? repliedAfter : (repliedAfter && seenByModel))');
      },
    },
    {
      // 2026-12-05 召回补救：bigram/单字/burst 三个信号对 19:31 那批字面零重合，
      // 只有场景族抓得住。这条钉的是「换词复述召回」本身——退回 bigram-only 必红。
      id: 'scene-beat-recall',
      what: '换词复述召回：场景族抓回 bigram 漏掉的 19:31 那一批',
      expect: (r) => r !== null && r.scene === 'arrive' && r.count >= 3,
      run: () => sceneFn([
        '等这么久，说明你也没那么想让我来',
        '真想让我去，怎么不催两声',
        '床上等好久了？那敲门三下，你听不听得见啊',
        '别害羞，我又不会真过去',
      ]),
    },
    {
      // 场景族不许误伤：熬粥/看图那 40 个 burst 全放行。这条钉的是精确率。
      id: 'scene-beat-precision',
      what: '场景族不许误伤正常接话（熬粥段）',
      expect: (r) => r === null,
      run: () => sceneFn([
        '来了就先洗手，锅里南瓜都切好了等你',
        '粥要熬二十分钟，你去洗个脸先',
        '南瓜切两块，小米一把，小火二十分钟',
      ]),
    },
    {
      // 2026-12-05 中途插话（steer）：20:41 老大在 send 在途插「怎么谢」，
      // send 返回没带它 → 等下一轮。这条钉捕获判据本身——退回不捕获必红。
      id: 'steer-capture',
      what: 'send 在途期间的插话被捕获（当前回合接住，不等下一轮）',
      expect: (r) => r !== null && r.seqs.join(',') === '2638' && /当前这一轮/.test(r.text),
      run: () => steerFn({
        unread: [
          { seq: 2637, text: '绣球花好看吧', isSelf: false, time: 1764931239000 },
          { seq: 2638, text: '怎么谢[害羞]', isSelf: false, time: 1764931269000 },
        ],
        baselineSeq: 2637,
        now: 1764931270000,
      }),
    },
    {
      // 模块对但没接进 send 返回 = 没修。钉「捕获 + 登记 seen」两处接线。
      id: 'steer-wired',
      what: 'steer 真接进 send 返回，且捕获后登记 seen（防下一轮重复投递）',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        return /steeredMessages:\s*steered\.messages/.test(s)
          && /noteModelMessagesV2\(st,\s*steered\.messages\)/.test(s)
          && s.includes('captureSteeredMessages({ unread: st.unread, baselineSeq: steerBaseline');
      },
    },
    {
      // 2026-12-06：二次开口闸已拆，steer 落地不再需要「豁免」——它压根没有闸可撞。
      // 这条钉剩下两样有用的仍在：seen 收据保留 + 投递账本登记（折叠补发去重）。
      id: 'steer-landed-no-double',
      what: '插话落地去重：seen 收据保留 + 投递账本登记仍在（二次开口闸豁免已随闸拆除）',
      expect: (r) => r === true,
      run: () => {
        const receipts = retainSeenSeqs({ seen: [2645, 2646, 2647], unreadSeqs: [], retention: 200 }).has(2647);
        const s = readAllSrc();
        const wired = /steered\.seqs\.forEach\(\(seq\)\s*=>\s*delivered\.add\(seq\)\)/.test(s)
          && /turnDeliveredSeqs\.set\(key,\s*delivered\)/.test(s)
          && /st\.modelSeenSeqs\s*=\s*retainSeenSeqs\(/.test(s)
          && !/isSteeredIncoming\(\{\s*incomingSeq:\s*lastIncomingSeq/.test(s);
        return receipts && wired;
      },
    },
    {
      // 2026-12-06 seq2652 现场：模型 17:43:57 已回过，17:44:01 steer 又投一遍 → 17:44:15
      // 同一拍回第二遍。社区 answered 状态：已回应的不再当插话重投。这条钉现场回放 + 接线。
      id: 'steer-answered',
      what: 'steer 不重复投递已回应的对方消息（answered），真插话仍捕获',
      expect: (r) => r === true,
      run: () => {
        // 现场：seq2652 到达 17:43:22，模型 17:43:57 已回，17:44:01 send 返回
        const alreadyAnswered = steerFn({
          unread: [{ seq: 2652, text: '等下吧，有个机制弄错了，好了再告诉你', time: 1796492580552, isSelf: false }],
          baselineSeq: 2651,
          now: 1796492641000,
          lastSelfSentAt: 1796492637000,
        }) === null;
        // 真插话（自发言之后到）仍要捕获，别把 steer 修废
        const freshSteer = (() => {
          const r = steerFn({
            unread: [{ seq: 2653, text: '等等，我又想起来了', time: 1796492650000, isSelf: false }],
            baselineSeq: 2652,
            now: 1796492660000,
            lastSelfSentAt: 1796492637000,
          });
          return r && r.seqs.join(',') === '2653';
        })();
        const s = readAllSrc();
        const wired = /captureSteeredMessages\(\{[^}]*lastSelfSentAt/.test(s);
        return alreadyAnswered && freshSteer && wired;
      },
    },
    {
      // 2026-12-06：三道语义闸从生产路径拆除。这条钉「没接回去」——
      // 防止以后有人把已拆的栏杆又接上（假绿的反面：真拆要能被验证）。
      id: 'repeat-gate-wired',
      what: '三道语义闸没接在发送路径上（已拆，只剩记账与幂等闸）',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        // 2026-12-15：改成扫全 src 后，`export function findStaleTurnReply({…})` 这类**定义行**
        // 会被 `\(\{` 命中，误判成「闸还接着」。判据是「有没有调用点」，所以要排除 function 定义。
        return !/(?<!function\s)findBeatRepeat\(\{ text, history/.test(s)
          && !/(?<!function\s)findStaleTurnReply\(\{/.test(s)
          && /isDuplicateSend\(ledger/.test(s);
      },
    },
  ];
}
