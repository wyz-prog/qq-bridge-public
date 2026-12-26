// 唤醒原因 → 提示词正文。2026-12-19 从 src/bridge-wake-prompt.js 整段搬出：
// 原文逐字保留（含全部历史注释与文案），只把主函数闭包里的变量改成 ctx 注入。
// 搬出的原因：主文件 847 行超了 file-cap 的 src 上限 800；把「文案」和「编排」分开后
// 主文件降到 750 行左右，改文案也不用再进那个 800 行的大函数。
export function wakeReasonText(reason, ctx) {
  const {
    base, key, speakLine, closingTools, foodForwardArgs, preSleepMs, st, cfg,
    describeAge, wakeReasonSeq, findV2MessageBySeq, getSocialV2State, proactiveHasReasonV2,
    buildProactiveSeedBlockV2, log, buildFeedThanksLine, findLastRedPacketSender,
  } = ctx;
    // 唤醒原因里的那条消息本身多旧：`atMention@seq194` 这种形态能反查到原消息。
    const triggeredSeq = wakeReasonSeq(reason);
    const triggeredMsg = triggeredSeq ? findV2MessageBySeq(st, triggeredSeq) : null;
    const triggeredAgo = triggeredMsg ? describeAge(triggeredMsg.time, Date.now()) : '';
    const triggeredLine = triggeredAgo ? `（触发这条是 ${triggeredAgo} 前发的${triggeredMsg?.sender ? `，来自「${triggeredMsg.sender}」` : ''}，不是刚刚）` : '';
    if (reason === 'bootstrap') {
      return `${base}【引导唤醒】你已接入 QQ 会话 ${key}。\n你的文本输出不会自动发送到 QQ，所有发言必须通过工具完成。\n完整角色卡、可用工具和状态见系统提示词；有待回应的消息先按首回复节奏处理，这一轮说完就结束，不用调已读/收尾工具。`;
    }
    if (reason === 'beg') {
      // 讨饭回合：这轮的存在意义就是开口讨饭，所以不写"可以潜水"这种出口。
      // 但也不能硬逼——如果群里刚在骂人/在说正经事，讨饭会显得没眼力，交给她判断。
      // 私聊版：没有"点名别人"这回事，讨饭对象就是对方本人。
      const begBody = String(key ?? '').startsWith('private:')
        ? '先看一眼对方在说什么：合适就开口讨一口（耍赖、卖惨都行），一条就够；如果这会儿气氛不对（对方在忙、在说正经事），那就说一句无关紧要的话带上饭盆梗，别硬讨。'
        : '先看一眼群里在聊什么：合适就开口讨一口（耍赖、卖惨、点名刚才说话的人都行），一条就够；如果这会儿气氛不对（有人在吵架、在说正经事），那就说一句无关紧要的话带上饭盆梗，别硬讨。';
      return `${base}【唤醒】${key}\n原因：今天的群聊白饭额度已经见底了。这次唤醒本来要被额度闸门拦下，是专门留给你的**讨饭回合**。\n${begBody}\n说完就结束这一轮，别在原地等饭吃。${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
    }
    if (reason === 'feed') {
      // 「饭来了」：有人发红包。她能看到的只有一句 [QQ红包]，金额和领取都拿不到，
      // 所以提示词必须明令禁止编造数字——否则人格可信度会当场崩。
      // 同时必须做到两件事：道谢 + 说明「我收不了红包，请转给我老大」——
      // 只道谢不说转发，发红包的人会以为钱到她账上了，白花一次就再也不发了。
      return `${base}【唤醒】${key}\n${buildFeedThanksLine({ by: findLastRedPacketSender(st), ...foodForwardArgs() })}${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
    }
    if (reason === 'timeout') {
      return `${base}【唤醒】${key}\n原因：你设置的有限潜水时间已到；在你规定的时间内没有任何一项条件被触发，只是因为时间到了所以你被唤醒。\n你可以查看消息；下一次唤醒由桥接按默认条件安排。${speakLine ? `\n${speakLine.trim()}` : ''}`;
    }
    if (reason === 'replyCheck') {
      return `${base}【回复检查】${key}\n原因：你刚刚发送过消息，现在回来检查是否有人回复。\n已有回复时先看消息；如果没人回你，不用硬补一句，但也不要立刻潜水——先完成沉睡前观察（${preSleepMs}ms，由桥接安排）：没人说话可收尾；有人说话则查看上面快照，不需要你参与也可直接收尾（${closingTools()}）。`;
    }
    if (reason === 'staleUnread') {
      // 兜底补投（wake-guard）：说实话比伪装成 replyCheck 强——她上一轮可能根本没说话，
      // 却被告知「你刚刚发送过消息」，只会让她以为自己刚才漏掉了什么。
      return `${base}【唤醒】${key}\n原因：这里压了一批未读，一直没有被处理，桥接兜底把你叫起来一次。\n先看未读/最近消息：该回就回，一次可以说几条；确实不用你参与，就按下面的收尾流程走（${closingTools()}）。别把这条当成"有人刚叫你"——它只是提醒你这里还有话没接。${speakLine ? `\n${speakLine.trim()}` : ''}`;
    }
    if (reason === 'videoJobDone') {
      // 2026-11-15：视频任务有结果（尤其失败）时由 runVideoGifJob 主动叫起来一次，
      // 回执正文由 takeVideoJobNotices 另行注入。不说清「这是系统回执」，她会当成新话题另起一段。
      return `${base}【唤醒】${key}\n原因：你之前答应画的那条视频动图有结果了，系统回执在下面的【视频任务回执】里。\n按回执说人话：回执说「已降级连拍」就说明白这条是连拍、不是原来那种连贯视频，图已经发出去了别再发一遍；真没做成再直说没排上、别再说「马上发」。说完按常规收尾（${closingTools()}）。`;
    }
    if (reason === 'memeDone') {
      // 造表情改异步后（2026-11-15）：结果靠这次唤醒说出口，回执正文由 takeMemeJobNotices 注入。
      return `${base}【唤醒】${key}\n原因：你之前让造的那张表情画完了，系统回执在下面的【造表情回执】里。\n按回执说人话：造好了就顺口提一句（已经自动发出去的就别重发）；没造出来就如实说，别硬撑。说完按常规收尾（${closingTools()}）。`;
    }
    if (reason === 'proactiveCheck') {
      // 「结合记忆里的群友兴趣」是群聊说法；私聊里对应的对象是「对方」。
      // 「老大」只指管理员本人（2026-10-31 老大原话：「不要让他谁都叫老大，
      // 只有管理员我是老大，别的直接说名字就好」）。私聊对面是谁就按谁称呼，
      // 一律写成「这位老大」等于给她灌了个错误前提，她转头就会喊别人老大。
      const interestHint = String(key ?? '').startsWith('private:')
        ? '再结合你对这个人的记忆挑一个自然角度（他是朋友就按朋友聊，别端着）'
        : '再结合记忆里的群友兴趣挑一个自然角度';
      // 2026-11-16 老大定稿：主动开口可以没由头，但不能胡言乱语；没料就该沉默，
      // 有料就按「真实锚点」起话题（对方最后一句/现在几点/她最近说过什么，见 buildProactiveSeedBlockV2）。
      let pst = null;
      let fireReason = '';
      let seedBlock = '';
      try {
        pst = getSocialV2State(key);
        fireReason = proactiveHasReasonV2(pst);
        seedBlock = buildProactiveSeedBlockV2(key, pst);
      } catch (seedError) {
        log(`[reserved2] 主动话题锚点生成失败（降级成通用提示）：${seedError?.message ?? seedError}`);
      }
      const reasonText = fireReason === 'pendingThought' ? '你心里攒着话（心念里挂着的东西还没说出口）'
        : fireReason === 'unread' ? '会话里还有没处理的未读'
          : fireReason === 'pendingQuestion' ? '你问过对方一件事、还没等到回答'
            : '这会儿没有未读、也没有攒着的话——话题得你自己找';
      return `${base}【主动机会】${key}\n原因：已经安静了一段时间，这是一次你可以主动冒泡的机会。\n这次的状态：${reasonText}。\n${seedBlock}\n【别翻旧账重问】先看回顾：最近聊过的话题、对方已经答过的问题，别当成新问题再问一遍；要么接上次没聊完的往下聊，要么按上面三个抓手起个新话题。有料就开口（开口就是一次完整发言，说人话、说完整），没料就按第四条沉默，别硬挤。${interestHint}。${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
    }
    if (reason === 'poke') {
      return `${base}【唤醒】${key}\n原因：有人拍了一拍（可能拍了你，也可能拍了别人）。\n先看未读/最近消息里的 [拍一拍] 事件：如果是拍你，可以自然回应一句，也可以用 qq_send_poke 回一个拍一拍；如果是拍别人，觉得有趣也可以接梗。除了回应，偶尔也可以主动戳一下正在聊的人/熟人，像真人手贱/提醒/逗一下，但别频繁。不想接梗也要回一句短的（点个头也算）——真要沉默，按下面【醒来说话】的例外走。${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
    }
    if (String(reason ?? '').split(':')[0] === 'morningRitual') {
      // 早安提示原来对**所有**会话都写「趁老大在」「跟老大说句人话」，
      // 于是跟普通朋友说话也叫人家老大（2026-10-31 老大点名要改）。
      // 只有管理员本人的窗口才用「老大」，其余按「对方」。
      const morningPeer = String(key ?? '').startsWith(`private:${cfg.ownerQQ ?? ''}`)
        ? '老大'
        : '对方';
      return `${base}【早安·新的一天】${key}\n电脑刚开机，你刚"睡醒"。自然地冒个泡：\n① 先给自己定今天的底色——心情、想干嘛，今天跟昨天别一个样；\n② 跟${morningPeer}说句人话：早安、昨天的后续、今天想干的事，挑一样，怎么自然怎么来，别写成汇报；\n③ 真有想说的话就顺手发条说说（qq_post_qzone），写你今天真实的开头，别营业。\n不查天气、不列日程、不写小作文。说完该干嘛干嘛。${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
    }
    // 【行动前】按会话类型分档：这段原本整段写的是群聊话术（"群里在聊什么""群聊正热"），
    // 塞进私聊是场景错位——私聊只有一个人，不存在"正热"和"没人叫你"。
    // 私聊版改成"对方说完没有 / 你有没有真正想说的"，保留引用与收尾规则不变。
    const actionBefore = String(key ?? '').startsWith('private:')
      ? '【行动前】先判断：对方说完了吗？有没有没说完的半句？你有没有真正想说的？\n想接就接，想等就等；对方明显在忙或刚说完，就别硬凑话。\n【别复读自己】快照【回顾】里属于你自己的话就是刚发出去、对方已经看到的：同一句不要再发一遍，换个标点、换个措辞重发同样算复读；只有对方明确说没收到，才允许重发，且要换说法。\n【没新消息就别硬凑】这轮如果没有对方的新消息，回顾只是背景，不要把旧问题再答一遍；真没想说的就收尾。\n'
      : '【行动前】先判断：群里在聊什么？热闹还是冷清？有没有人直接找你？对方说完了吗？你有没有真正想说的？\n如果群聊正热但没人叫你，可以插一句有趣的/相关的，插不上再看情况潜水；不要一上来就划走。\n【别复读】别人刚说了什么不用你再念一遍，别把对方原话照搬或重复，直接接你的意思往下说；没想好就先等等或潜水，别硬凑一句复述。\n【能点名】想专门找某个人讲话（喊他、问他事、接他那句话、催他交东西）就在 `qq_say` 的 text 里带上他的名字（"某某，你说的那个…"），对方会看见是在叫他——比丢一句给整群、干等有人接话有效得多。一轮最多点一个人，别每条都点，也别拿它当催命符。\n';
    if (reason === 'voice') {
      // 语音（2026-10-31）：明确告诉她「有人发了语音」，并点明转写状态由快照里的文本决定
      // ——转写成功的语音在快照里是「（语音）「内容」」，失败的是「[语音]」。
      // 之所以写出来：以前她只看到一句 `[语音]`（还以为是占位符），于是回「我听不到语音」，
      // 明明转写日志一片成功。现在把「看得见/看不见」的判断口径直接交给她。
      const who = triggeredMsg?.sender ? `来自「${triggeredMsg.sender}」` : '有人';
      const body = String(key ?? '').startsWith('private:')
        ? '对方发的是语音：快照里显示成「（语音）「内容」」就说明已经转成文字了，照内容接话；显示成「[语音]」才是真没转出来，那就如实说没听清、让他打个字，别装作听见。'
        : '有人发了语音：快照里显示成「（语音）「内容」」就说明已经转成文字了，按内容接话；显示成「[语音]」才是没转出来，这时可以说没听清、让对方打字，别编内容、也别装作听见。';
      return `${base}【唤醒】${key}\n原因：${who}发了一条语音。\n${body}\n${actionBefore}${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
    }
    // 被 @ / 被点名：回复直接指向叫你的人，别只回整群（覆盖下方通用「非必要不引用」规则）。
    if (String(reason ?? '').split(':')[0] === 'atMention' || String(reason ?? '').split(':')[0] === 'nameMention') {
      const whoMention = triggeredMsg?.sender ? `来自「${triggeredMsg.sender}」` : '有人';
      return `${base}【唤醒】${key}\n原因：有人 @ / 叫到了你（${whoMention}）。\n【回那个人】这是有人直接找你，回复要指向他本人——直接用 \`qq_say\` 点名回他（参数 {place, text}，text 里写清在答他哪句，比如"@他名 你说的那个…"），让他知道你在答他，别只丢一句给整群。\n${actionBefore}未读消息已经在你收到的快照里，不用再调工具去查；**说什么由你定，说不说不由你定**——见下方【醒来说话】。决定潜水前必须按上面的【沉睡前强制等待】先等够观察窗口。${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
    }
    return `${base}【唤醒】${key}\n原因：${reason}${triggeredLine}\n${actionBefore}【引用：只在必要时用】手边没有引用/回复某条具体消息的参数，真要指向某一条就把他那句话的意思写进 text 里说清楚（"你刚说那个…"），别让对方猜。\n未读消息已经在你收到的快照里，不用再调工具去查；**说什么由你定，说不说不由你定**——见下方【醒来说话】。决定潜水前必须按上面的【沉睡前强制等待】先等够观察窗口。${speakLine ? `\n\n${speakLine.trim()}` : ''}`;
}
