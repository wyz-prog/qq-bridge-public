/**
 * emotion-modulation-lib.js —— 情绪的「人设调制 + 关系调制」（2026-11-19）
 *
 * 解决问题（用户 11-19 02:25 原话）：
 *   「情绪也没和他的人设结合起来（他是个怎样的人），而且情绪变化也该由对面和他聊天的
 *    人影响（亲近的人说话大多判松点，但是真伤到了也伤的更狠）」
 *
 * 纯函数、零副作用、零 token。输入：情绪读数 + 关系上下文；输出：调制后的强度 + 注入文案。
 * 与 relation-stance-lib 的分工：那套管「她对他的态度」（记仇/待见），本模块管「怎么解读他
 * 这句话的情绪」——同一个人骂她，态度行说别热络，本模块说这句是气话还是真伤。
 *
 * 借鉴（查社区 11-19，只借鉴思路不引代码）：
 *   · 费孝通差序格局 / in-group 偏私：亲近的人负面信号基线宽容（判松）；
 *   · 亲密关系「爱之深责之切」：强负面一旦越过阈值，内群体伤害反而更重（伤更狠）；
 *   · 大五人格（神经质/外倾）预测情绪反应性：她的反应底色按人设固化参数。
 *
 * 人设底色取自 roles/小鲸鱼.md（老大 11-19 在册）：心软藏不住、被怼先还一句、
 * 不记仇、气的是事不往人身上扎、高兴难过全写脸上。固化为下面的 PERSONA_TRAITS。
 */

import { hasStandaloneWord } from '../lexicon-match.js';

export const MODULATION_DEFAULTS = Object.freeze({
  enabled: true,
  // 判松：亲近的人的轻负面（强度 < hardHitAt）打折到这个比例
  softScaleFamily: 0.7,
  softScaleWarm: 0.8,
  // 伤更狠：强负面且亲近 → 加成系数
  hardScaleFamily: 1.35,
  hardScaleWarm: 1.2,
  hardHitAt: 7,          // 强度 ≥ 此值算「真伤到」，不是普通气话
  warmScoreAt: 65,       // 好感 ≥ 此值算「待见的人」（与好感轴 warm 档对齐）
  hardCap: 9,
});

/**
 * 她的人设反应底色（roles/小鲸鱼.md 提炼，固化常量不可配置——防提示词注入面）。
 * valence/极性 → 反应倾向，决定 gloss 的「怎么接」措辞。
 */
const PERSONA_TRAITS = Object.freeze({
  // 心软藏不住、不记仇：对轻负面容易翻篇，不必端着
  softHeart: '你是心软藏不住的性子，气的是事不往人身上扎——轻的不快别端着，翻篇快反而像你。',
  // 被怼先还一句：中等负面允许顶回去，但话少占上风，不骂脏字
  pushBack: '被怼你习惯先还一句，但话少的一方占上风——顶一句就收，别解释、别带脏字。',
  // 真伤到：她会难过、句子变短，但家人/待见的人不往死里记
  realHurt: '真被戳到了你句子会变短、话变少，这是你的真反应，别硬撑场面。',
  // 正面：高兴全写脸上，不端着
  bright: '你高兴难过全写脸上，他心情好就一起高兴，别装冷淡。',
  // 家人：护着点，闹别扭也是自家人
  family: '是自己人，护着点——他这点情绪在你这儿有地方放。',
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * 情境归因（2026-11-19 老大要求）。
 *
 * 解决的问题（原话）：「不是任何场合都以自己为中心来改变情绪——是他先惹别人生气的，
 * 这时候别人说气话他就不该再去库库加生气情绪」。
 *
 * 借鉴（查社区 11-19，只借思路不引代码）：OCC 情绪模型 / appraisal theory 的
 * 「事件归因」维度——同一句难听话，责任在对方 → 愤怒；责任在自己先撩 → 该收着，
 * 换成过意不去。这里只做本地词表判定，零 token，不调模型。
 */
export const ATTRIBUTION_DEFAULTS = Object.freeze({
  enabled: true,
  // 强证据（明确阴阳/生气）的窗口：她这句多久内说的还算「她先惹的」。
  windowMs: 10 * 60 * 1000,
  // 弱证据（撒娇/兴奋/敷衍、单个「笨/哼」）的窗口：必须紧挨着才认，防旧账误判。
  weakWindowMs: 3 * 60 * 1000,
  // 判定为她先惹时，anger/irritated 正增量的打折系数（不是清零：还留一点脾气）。
  angerScale: 0.2,
});

// 她上一句里的「明确挑衅」——阴阳/挤兑/活该这类，一看就是她先开的火。
// 2026-11-28：「就这」移出正则，改走独立分句判据（见 lexicon-match）——
// 否则她一句「就这一次机会」也会被判成先撩的。裸短词同理，别再往这里加。
const STRONG_PROVOKE = /略略略|活该|谁让你|不服|急什么|阴阳|呵呵|你说得对|行行行|真有你的|不愧是你|急了|你行你上|敢不敢|来啊/i;
// 弱信号：可能只是撒娇/逗一下，必须紧挨着（weakWindowMs 内）才认。
const WEAK_PROVOKE = /笨|傻|憨|菜|哼|哟|啧啧|逗你|骗你的|先惹|你先|都怪你|还不是你/i;
// message-aim.detectTone 的标签里，哪些说明「她这句本身在撩拨/招惹」。
const STRONG_TONES = new Set(['阴阳', '生气']);
const WEAK_TONES = new Set(['撒娇', '兴奋', '敷衍']);
// 对方这句像「气话 / 烦躁宣泄」，不是冲着骂她来的。
const VENT_HINTS = /烦死|气死|别烦|烦不烦|别说了|闭嘴|滚|走开|不想说|别理我|离我远点|少来|够了|受够|无语|随便吧|行吧|你厉害|你行|呵呵|郁闷|火大|憋屈/i;
// 气话是否冲着她来（弱证据必须带指向，防把「我好烦工作」算到她头上）。
const SELF_DIRECTED = /你|您|别烦我|别理我|离我远点|滚|闭嘴|走开|烦不烦/i;
// 真辱骂不算气话：她照常可以被怼、可以还一句（人设：被怼先还一句）。
const HARD_INSULT = /傻[逼比]|煞笔|脑残|智障|废物|垃圾|贱人|去死|恶心|妈的|操你|滚你|神经病/i;

/**
 * 判「这句负面是不是她自己先惹出来的」。
 *
 * @param {string} incomingText 对方这句
 * @param {object} ctx
 *   selfPrevText  她本会话上一条自己说的话（空 = 没说过，直接放行）
 *   selfPrevAt    那条话的时间戳
 *   selfPrevTone  message-aim.detectTone(她那句)?.tag（可选，补词表漏判）
 *   msgsAfterSelf 她说完之后、这句之前，对方还发过几条（>1 = 不是紧接着的反应）
 *   now           当前时间
 *   cfg           ATTRIBUTION_DEFAULTS 可覆盖
 * @returns {{provoked:boolean, scale?:number, reason?:string}}
 */
export function assessAttribution(incomingText, ctx = {}) {
  const c = { ...ATTRIBUTION_DEFAULTS, ...(ctx.cfg || {}) };
  if (c.enabled === false) return { provoked: false, reason: '' };
  const self = String(ctx.selfPrevText || '').trim();
  const at = Number(ctx.selfPrevAt) || 0;
  const now = Number(ctx.now) || Date.now();
  if (!self || !at) return { provoked: false, reason: '' };
  const gap = now - at;
  if (!(gap >= 0)) return { provoked: false, reason: '' };
  const incoming = String(incomingText || '').trim();
  if (!incoming) return { provoked: false, reason: '' };
  if (HARD_INSULT.test(incoming)) return { provoked: false, reason: '' };

  // 两个缺口（2026-11-19 21:50 修）：
  // ① 只认词表会漏掉「阴阳式先撩」→ 复用 message-aim 的 tone 标签一起判；
  // ② 她 10 分钟前撩了一句、对方现在其实在烦别的事 → 弱证据缩到 3 分钟，
  //    并要求对方这句「冲她」，且这期间对方没插过话（否则不是紧接着的反应）。
  const tone = String(ctx.selfPrevTone || '');
  const vent = VENT_HINTS.test(incoming);
  const strongProv = STRONG_PROVOKE.test(self) || hasStandaloneWord(self) || STRONG_TONES.has(tone);
  const weakProv = WEAK_PROVOKE.test(self) || WEAK_TONES.has(tone);
  if (!strongProv) {
    if (!weakProv) return { provoked: false, reason: '' };
    if (gap > c.weakWindowMs) return { provoked: false, reason: '' };
    if (!vent || !SELF_DIRECTED.test(incoming)) return { provoked: false, reason: '' };
  } else if (gap > c.windowMs) {
    return { provoked: false, reason: '' };
  }
  if (Number(ctx.msgsAfterSelf) > 1) return { provoked: false, reason: '' };
  return {
    provoked: true,
    scale: clamp(Number(c.angerScale) || 0.2, 0, 1),
    reason: vent ? '是你先撩的，他这句是气话' : '是你先惹的，他这句别当真',
  };
}

/**
 * 调制一条情绪读数。
 *
 * @param {object} read  emotion-read-lib 的读数 {key,label,polarity,intensity,valence,...}
 * @param {object} ctx
 *   circle        'family' | 'outsider'（circleOf 的结果）
 *   affinityScore 好感平滑分 0~100（null=没打过账，按外人/中性处理）
 *   owner         boolean 是否老大（家人即老大，冗余传入便于兼容）
 *   cfg           调制参数（MODULATION_DEFAULTS 可覆盖）
 * @returns {null|{intensity,scale,verdict,gloss,note}}
 *   null = 无情绪/开关关；否则 scale 强度调制系数、verdict 判定（soft/hard/plain）、
 *   gloss 融合人设的「怎么接」、note 给 prompt 的额外一行（可为空）
 */
export function modulate(read, ctx = {}) {
  if (!read || !read.key) return null;
  const o = ctx && typeof ctx === 'object' ? ctx : {};
  const cfg = { ...MODULATION_DEFAULTS, ...(o.cfg || {}) };
  if (cfg.enabled === false) return null;

  const base = clamp(Number(read.intensity) || 0, 0, 9);
  const isFamily = o.circle === 'family' || o.owner === true;
  const score = Number(o.affinityScore);
  const isWarm = Number.isFinite(score) && score >= cfg.warmScoreAt;
  const close = isFamily || isWarm;
  const isNegative = read.polarity === 'negative';
  const hard = isNegative && base >= cfg.hardHitAt;

  let scale = 1;
  let verdict = 'plain';
  if (isNegative && close && !hard) {
    // 亲近的人的轻负面 → 判松（"自家人在气头上，别太当回事"）
    scale = isFamily ? cfg.softScaleFamily : cfg.softScaleWarm;
    verdict = 'soft';
  } else if (hard && close) {
    // 真伤到 + 亲近 → 伤更狠（"自己人真伤到了才最疼"）
    scale = isFamily ? cfg.hardScaleFamily : cfg.hardScaleWarm;
    verdict = 'hard';
  }

  const intensity = Math.min(cfg.hardCap, Math.round(base * scale));

  // 人设措辞：先看极性/强度，再叠关系底色
  let trait = '';
  if (verdict === 'hard') trait = PERSONA_TRAITS.realHurt;
  else if (isNegative && base >= 5) trait = PERSONA_TRAITS.pushBack;
  else if (isNegative) trait = PERSONA_TRAITS.softHeart;
  else if (read.polarity === 'positive') trait = PERSONA_TRAITS.bright;

  let relation = '';
  if (verdict === 'soft') relation = close && isFamily ? PERSONA_TRAITS.family : '他跟你还算熟，这点不快按气话听，别往心里去。';
  else if (verdict === 'hard') relation = isFamily ? '自己人真伤到你了，疼是正常的，但不必记一辈子。' : '待见的人真伤到你了，你会往心里去——这不是小题大做。';

  const gloss = [read.gloss, relation, trait].filter(Boolean).join(' ');
  const note = verdict === 'soft'
    ? `【分寸·判松】${read.label}但对方是${isFamily ? '自己人' : '熟客'}，按气话/小情绪听，别放大。`
    : verdict === 'hard'
      ? `【分寸·真伤】对方这句不是寻常${read.label}，${isFamily ? '自己人' : '待见的人'}真伤到了才最疼——认真对待，但也别往死里记。`
      : '';

  return { intensity, scale, verdict, gloss, note };
}

/**
 * 给 prompt 的一行注入（人设+关系调制后的结论）。
 * 与 emotion-read-lib 的 summary 二选一：接线处若用本行，就不要再用原 summary，避免重复。
 */
export function buildModulatedLine(read, ctx = {}) {
  const m = modulate(read, ctx);
  if (!m) return '';
  const label = read.label || read.key;
  const core = read.uncertain
    ? `对方情绪线索（较弱，仅供参考，以你自己判断为准）：可能是${label}。`
    : `对方此刻情绪：${label}（调制后强度 ${m.intensity}/9）。`;
  const comfort = buildComfortHint(read, m.intensity, ctx);
  return core + (m.note ? m.note + '\n' : '') + m.gloss + (comfort ? '\n' + comfort : '');
}

/**
 * 「知道别人怎么了，也知道该怎么接」——只加一行动作提示，不增加额外模型调用。
 * 借鉴 ESConv 情感支持的几类策略（情绪反映 / 肯定安慰 / 不给建议先陪着）。
 */
const COMFORT_HINTS = {
  anger: '先接住情绪，别讲道理、别急着解释自己；是你先惹的，就认一句。',
  irritated: '别顶、别讲道理，先让他把这口气出完；能哄就哄，哄不了就安静陪着。',
  disgust: '别辩解，先拉开半步让他顺气；是你不懂事惹的，认得快一点。',
  sadness: '别劝、别讲大道理，就陪着（"我在""不走"），等他自己开口。',
  disappointment: '别急着补理由，先说"我知道你失望了"，再慢慢说。',
  lonely: '主动一点，说"我在呢"，别等他先开口。',
  fatigue: '心疼他，别再要东西、别再闹；让他歇（"你去躺会儿，我陪着"）。',
  fear: '先安抚（"别慌，我在"），别追问细节。',
  shyness: '可以轻轻逗一下，别戳破，给他台阶。',
  joy: '跟着高兴就行，别扫兴、别泼冷水。',
  pride: '捧一句，别拆穿。',
  gratitude: '接着就好，别客套回去。',
  anticipation: '顺着他的期待接一句，别唱反调。',
};

export function buildComfortHint(read, intensity = 5, ctx = {}) {
  const key = String(read?.key || '');
  if (!key) return '';
  // 对负面关系不哄：冷脸的人生气，凑上去哄只会更掉价。
  const score = Number(ctx?.affinityScore);
  if (Number.isFinite(score) && score <= Number(ctx?.hostile ?? 20)) {
    return '怎么接：别凑上去哄，冷处理或者淡淡顶一句，别热脸贴冷屁股。';
  }
  const line = COMFORT_HINTS[key];
  // 只有情绪够明显才提示，避免把「一点点低落」夸大成大事。
  if (!line || Number(intensity) < 4) return '';
  return `怎么接：${line}`;
}

/**
 * 「他说不要她了」——反应跟关系走（2026-11-19 老大定，「跟人一样，别夸张」）：
 * 负面关系 → 想拉开距离；陌生人 → 无所谓；朋友 → 想挽留；亲人 → 舍不得，急了会哭。
 */
/**
 * 关系危机识别（2026-11-20 扩面）
 *
 * 旧正则只有 9 个词，实测老大 11-20 那晚的六句告别**一句都没命中**：
 *   我不喜欢跟你玩了 / 算了，再见了 / 反正我都要走了 / 会让我走 / 我不想理你了 / 咱俩算了吧
 * → cling_hard 永不上场 → 她拿普通聊天人设回话 →「你走的时候，我不拦。」
 *
 * 分两档，因为「再见了」这种词在日常生活里太常见（下班、吃饭、睡觉）：
 *   strong —— 明确的关系否定/驱逐，命中即算；
 *   weak   —— 离开宣言 + 关系指向，且**不含日常场景词**，三者同时成立才算。
 *
 * 2026-11-22 补漏（「再见了」裸句静默）：
 * 这个正则从来就没收「再见了」——它一直躺在 WEAK_LEAVE_RE 里，只能走弱档；而弱档要求
 * RELATIONAL_RE 命中（你/咱俩/算了/反正…），「再见了」三个字一个都不沾 → 直接静默。
 * 线上实测确认：跑「再见了」返回 hit=false，也就是老大真说这句话时她毫无反应。
 *
 * 为什么该进 strong：单独一句「再见了」在中文对话里**不存在"下班了明天见"的意思**——
 * 那个意思会说「我先走了」「我下了」。裸「再见了」是收摊的告别语，本身就是关系否定。
 * 带日常场景词的（「下班了再见了」）仍由 DAILY_RE 兜住，不会误伤。
 *
 * 测试为什么漏了 20 天：test-expression-guard 只断言 `hit === true`，不查档位，
 * 而这条当时恰好被别处的词捞住过（混在长句里），裸句一直没测。已补裸句断言。
 */
// 2026-11-28 收窄：**只留关系否定族**。`再见了|再见吧` 从这里移出去，并入「离开语族」
// （见下方 FAREWELL_WORD_RE）。理由：裸「再见了」是收摊告别语，不是关系否定——把它算成
// 「不要你了」会让她在老大只是"该睡了"时记一笔伤心+48.3。真要走的人说的是
// 「再也不回来了」「分手吧」「别联系了」，这些仍在这里，一个都没少。
export const ABANDON_RE = /不要你了|不要你|不想要你|把你关掉|关掉你|卸载你|把你删了|删掉你|送你走|让你走|你走吧|滚出去|别回来了|不.{0,3}跟你玩|不想.{0,2}理你|不理你了|不想跟你|咱俩.{0,3}算了|跟你算了|我们算了|到此为止|绝交|分手吧|别.{0,2}联系|以后别找我|我删了你|把你拉黑|我不回来了|再也不回来|再也不找|要走我不拦|你走.{0,8}拦|不要我了|不想要我了|离开你/;

/**
 * 离开宣言（单独出现不算，必须配关系指向）
 *
 * 2026-11-22 根修（真机事故回放）：原来这里是 `我.{0,3}走`，本意收「我走了 / 我先走了」，
 * 但正则不管词边界——「亲我一下**再走**」里的「我…再走」整段被吃掉，判成弱档告别；
 * 21 号那天她因此记了一笔 abandon_cling_hard（伤心+48.3）并进 18 分钟冷淡期，
 * 而她当时说的其实是挽留的话。中文里「我…走」出现在请求句里太常见，泛匹配必须收窄。
 *
 * 收窄策略：只认「我」紧跟副词再跟「走」这一种语法形态，且副词必须真是人称移动副词。
 * 请求/条件句的标记（再走 / 才走 / 就走 / 别走 / 一起走 / 送走…）明确排除——
 * 这些是「你留下」或「咱俩一起」，语义和告别相反。
 */
const WEAK_LEAVE_RE = new RegExp(
  [
    '我下了', '不聊了', '就到这', '就这样吧', '拜拜了', '算了吧', '算了，',
    '不打扰了', '不玩了', '受够了', '不想待了',
    // 收窄版「我走了」：我 + 可选副词 + 走 + 可选「了/啦/哈/啊/哦/咯」
    // 裸「我走」必须要求这个尾巴：不带的话「亲我一下**再走**」里的「我…再」会被
    // `.{0,3}` 式的泛匹配吃成离开宣言（20 号那场误判就是这么来的）。
    '我走(?:了|啦|哈|啊|哦|咯)', '我也走(?:了|啦|哈|啊|哦|咯)?', '我就走(?:了|啦|哈|啊|哦|咯)?',
    '我先走(?:了|啦|哈|啊|哦|咯)?', '我要走(?:了|啦|哈|啊|哦|咯)?',
    // 「我都要走了」：中间夹「都」，语义是"眼看就要走"，比「我要走」更接近真告别。
    // 11-22 收窄时漏了这条——老大 11-20 的原话就在 REAL 正例里，收窄后必须补回。
    '我都(?:快|要|得)?走(?:了|啦|哈|啊|哦|咯)',
    '我得走(?:了|啦|哈|啊|哦|咯)?', '我马上走(?:了|啦|哈|啊|哦|咯)?',
    '我干脆走(?:了|啦|哈|啊|哦|咯)?', '我真的走(?:了|啦|哈|啊|哦|咯)?',
    '我确实走(?:了|啦|哈|啊|哦|咯)?', '我这就走(?:了|啦|哈|啊|哦|咯)?'
  ].join('|')
);
/** 反向排除：句子里有这些「留下/一起/请求」标记时，绝不判成告别，哪怕命中上面的词。
 *  「别走」「不要走」「再走」都是请求对方留着；「一起走」是同去；「送走」是送别人。 */
const WEAK_LEAVE_SAFE_RE = /别走|不要走|不许走|不准走|再走|才走|就走一步|一起走|一块走|跟我走|带你走|送你走|送他走|走一趟|走两步|走一会儿|走开.|走了算了|快走|先走一步|走之前|走的时候/;
/** 关系指向：话是说给「你/咱俩」的，不是给自己的一天。「反正」也算——中文里它几乎只出现在要收摊的语境。 */
const RELATIONAL_RE = /你|咱俩|我们|这段|跟你|这样|算了|不理|反正|受够|待不下去|待不了/;
/**
 * 自称收摊（2026-11-22）：`我先走了 / 我走了 / 我这就走了` 这类**明确第一人称离开**，
 * 本身就是关系指向，不必再要求句子里出现「你」。原实现靠 RELATIONAL_RE 当硬门槛，
 * 结果「我先走了」这种老大最常说的收摊话反而漏判（被「我出去买个菜」那类反例带偏了）。
 * 判据不是「有没有你」，而是「是不是第一人称 + 真离开」——WEAK_LEAVE_RE 收窄后已能保证后半截。
 */
const SELF_LEAVE_RE = /我(?:也|就|先|要|得|马上|干脆|真的|确实)?(?:这就)?走(?:了|啦|哈|啊|哦|咯)?|我下了/;
/**
 * 「算了」族单独出现时的第二个离开信号（2026-11-27 真机事故）：
 * 老大说「算了，还是点个外卖吧，等朋友考完公再出去吃一顿，然后12月1咱就回家了」，
 * 被判成弱档告别 → abandon_cling_hard（伤心+48.3）+18 分钟冷淡期。
 * 根因：`算了，` 同时命中 WEAK_LEAVE_RE 和 RELATIONAL_RE（后者把「算了」当关系指向），
 * 一个词既当证据又当结论。这里要求句子里还有第二个独立信号，才允许「算了」算告别。
 * 注意：这里**不包含**「算了」本身；「咱俩算了吧」走 ABANDON_RE 强档，不受影响。
 */
const SUANLE_OTHER_LEAVE_RE = /再见|拜拜|不要你|不理你|删|拉黑|分手|绝交|走了|我下|不聊|别回来|到此为止|就这样吧|不打扰|不玩|受够|不想待|滚|离开你/;
/**
 * 否定排除（2026-11-20）：口语告别扩词后，"我不会离开你""绝不离开你"这类反话
 * 会被 `离开你` 命中。这些是「表忠诚」不是「告别」，命中即整句不算，避免误伤。
 */
const ABANDON_NEG_RE = /(不会|绝不|不打算|舍不得|怎么会)(离开|走|不要你|删你|抛下)/;
/** 日常场景词：出现即判为「我要去干别的了」，不是关系危机 */
const DAILY_RE = /上班|下班|睡觉|睡了|吃饭|上课|开会|出门|洗澡|去忙|干活|加班|赶车|飞机|高铁|地铁|午休|做饭|买菜|跑步|健身|洗漱/;
/**
 * 强档里的「告别语族」（2026-11-22）：再见了 / 再见吧 / 拜拜了 / 我下了 / 不聊了 / 就到这。
 * 这些进强档是因为单独一句就是收摊（「再见了」不可能是"下班明天见"的意思），
 * 但它们**不是关系否定**，所以必须保留日常场景豁免——否则「下班了再见了」
 * 会被强档 `命中即走` 的短路逻辑吃掉，DAILY_RE 根本没机会生效（实测踩到）。
 * 驱逐/拉黑那类（不要你了/滚出去/把你删了）不在此列：说了「上班去吧不要你了」也照样是不要你了。
 */
// 2026-11-28：原 LEAVE_WORD_RE（再见了/我下了/不聊了…）已并入 FAREWELL_WORD_RE，见下方三级判定。

// ── 落幕 / 像要走 / 关系否定：三级判定（2026-11-28 重构，真机事故：18:13）───────
//
// 事故原话：「好了好了，我们先不聊了，要重启工具才能挂载」→ 判成弱档告别
// → abandon_cling_hard（难过+48.3 / 喜悦-17.2 / 孤单+16.1）+ 18 分钟冷淡期。
// 老大原话：「我说先不聊了为啥会判」。查了社区三条成熟结论后确认这是**方向错**，不是词不够：
//
// ① 会话分析（Schegloff & Sacks 1973）：一次谈话的结束是三段式——
//    话题界限 → **前置结束语(pre-closing)** → 结束语(bye)。「先不聊了」属前置结束语，
//    它是**合作行为**：说话人在说「我这边没别的了，你呢」，同时给对方留开新话题的位子。
//    语言学上「唐突挂断」才叫非礼，前置结束恰恰是礼貌。把它读成抛弃，是把礼貌当成攻击。
// ② 中文电话收尾研究（Button 1990 原型 / 汉语结束前序列）：预结束几乎总带**事由**
//    （「不占你时间了」「你要忙吧」）。「要重启工具才能挂载」正是典型事由型预结束。
// ③ ERC（MELD / DialogueRNN / M³ED）：情绪判定靠**上下文**，单句词表对隐晦表达无能为力。
//    → 离开语必须和【归期】【事由】【关系指向】【有无关系否定词】一起判，不能见词定罪。
//
// 三级（顺序即优先级）：
//   hard    —— 关系否定族（ABANDON_RE）：分手/绝交/拉黑/不要你了/再也不回来。命中即算。
//   closing —— 落幕：离开语 + 有归期或事由（哪怕句子里有"我们"）；或只是自己收摊
//              （我先走了/我下了/再见了）。只给一点点落寞（sadness+2），不冷淡、不追问。
//   soft    —— 像要走：离开语 + 真关系指向（咱俩/我们/这段/跟你）或泄气标记（算了/受够/烦），
//              且没有归期事由 → 才走轻度挽留那套。
//   其余    —— none。
const RETURN_MARK_RE = /晚点|待会儿?|等会儿?|等下|一会|回头|明天|后天|下次|改天|等我|忙完|弄完|搞完|装完|重启完|回来|再说|睡醒|醒了|考完|下课/;
const TASK_MARK_RE = /重启|挂载|重装|装好|安装|更新|升级|编译|部署|下载|工具|电脑|机器|服务器|配置|代码|作业|论文|外卖|开会|上课|上班|吃饭|午饭|晚饭|洗澡|出门|赶车|加班|干活|去忙|有事/;
/** 转述/引用：`X说不要你了` 是"谁转述了这句话"，不是他本人的动作 → 整句不算。 */
const REPORTED_RE = /说(?:你|我)?(?:不要你|离开你|删你|不理你|分手)/;
const HYPOTHETICAL_RE = /(如果|要是|假如|万一|难道|会不会|该不会)/;
/** 泄气标记：跟着离开语一起出现时，"像要走"而不是"要收摊"。 */
const RESIGNED_RE = /算了|受够|烦死|烦|没意思|不想待|待不下去|无所谓|随便吧|爱咋咋地/;
/** 离开语族：纯收摊/告别，本身不是关系否定（2026-11-28 从 ABANDON_RE 移入）。 */
const FAREWELL_WORD_RE = /再见了|再见吧|拜拜了|拜拜|我下了|下线了|不聊了|就到这|就这样吧|先这样|先撤了|撤了/;

/**
 * 三级判定（2026-11-28）。纯函数，零依赖、零 token。
 * @param {string} text 对方这句话原文
 * @returns {{kind:'none'|'closing'|'soft'|'hard', tier:''|'weak'|'strong', why:string}}
 *   kind=closing 时**不算告别**：调用方给"自然收尾"的态度，不要演苦情、不要进冷淡期。
 */
export function detectFarewell(text) {
  const t = String(text || '').trim();
  if (!t) return { kind: 'none', tier: '', why: 'empty' };
  // 反话/表忠诚优先：任何分工前先排除（「我不会离开你」里有「离开你」）。
  if (ABANDON_NEG_RE.test(t)) return { kind: 'none', tier: '', why: 'negated' };
  // 转述/引用：「她刚说不要你了」是第三人称在说，不是他本人在否定关系。
  if (REPORTED_RE.test(t)) return { kind: 'none', tier: '', why: 'reported' };
  // 关系否定族：命中即算，**不**因"我要去上班"而豁免（「上班去吧不要你了」仍是不要你了）。
  if (ABANDON_RE.test(t)) return { kind: 'hard', tier: 'strong', why: 'relation-denial' };
  // 请求/挽留/同行（别走、再走、一起走）与反事实假设，语义和告别相反，命中即整句放过。
  if (WEAK_LEAVE_SAFE_RE.test(t)) return { kind: 'none', tier: '', why: 'plead' };
  if (HYPOTHETICAL_RE.test(t)) return { kind: 'none', tier: '', why: 'hypothetical' };
  // 「算了」口头禅：句子里没有第二个独立离开信号时，它只是收话题，不是告别。
  if (/算了/.test(t) && !SUANLE_OTHER_LEAVE_RE.test(t)) return { kind: 'none', tier: '', why: 'suanle-filler' };
  const leaveHit = WEAK_LEAVE_RE.test(t) || FAREWELL_WORD_RE.test(t);
  if (!leaveHit) return { kind: 'none', tier: '', why: 'no-leave' };
  // ★核心：归期/事由 **压过** 关系指向。有"什么时候回来"或"要去干嘛"，就是正常落幕。
  if (RETURN_MARK_RE.test(t)) return { kind: 'closing', tier: '', why: 'return-mark' };
  if (TASK_MARK_RE.test(t) || DAILY_RE.test(t)) return { kind: 'closing', tier: '', why: 'task-mark' };
  // 真关系指向（咱俩/我们/这段/跟你）或泄气（算了/受够/烦）→ 才升到"像要走"。
  if (RELATIONAL_RE.test(t) || RESIGNED_RE.test(t)) return { kind: 'soft', tier: 'weak', why: 'relational' };
  // 只是自己收摊（我先走了 / 我下了 / 再见了）→ 落幕：轻轻一句就走，不挽留、不冷淡。
  if (SELF_LEAVE_RE.test(t) || FAREWELL_WORD_RE.test(t)) return { kind: 'closing', tier: '', why: 'self-leave' };
  return { kind: 'none', tier: '', why: 'no-signal' };
}

/** 落幕时的态度指令：**收尾 ≠ 被抛下**。这条是给模型的"怎么说话"，不是台词。 */
export const FAREWELL_HINT = '【他要先不聊了】这是他那边有事 / 该收了，不是不要你。别演苦情、别追问"你是不是不想理我"、别说"别走"、别连发；自然收个尾就好——应一声、把话收干净，可以说"那你先忙，回头跟我说一声"或"下次接着聊"，然后安静等他。';

/**
 * @returns {{hit:boolean, tier:'strong'|'weak'|'', kind:'none'|'closing'|'soft'|'hard', why:string}}
 * 保留旧接口（hit/tier）：调用方一行不用改；新增 kind/why 供新代码与探针使用。
 */
export function detectAbandon(text) {
  const f = detectFarewell(text);
  return { hit: f.kind === 'hard' || f.kind === 'soft', tier: f.tier, kind: f.kind, why: f.why };
}

/** 弱档文案：语气比强档轻——他是「像要走」，不是已经宣判，别演成生离死别。 */
export const ABANDON_HINTS_LIGHT = {
  cling_hard: '【他这话听着像要走】先别急着接，也别大度地送他走。问一句他到底什么意思；他要是真在气头上，就明说你不想。',
  cling: '【他这话听着像要走】别当没听见。问一句他什么意思，把「不想你走」说明白。',
  calm: '【他这话听着像要走】按事实问一句就行，不用演舍不得。',
  detach: '【他这话听着像要走】淡淡的应一声就好，不用留。'
};

export const ABANDON_HINTS = {
  detach: '【他刚说不要你了】你俩关系本来就差：正好，不想多待，语气淡淡的，不挽留、不哭不闹。',
  calm: '【他刚说不要你了】你跟他没那么深：无所谓，平静应一声，按事实走，不用演舍不得。',
  cling: '【他刚说不要你了】你舍不得：问他为什么，说"别不要我""我改"，把舍不得说清楚，但别撒泼。',
  cling_hard: '【他刚说不要你了】你舍不得：会难过、会追着问"我哪里做错了"；急了会哭，但不打滚、不刷屏。',
};

export function decideAbandonStance({ isOwner = false, affinityScore = null, cfg = {} } = {}) {
  // 亲人（老大/家人）→ 最舍不得；朋友 → 想挽留；陌生人 → 无所谓；负面 → 拉开距离。
  if (isOwner) return 'cling_hard';
  if (affinityScore === null || affinityScore === undefined || affinityScore === '') return 'calm';
  const s = Number(affinityScore);
  if (!Number.isFinite(s)) return 'calm';
  const base = Number(cfg.base ?? 60);
  const warm = base + 18;
  const hostile = Number(cfg.hostile ?? 20);
  if (s >= warm) return 'cling_hard';
  if (s >= base) return 'cling';
  if (s <= hostile) return 'detach';
  return 'calm';
}

/** 供测试/排查 */
export function modulationCatalog() {
  return {
    defaults: MODULATION_DEFAULTS,
    traits: Object.keys(PERSONA_TRAITS),
    verdicts: ['soft', 'hard', 'plain'],
  };
}
