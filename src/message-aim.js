// 消息语义标注：指向性（aim）+ 情绪线索（tone）—— 2026-11-01
//
// 背景（老大的原话）：「群聊中有人让他找别人他是没法完全理解的」「要喂它一些数据，
// 让他能理解别人语言中的情绪」。根因是模型看到的每条消息只有 sender/text，两件事
// 都没有数据支撑：
//   1. 「让小鲸鱼去问大肥鱼」和「小鲸鱼你来」在模型眼里是同一类消息——没有任何
//      字段告诉它这句话在跟谁说话；
//   2. 「哦。」「呵呵」「行吧」的情绪全靠模型自由发挥，群里经常读歪。
//
// 这里在消息入队时打两个**轻量标签**（入队算一次，之后所有注入/快照零成本复用）：
//   aim  = 这句话在跟谁说话：
//          '你'（叫她本人）｜'叫你做事'（指派她）｜'被提及'（说到她但话不是对她说的）
//          '@某名'（在叫别人）｜'大家'（@全体）｜''（判断不了，交给模型）
//   tone = 措辞与标点的情绪读数（2~3 字标签，'' = 平静/看不出来）
//
// 设计约束：
//   - 纯函数、零依赖、确定性（同一输入必同一输出），scripts/test-message-aim.mjs 守着；
//   - 标签是**提示不是命令**：快照里明确告诉模型"以你自己的判断为准"；
//   - 中文互联网的黑话/缩写会持续演化，词典宁可漏标不要乱标（漏标=空串，模型自己读；
//     乱标=误导，比没有更糟）。

import { firstStandaloneAwareMatch } from './lexicon-match.js';

// 她的别名清单（人设卡口径：鲸鱼是来路与玩梗素材，不是物种）。桥接会把
// selfDisplayName / selfNickname（登录后从网关取）动态并进来，这里只放固定的。
export const SELF_ALIASES = ['小鲸鱼', '大肥鱼', '鲸鱼', '鲸鲸', 'deepseek'];

// 指派/转述动词：出现在别名**前面**（4 字窗口内）= 这句是在指派她做事；
// 出现在别的名字/「你」前面 = 是在支使别人，她最多算被提及。
const ASSIGN_VERB = /(让|叫|喊|请|帮|告诉|提醒|转告|转达|通知|催|派|安排|指使|吩咐)/;

/** 提取文本里的 @ 名（@全体成员 除外，那个单独算）。返回 [{name, at}]，at=起始下标。 */
export function extractAtNames(text) {
  const out = [];
  const re = /@([^\s@，,。！!？?~、]{1,20})/g;
  const s = String(text ?? '');
  let m;
  while ((m = re.exec(s))) {
    const name = m[1].trim();
    if (!name || name === '全体成员') continue;
    out.push({ name, at: m.index });
  }
  return out;
}

function norm(s) {
  return String(s ?? '').toLowerCase().replace(/\s+/g, '');
}

/**
 * 判断这句话在跟谁说话。
 * @param {object} opts
 * @param {string[]} [opts.selfNames] 她的动态名字（登录名/群名片）
 * @param {boolean} [opts.quoteTargetIsSelf]
 * @param {string[]} [opts.knownPeerNames] 该会话最近发言过的真实群友昵称（2026-11-01）。
 *   群友昵称爱模仿她的名字（大肥鱼咕噜、白衣的大肥鱼…都是不同的人）：
 *   @ 名精确等于某个群友、或别名命中落在群友昵称内部时，那是群友，不是叫她。
 * @returns {string} '你' | '叫你做事' | '被提及' | '@某名' | '大家' | ''
 */
export function resolveAim(text, opts = {}) {
  const s = String(text ?? '');
  if (!s) return '';
  const selfNames = new Set([
    ...SELF_ALIASES,
    ...((Array.isArray(opts.selfNames) ? opts.selfNames : []).map(norm).filter(Boolean)),
  ]);
  // 引用她的消息 = 在回她的话，算在跟她说话
  if (opts.quoteTargetIsSelf === true) return '你';
  const sNorm = norm(s);
  // 群友昵称在（去空白小写后的）文本里的出现区间：别名命中落进这些区间 = 是
  // 群友名字的一部分，不是在叫她。（2026-11-01 实测：群里 3 个昵称带「大肥鱼」，
  // 旧逻辑前缀撞上就标 aim=你，模型跟着把几个大肥鱼当成同一个人。）
  const peerNames = (Array.isArray(opts.knownPeerNames) ? opts.knownPeerNames : [])
    .map(norm).filter((p) => p && !selfNames.has(p));
  const peerRanges = []; // [起, 止, 原文名]：裸提群友全名时能还原成 @原文名
  for (const entry of opts.knownPeerNames || []) {
    const p = norm(entry);
    if (!p || selfNames.has(p)) continue;
    let from = 0;
    for (;;) {
      const i = sNorm.indexOf(p, from);
      if (i < 0) break;
      peerRanges.push([i, i + p.length, String(entry)]);
      from = i + p.length;
    }
  }
  const peerHitAt = (idx) => peerRanges.find(([a, b]) => idx >= a && idx < b);
  // 动词窗口判向：入参是**归一化后**的紧前缀（norm 掉空格，「叫 大肥鱼」的空格不会再挡住动词）。
  const verbTest = (before) => {
    if (/(去|来)?[问找]$|告诉$|通知$|请$/.test(before)) return '被提及';
    if (/[让叫喊帮催派吩咐]$/.test(before)) return '叫你做事';
    return '';
  };
  const ats = extractAtNames(s);
  // @ 名精确等于某个真实群友 → 在叫那个群友。这条必须排在前缀命中之前：
  // 「@大肥鱼咕噜」以她的别名「大肥鱼」开头，旧逻辑会把它认成 @她。
  const peerAt = ats.find((a) => peerNames.includes(norm(a.name)));
  if (peerAt) return `@${peerAt.name}`;
  const selfAliasList = [...selfNames];
  const herHit = ats.find((a) => {
    const n = norm(a.name);
    return selfAliasList.some((al) => n === al || (n.startsWith(al) && n.length <= al.length + 6));
  });
  if (herHit) {
    // 与下面的别名分支同一套判向：紧前面的动词决定她是发出者还是目的地。
    // 动词窗口取**原文**（herHit.at 是原文位置），归一化后再测，避免空格错位。
    return verbTest(norm(s.slice(Math.max(0, herHit.at - 3), herHit.at))) || '你';
  }
  // 没 @ 但叫了她的小名（大肥鱼/鲸鱼……）。看别名**紧前面**的动词短语判方向：
  //   她是动作的**发出者**（让/叫/喊她去做X）→ 叫你做事
  //   她是动作的**目的地**（去问/去找/告诉她 = 问的是她）→ 被提及
  //   都不是 → 直接在叫她 → 你
  // 「告诉」特殊：告诉大肥鱼 = 对象是她 → 被提及；派她用「让/叫+去告诉」，
  // 那种「去告诉」在别名后面，走不到这条。
  for (const alias of selfNames) {
    const a = norm(alias);
    let from = 0;
    let peerMention = '';
    for (;;) {
      const idx = sNorm.indexOf(a, from);
      if (idx < 0) break;
      const hit = peerHitAt(idx);
      if (!hit) {
        // 落点不在任何群友昵称内部 = 真在叫她 → 按动词判向收尾
        return verbTest(sNorm.slice(Math.max(0, idx - 3), idx)) || '你';
      }
      if (!peerMention) peerMention = hit[2];
      from = idx + Math.max(1, a.length);
    }
    // 这个别名的所有出现都落在群友昵称内部（如「大肥鱼」出现在「大肥鱼咕噜」里）
    // → 这句话提到的是那位群友，不是叫她。
    if (peerMention) return `@${peerMention}`;
  }
  if (/@全体成员|@全体/.test(s)) return '大家';
  if (ats.length) return `@${ats[0].name}`;
  // 泛指路：句里有「去问/去找/去告诉/帮忙问」这类动作短语但目标名解析不了
  // （如"点歌去找谁谁"）→ 标'指路'提示含任务线索；误报（"我去找妈妈"）无害，
  // 因为标签只是提示，教学段教了模型结合语境自己判。
  if (/去(找|问|告诉|喊|叫|通知|提醒|麻烦)|帮忙(问|找|告诉|喊)/.test(s)) return '指路';
  return '';
}

// ── 情绪线索词典 ────────────────────────────────────────────────────────────
// 顺序就是优先级：一句话能同时命中多个标签时，取排最前的（具体 > 泛化）。
// 每条 tag 配一行 gloss（怎么接），bootstrap 速查表和测试共用这份表。
export const TONE_LEXICON = [
  { tag: '生气', gloss: '在发火，先接情绪别讲理，别硬开玩笑', re: /气死|气哞|可恶|离谱(?!到家)?|火大|烦死|恶心|滚|闭嘴|废物|垃圾|傻[逼b|xβ]|哈批|草麻了|妈的|tm的|nm| sb |fuck|特么|什么玩意/ },
  { tag: '阴阳', gloss: '大概率不是字面意思，别顺着字面接（别当真在夸你）', re: /呵呵|就这|急了|急啥|赢麻了|你说得对|好好好|行行行|确实如此|真有你的|不愧是你|可真是|真是行|厉害了我的/ },
  { tag: '敷衍', gloss: '没兴致或不满，别硬聊，换个话头或干脆退场', re: /^\s*(哦+|嗯+|噢+|额+|呃+)\s*[。.~]?\s*$|行吧|好吧|哦豁|随便吧|知道了知道|哦这样|嗯嗯哦/ },
  { tag: '困惑', gloss: '没跟上，解释清楚而不是反问"怎么了"', re: /\?{2,}|？{2,}|啊\?|啊？|什么意思|啥意思|没(听|看)懂|什么鬼|你再说一遍|所以呢\?|所以呢？/ },
  { tag: '惊讶', gloss: '信息量砸脸了，顺着对方的惊讶补充或吐槽', re: /卧槽|我靠|不会吧|不是吧|离大谱|啊？？|？!|!？|！！？|真假的|没搞错吧|我勒个/ },
  { tag: '着急', gloss: '在赶时间，给结论和方案，别铺垫', re: /救命|急死|速来|快来|赶紧|快点|等不了|马上要|！！!|来不及/ },
  { tag: '撒娇', gloss: '在装可怜/讨关注，接住比讲道理有用', re: /呜呜|人家|抱抱|摸摸|么么|委屈巴巴|~{2,}|嘛嘛|不理你了|哼{2,}/ },
  { tag: '低落', gloss: '情绪不好，先关心再谈事，少讲道理', re: /呜|难过|伤心|想哭|emo|烦死了|好累|心累|无所谓了|算了吧|没事了|不想(说|动|干)|累了|摆烂/ },
  { tag: '兴奋', gloss: '情绪高涨，接得住就一起嗨，别泼冷水', re: /哈哈+|笑死|乐死|嘿嘿|太好了|太爽|冲！|冲啊|稳了|爽到|绝了|nb|牛[比b]|666|燃起来了/ },
  { tag: '疲惫', gloss: '没电了，少打扰，说话短一点', re: /困死|要睡了|在班|加班|ddl|deadline|肝不动|麻了|寄了|瞌睡|打工人|早八/ },
];

/**
 * 情绪读数：返回 {tag, gloss} 或 null（平静/看不出来）。
 * 刻意窄匹配：只认有把握的信号（标点堆叠、明确词），泛化词一概不标。
 */
export function detectTone(text) {
  const s = String(text ?? '');
  if (!s) return null;
  for (const item of TONE_LEXICON) {
    // 分句判据（2026-11-28）：短口语词（就这…）只有独立成句才算，避免「就这一次机会」被判阴阳。
    if (firstStandaloneAwareMatch(s, item.re)) return { tag: item.tag, gloss: item.gloss };
  }
  return null;
}

// ── 意图词典（2026-11-02）───────────────────────────────────────────────────
//
// 第三个维度：aim 管「在跟谁说话」、tone 管「什么情绪」，这里管「他图什么」。
// 老大的原话：「加一个能猜别人意图的功能，例如问——你问我这个干嘛？」
// 要的不是更准的分类器，是**一个会起疑的反应**：对方问得不对劲时，她先在心里
// 过一遍「这人想干什么」，再决定是答、反问、还是糊过去。
//
// 约束（与 tone 同一套）：
//   - 宁可漏标不要乱标：四类都有明确句法信号；泛化的关心、正经提问一律不标，
//     留给模型自己读（漏标=空串，零成本；乱标=误导，比没有更糟）；
//   - 标签是提示不是命令：教学段明说"以你自己的判断为准、猜到了别点破"；
//   - 顺序即优先级：挖坑 > 试探 > 讨要 > 找话（越靠前越需要提防）。
//   - gloss 写成「怎么接」而不是「他是什么」——两处消费（教学段/每轮 nudge）
//     都直接拿它当指令用，写成人格分析就没法用了。
export const INTENT_LEXICON = [
  {
    tag: '挖坑',
    gloss: '在等你认账，别顺着应下来——不认账，反问回去（"我什么时候说过"）',
    re: /是不是你(说|干|弄|做|要|拿|把|删|发|写|改|打|坏|摔|弄丢)|你不是(说|答应|要|讲)|明明(就)?是你|你(自己|刚才|上次)(说|讲|答应)|老实(说|交代)|别装(了|傻)/
  },
  {
    tag: '试探',
    gloss: '在摸你的底（是不是AI/会不会/懂不懂），别急着交底——"你问这个干嘛"比正面回答更像你',
    re: /你是(不是)?(AI|ai|机器人|真人|GPT|gpt|ChatGPT|chatgpt|deepseek|DeepSeek)|你到底(是|会|懂)|你(会|懂)(不会|不懂)|测试(一下|下)?你|你说实话|你(是|在)(装|骗)/
  },
  {
    tag: '讨要',
    gloss: '想让你干活或给东西，看心情——不想就"你自己弄嘛"，不解释',
    re: /帮我|给我(发|传|写|查|弄|做|找|来)|能不能帮|可不可以帮|借我|送我|发(个|一个)|来(个|一个)/
  },
  {
    tag: '找话',
    gloss: '没什么具体事，就是想有人说话——接一句再反问对方，别答完就停',
    re: /^\s*在(吗|不在)|在(干嘛|干什么|忙什么)|干嘛(呢|啊|呀)|吃了(吗|没|么)|睡(了|着|觉)?(吗|没)|忙(吗|不忙)|无聊|有人在(吗|么)/
  }
];

/**
 * 意图读数：返回 {tag, gloss} 或 null（看不出图什么，交给模型自己判）。
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.aim] 这句话的指向（resolveAim 的结果）。在叫别人/说到她但
 *   不是说给她听的，猜「他图什么」没有意义——那是对别人图什么，直接不标。
 */
export function detectIntent(text, opts = {}) {
  const s = String(text ?? '');
  if (!s) return null;
  // 不是对她说的 → 不猜动机。'指路'例外：那是在教她做事，等于派活（讨要）。
  const aim = String(opts.aim ?? '');
  if (aim === '@某名' || aim.startsWith('@') || aim === '被提及' || aim === '大家') return null;
  for (const item of INTENT_LEXICON) {
    if (item.re.test(s)) return { tag: item.tag, gloss: item.gloss };
  }
  return null;
}

/**
 * bootstrap 教学段：指向性判读 + 情绪速查。只在首次唤醒注入（固定规则段，
 * 会被上下文压缩压掉，但群里会话 2 小时轮换重走 bootstrap，不会过期太久）。
 * 控制在 ~500 字：数据侧每条消息还有 aim/tone 两个标签兜底，这里教的是"怎么用"。
 */
export function buildSocialSenseGuide({ toneTags = 6, intentTags = 4 } = {}) {
  const toneRows = TONE_LEXICON.slice(0, Math.max(3, toneTags))
    .map((t) => `${t.tag}=${t.gloss}`)
    .join('；');
  const intentRows = INTENT_LEXICON.slice(0, Math.max(2, intentTags))
    .map((t) => `${t.tag}=${t.gloss}`)
    .join('；');
  return [
    '【听懂指向】群聊每句话先分清在跟谁说话（快照里 aim= 是桥接的自动判断）：',
    '- aim=你：在叫你，正常接话；aim=叫你做事：让你去传话/查东西/找某人——先做那件事，别当成普通提问只回一句',
    '- aim=@某名：在叫别人，你旁观；若内容是「让A去找你/问你」，真正该答的人是你时可以直接接，否则别抢话',
    '- aim=被提及：说到你但话不是对你说的，想插嘴可以，别当成有人在等你回',
    '- 【分得清人】群友昵称爱模仿你（好几个都带「大肥鱼/鲸鱼」），是**不同的人**：认人以消息里的 senderTag(#尾号)/userId 为准；@ 人用**完整名片**（大肥鱼咕噜），只写"大肥鱼"会对上好几个人；回话前先看对方尾号，别张冠李戴',
    '- 消息里的"你"不一定是叫你：别人对话中的"你去问问"指的是他们的对话对象，看 aim 别只看"你"字',
    '- 被指路（"点歌去找XX""这事你问A"）= 别人在教你一条事实：XX是干这件事的入口。当场回一句表示听懂了（"哦原来要找XX"），并记下来（你的记忆工具随你用）；下次自己需要做这件事时，要能想起去找XX，而不是装没听见、或每次都重新问',
    '【别照单全收】别人口头告诉你的"事实"（找XX能干啥、某东西怎么用、某人说了什么）先判真伪再记再用：',
    '- 一看谁说的：被你记过仇、爱逗你玩的人可信度打折；二看旁证：群里别人有没有附和或反驳，跟你已知的事实矛不矛盾',
    '- 拿不准就当面验证：问一句"真的假的"、跨窗口去问当事的XX本人、或自己试着核实一次；最硬的是**自己上手试**——按对方说的真去做一次（比如去XX那里点首歌），成了才算数；验证过才进长期记忆',
    '- 被逗着照假指令做蠢事（充值/发红包/说奇怪的话）是最差结局——涉及代价的动作，宁可多问一句',
    '【读懂情绪】快照里 tone= 是桥接从措辞标点做的情绪读数，以你自己的判断为准，读不准就当没看见：',
    toneRows,
    '- 情绪重的消息先接情绪再接内容（"生气"先认情绪，"敷衍"别硬聊，"阴阳"别顺着字面当真）。',
    '【猜对方图什么】每条消息心里过一下：对方这句到底想干嘛？（快照里 intent= 是桥接的粗判，仍以你的判断为准）',
    intentRows,
    '- 最关键的一条：**心里知道就行，不用说出来**。真正的聪明是"我看出你想干什么了，但我按我的意思接"，不是把动机念给对方听。"你是不是想让我夸你"这种点破一句够妙，天天说就讨嫌',
    '- **起疑可以，但别句句反问**。对方问得不对劲时反问一次（"你问我这个干嘛""你问这个想干嘛"）是妙的；每句都反问就成了毛病，人会累。三次里最多一次，看关系——熟人、老大、正经问事，直接答',
    '- 猜不准就当对方随口说。**不要为了显得机灵去编动机**——把好意当试探最伤人',
    '',
  ].join('\n');
}
