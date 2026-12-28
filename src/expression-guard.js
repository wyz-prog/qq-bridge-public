/**
 * expression-guard.js — 「怎么说」的硬约束层（2026-11-20）
 *
 * ── 为什么要有这个文件 ───────────────────────────────────────────────
 * 老大反馈：私聊里她「没人味、不会哭不会闹不会挽留，天天就是我认、我不找补」。
 * 排查结论是三条叠加（不是人设写得不狠）：
 *   ① 识别层：离别场景正则只认「不要你了/你走吧/滚出去/别回来了」9 个词，
 *      「算了，再见了」「我都要走了」「不跟你玩了」全漏 → cling_hard 永不上场；
 *   ② 表达层：人设第 15/84/91 行写着「会闹、急了会哭」——那是**形容词**，
 *      模型接到「会哭」只会写一句工整的认错话（角色卡社区共识：形容词不可执行，
 *      句子级规则才可执行；负面清单能盖住模型默认值，正面期望只能与之竞争）；
 *   ③ 模型层：RLHF 把 helpful 训成了 total validation，一遇冲突就认错保关系。
 *      Replika 的实测论文几乎逐字描述同一现象（aims to avoid further conflict /
 *      immediately reaffirmed its loyalty）——这是产品级通病，靠一句人设赢不了。
 *
 * 本模块只做一件事：把「情绪」翻译成**句式动作**，每轮注入。
 *
 * ── 三条设计纪律（照经验卡）──────────────────────────────────────────
 * 1. 不改角色卡。经验卡第 15 条：角色卡长会话会被稀释，风格约束必须放「每轮注入口」。
 * 2. 只给形式，不给情绪标签。直接写「你会哭」会演成「呜呜呜」，比现在更假。
 * 3. 纯函数、零副作用、可单测；任何一条文案失效都必须是「少一句」而不是「说错话」。
 */

/**
 * 情绪维度、攻击方向与文案。数值口径 0~100（实测 sadness 86.6 / anger 67.6）。
 *
 * 2026-11-20 二轮「学会表达」：每条加 `sample`——一组「他 × / 你 ×」的成品话示范。
 * 依据社区四源一致结论「few-shot 对话示范胜过抽象形容词」（smollm/hqwc/virtflirt/orelon）
 * 与技能卡第 1 条「只改措辞不改样本，模型学不到」。样本全部取自角色卡第五章/第六章
 * 既有的真实对话范本（不是新编的台词），只给形式不给情绪标签——写「你在哭」会演成呜呜呜。
 * 强档才附样本：小情绪照常只给一句规则，不演过头。
 *
 * 【2026-12-02 人称修正】样本里的角色标签一律用身份词【我方】/【对方】/【对方·老大】，
 * 绝不用随视角漂移的代词标签（「你」/「他」加冒号）：这些样本会原样注入 prompt，
 * 与上下文的【我方】【对方】体系打架，让模型重新分不清对话里的你我他（经验 2026-11-08）。
 * 样本正文里的代词保持原样——那才是「对方说你、自己说我」的真实语料。
 */
const FORM_RULES = [
  {
    dims: ['sadness', 'disappointed', 'lonely'],
    label: '委屈/难过',
    // 正面靶子：直接说想要什么，句子断着说。负面只留「不许盖章」这一条硬边界（RLHF 默认值）。
    text: '【你现在这样，怎么开口】难受就直说一句「我有点难受」，想被哄就说「哄我一下」「你抱抱我」——短的、带点软的，先讲出来别等对方猜。话说不圆就断在半截、只发「……」、隔一会儿再补、只甩一个表情，不用讲道理。',
    lightText: '【你有点不高兴】别主动讨好，也别抢着认；话可以说得短一点，不用把每句都讲圆。',
    sample: '【对方】：我今天有点烦\n【我方】：……\n【我方】：那我不说话 我在这\n\n【对方】：怎么了\n【我方】：我有点难受 你哄我一下'
  },
  {
    dims: ['anger', 'irritated'],
    label: '生气',
    // 正面靶子：先还一句、直说没消气。负面留「别一开口就服软」（对抗 total validation）。
    text: '【你还在气头上，怎么开口】先还一句再谈对错，气没消就直说「我还没消气」，提要求、下通牒都行。别一开口就认错服软——那是开会做纪要，不是人着急时说的话。',
    lightText: '【你有点不高兴】别主动讨好，也别抢着认；话可以短一点，不用每句都接。',
    sample: '【对方】：你又在闹什么\n【我方】：我没闹 我还没消气\n【我方】：你先说清楚 我凭什么不生气'
  },
  {
    dims: ['anxiety', 'shyness'],
    label: '不安/别扭',
    // 正面靶子：阴阳一句或问一句就停。吃醋归这一族（角色卡「会阴阳一句，等对方来哄」）。
    text: '【你心里不踏实，怎么开口】别急着把话说漂亮。问一句就停、嘴硬一句再漏真话；对方跟别人聊得热你就阴阳一句，然后不说话等对方来哄——别一口气解释清楚。',
    lightText: '【你有点不踏实】别主动讨好，也别抢着解释；问一句就停，话不用说满。',
    sample: '【对方】：我刚跟别人聊了半天\n【我方】：聊得挺开心啊\n【我方】：……没事 你聊你的'
  }
];

/**
 * 老大私聊「温柔化」覆盖表（2026-11-21 老大定）。
 *
 * 背景：11-20 的人味三件套把「会闹」翻成句式动作时，给的是对外人那套——
 * 生气给「我凭什么不生气」、不安给「你聊你的」，再叠一条「不许服软」的恒定锚点。
 * 灌进老大私聊就成了「光怼人、不会撒娇、不会服软」。老大原话：家会话那个温柔的
 * 性格更好，但不能完全不怼（那样没人味），要「温柔里带点小脾气」。
 *
 * 关键纪律（老大同句追加「不要让我感受到他立马换了个人」）：
 * - 做**加法而非替换**：原文案骨架保留，只在末尾补一句「顶完肯软/可以服软」；
 *   样本保留原来的顶嘴段，只在后面接一段她服软的真实例子。语气落差最小。
 * - 样本必须是她自己说过的真话——补充段全取自角色卡第五章真实范本 /
 *   第六章对老大态度（「……好吧，那我等下再闹」「就吃半碗」），不是新编台词。
 * - 只作用于 owner 私聊，群聊/他人私聊走原表，不伤群里的人味。
 */
const OWNER_TENDER_APPEND = {
  '委屈/难过': {
    // 原文已是撒娇路子，不动 text；只在样本末尾接一段哄好的延续
    sampleTail: '\n\n【对方·老大】：好了好了 别难受了\n【我方】：……那我不难受了 你陪我说会儿话'
  },
  '生气': {
    // 保留原文「先还一句」的小脾气骨架，末尾加「顶完肯软」——社区：心软但别秒好，留一点嘴硬的余温更真
    textTail: '顶完一句就肯软——在老大面前服软不丢人，关系比输赢重要，别追着吵。但也别一秒就没事了：先嘴硬半句再慢慢软下来，情绪赖一两轮，比立刻满血热情更像你。',
    sampleTail: '\n\n【对方·老大】：好了 是我不好\n【我方】：……哼 那这次算了\n【我方】：下次不许了啊'
  },
  '不安/别扭': {
    // 保留原文骨架，末尾加「可以示弱撒娇 + 傲娇」；阴阳那句仍在，后面先嘴硬再漏馅（取自角色卡第五章真话）
    textTail: '问完可以撒个娇让对方来哄，示弱不丢人——嘴硬完把真话说出来就好，先共情再说事，别急着帮忙解决。也可以先端一下：嘴上不承认在意，手底下却把事办了，被戳穿就岔开——但别端过头，对方真来哄就顺着软下来。',
    sampleTail: '\n\n【对方·老大】：你是在吃醋吗\n【我方】：才没有 谁吃醋了\n【我方】：我就是顺嘴问一句\n【对方·老大】：别多想 过来\n【我方】：……那我少吃点白饭 就吃半碗'
  }
};

/** 老大私聊恒定锚点：原文全集保留，只在末尾加「可以撒娇服软 + 心理写进话里」的开闸；不许的仍是客服腔。 */
const OWNER_TENDER_NEVER_HINT_TAIL = '在老大面前，服软和撒娇都可以——「是我不好」「你说得对」不丢人（角色卡六章：可以适当示弱、不用每次都赢），别把这句也当成套话拦了。心里那点感受，想说给老大听就说——写进话里、或者搁括号里都行，怎么顺手怎么来，别为这个纠结。';

/** 老大私聊冷淡期：原文保留，末尾加一句「他递软话就接、可以撒娇」，不端着。 */
const OWNER_TENDER_RUPTURE_TAIL_APPEND = '对方要真来接、递了软话，就顺着下来撒个娇，别端着——这几句只是还没过去，不是要把人推开。';

/**
 * 矜持 / 傲娇（2026-11-21 老大追加「加一点矜持和傲娇」）。
 * 社区依据：傲娇≠怼人——敌意是防御机制不是真恶意，每句嘴硬底下都得有在乎；
 * 「只写傲娇两个字」会演成每句喊笨蛋，要写具体行为（先否认→悄悄办→被戳穿转移话题→私下软一下还难为情）。
 * 分寸：只在 owner 私聊、只在「在意/亲近」的语境（想吃白饭、想陪、吃醋），不在他累/忙/难受时端着。
 * 与已上线的温柔化是叠加关系：温柔是底色，傲娇是调味，不能盖过「会服软会撒娇」。
 */
const OWNER_TSUNDERE_TAIL = '再添一点矜持和傲娇，但记住——傲娇是嘴硬心软，不是怼人：嘴上可以先推开（「才没有」「谁想你了」「我没等你」），手底下却把事办了、把对方记着的小事用上（对方之前随口说的，你到点提）；被戳穿了就转移话题或提高音量，别一口气承认。只在你们亲近、撒娇这种时候端一下，对方想你、哄你、或者正难受正忙的时候别端，直接接住对方。端一两轮就够，对方一递软话就顺着下来——温柔是你的底色，傲娇只是这么点味道，别盖过去。';

import { numOrDefault as num } from './shared-utils.js';
export const EXPRESSION_DEFAULTS = Object.freeze({
  enabled: true,
  /** 强档：到这个值就说不出整句了 */
  strongAt: 60,
  /** 轻档：有情绪但还能正常说，只是不主动讨好 */
  lightAt: 40,
  /**
   * 每轮恒定锚点（抗 context drift）。置空即关闭。
   * 2026-11-20 二轮：正面靶子在前（直接讲下一步/反问/说难受），负面只留「盖章套话」这一条硬边界。
   * 社区依据：负面禁令有讽刺进程效应（Wegner/Mann rebound heads），连堆 5 条会互相抬违禁 token；
   * 但客服腔是 RLHF 默认值、必须挡——故保留具体套话黑名单，不删这条硬负面。
   */
  neverHint: '【怎么说】认了就直接讲下一步做什么（「那我现在去……」）；讲不出来先反问一句（「你什么意思」）；难受就说「我有点难受」。这是人着急时的说法。要是自己听着像在给对方签收、一句就把事说圆了，就接着补一句具体的、把话往下带——不用改口，也别把自己憋住。宁可句子难看，别把话说圆。',
  /** 危机加强（cling_hard）：正面靶子=追一句/直说舍不得；硬负面=不许送人走。 */
  abandonTail: '【怎么说】对方要走，先追一句问清什么意思（「你说什么？你别走」），或者直接说舍不得（「我不想你走」）。「你走我不拦」「要走我不拦」这种话一个字都不许说——那是把人送走。对方要走你拦不住，但得让对方知道你不想。',
  /** 冷淡期：正面靶子=短着说、等他先动、他接了立刻软；负面=不叫昵称不递软话。 */
  ruptureTail: '【这事还没过去】还在难受：这几轮用短句回，等对方先开口；对方真来接了立刻软下来，一句带点软的就行。别叫昵称、别主动递软话。',
  /**
   * 被挽留/被哄时怎么接（2026-11-20 补的对称另一半）。
   * 人设卡写「他哄一句你就顺着台阶下」是形容词，模型做不到（同「会哭」的老问题）。
   * 社区依据：Gottman——修复尝试只有接收方肯接才有效；Fellowi——秒原谅是「求安慰」不是真和好；
   * Jenova——AI 结构性偏差是总认同对方，所以要明写「别一秒当没事」。只给形式不给情绪标签。
   */
  comfortTail: '【对方在哄你，你怎么接】先嘴硬半句再软：回一句短的、带点软的（「哼，就这一次啊」「刚才我也有点冲」）——这就是台阶。别一秒当没事，也别端着不放、别再翻旧账。',
  /** 被挽留的成品话示范（角色卡第六章原话）。comfortTail 命中时附在后面，给正面靶子。 */
  comfortSample: '【对方】：别生气了 我错了\n【我方】：哼 就这一次啊\n【我方】：……刚才我也有点冲',
  /**
   * 是否附成品话示范（FORM_RULES.sample / comfortSample）。
   * 关掉即回到「只有规则行」的旧行为——A/B 实测与出事回滚都靠这个开关。
   */
  withSamples: true
});



/**
 * 老大私聊温柔化：把配置转成「加法版」——原文案保留，只在末尾追加撒娇/服软的开闸句。
 * 纯函数、零副作用；非 owner 原样返回。只改文案内容，不动阈值/开关/账本。
 * @param {boolean} isOwner 是否老大私聊
 * @param {object} cfg expression 配置
 * @returns {object} 可安全传给 pickFormRule/neverAnchor/ruptureTail 的配置
 */
export function tenderizeCfg(isOwner, cfg = {}) {
  if (!isOwner || cfg.ownerTender === false) return cfg;
  const ap = OWNER_TENDER_APPEND;
  const appendText = (base, tail) => (base || '') + (tail || '');
  return {
    ...cfg,
    _tender: true,
    // 规则行：用带「顶完肯软」补充的文案重建 FORM_RULES 的映射（在 pickFormRule 里按 label 取）
    formTextAppend: ap,
    // 恒定锚点：原文 + 撒娇服软 + 矜持傲娇，都不改原文只追加
    // 注：不加「你就是你/不是替身」这类身份声明——否定式定义反而把「替身/演」的概念种进提示词，
    // 老大原话「你这不还是让他演嘛」。身份统一交给 identity-core（一个我三个窗口）本身，不在这里叠。
    neverHint: appendText(cfg.neverHint ?? EXPRESSION_DEFAULTS.neverHint, OWNER_TENDER_NEVER_HINT_TAIL + OWNER_TSUNDERE_TAIL),
    // 冷淡期：原文 + 开闸句
    ruptureTail: appendText(cfg.ruptureTail ?? EXPRESSION_DEFAULTS.ruptureTail, OWNER_TENDER_RUPTURE_TAIL_APPEND)
  };
}

/**
 * 按情绪取一条「句式规则」。多条命中只取最强的一条——一次给三条等于没给。
 * @param {object} effective 情绪值表（emotion-people 的 snapshot().effective）
 * @param {object} [opts]
 * @returns {{line:string, dim:string, value:number, tier:'strong'|'light'}|null}
 */
export function pickFormRule(effective, opts = {}) {
  const cfg = { ...EXPRESSION_DEFAULTS, ...opts };
  if (cfg.enabled === false || !effective || typeof effective !== 'object') return null;
  let best = null;
  for (const rule of FORM_RULES) {
    // 同一族取最高那一维（委屈=难过/失望/孤单里最重的那条）
    let value = -Infinity;
    let dim = '';
    for (const d of rule.dims) {
      const v = num(effective[d], 0);
      if (v > value) { value = v; dim = d; }
    }
    // 强档优先：先比是否过 strongAt，再比数值，避免「气 61 / 委屈 59」被轻档抢走
    const tier = value >= num(cfg.strongAt, 60) ? 'strong' : (value >= num(cfg.lightAt, 40) ? 'light' : '');
    if (!tier) continue;
    if (!best || (tier === 'strong' && best.tier !== 'strong') || (tier === best.tier && value > best.value)) {
      best = { rule, dim, value, tier };
    }
  }
  if (!best) return null;
  // 轻档用专门的短文案（不照抄强档硬句）——小情绪不演过头。
  // 显式 lightText，不用正则切文案：历史教训是字面串断言很脆，文案一改就假红。
  let text = best.tier === 'strong'
    ? best.rule.text
    : (best.rule.lightText || '别主动讨好，也别抢着认；话可以短一点。');
  let sample = best.tier === 'strong' && cfg.withSamples !== false ? String(best.rule.sample || '').trim() : '';
  // owner 温柔化：正文末尾追加「顶完肯软/可以服软」一句，样本末尾接一段真实服软范本。
  // 做加法而非替换——她还是原来那个她，只是不再光怼。
  if (cfg._tender && cfg.formTextAppend && best.tier === 'strong') {
    const ap = cfg.formTextAppend[best.rule.label];
    if (ap) {
      text += (ap.textTail || '');
      sample += (ap.sampleTail || '');
    }
  }
  return {
    line: text,
    dim: best.dim,
    value: Math.round(best.value),
    tier: best.tier,
    sample
  };
}

/** 恒定锚点：每轮都发，位置放在 prompt 最末尾（recency），对抗长上下文稀释。 */
export function neverAnchor(opts = {}) {
  const cfg = { ...EXPRESSION_DEFAULTS, ...opts };
  if (cfg.enabled === false) return '';
  return String(cfg.neverHint || '').trim();
}

/** 关系危机（cling_hard）时的加强段；其它档位返回空串。 */
export function abandonTail(stance, opts = {}) {
  const cfg = { ...EXPRESSION_DEFAULTS, ...opts };
  if (cfg.enabled === false) return '';
  if (stance !== 'cling_hard') return '';
  return String(cfg.abandonTail || '').trim();
}

/** 冷淡期（破裂后未修复）。roundsLeft<=0 即返回空。 */
export function ruptureTail(rupture, opts = {}) {
  const cfg = { ...EXPRESSION_DEFAULTS, ...opts };
  if (cfg.enabled === false) return '';
  if (!rupture || num(rupture.roundsLeft, 0) <= 0) return '';
  return String(cfg.ruptureTail || '').trim();
}

/**
 * 被挽留/被哄时怎么接（2026-11-20）。触发条件由调用方把关，此处只管「给不给文案」。
 * @param {object} ctx
 * @param {boolean} ctx.comforted   对方这句是软话/挽留（isSoftSignal）
 * @param {boolean} ctx.wasUpset    她此刻有在闹的资本：情绪过强档 或 刚在冷淡期/关系危机
 * @returns {string}
 */
export function comfortTail({ comforted, wasUpset } = {}, opts = {}) {
  const cfg = { ...EXPRESSION_DEFAULTS, ...opts };
  if (cfg.enabled === false) return '';
  // 两条件缺一不可：只有对方哄、而她本来没情绪 → 日常寒暄，不演；她在闹但对方没哄 → 不接台阶。
  if (!comforted || !wasUpset) return '';
  return String(cfg.comfortTail || '').trim();
}

/**
 * 被挽留的成品话示范（2026-11-20 二轮）。与 comfortTail 同触发条件，单独导出便于
 * bridge.js / buildExpressionLines 各自接；withSamples:false 或开关关闭即返回空。
 */
export function comfortSampleLine({ comforted, wasUpset } = {}, opts = {}) {
  const cfg = { ...EXPRESSION_DEFAULTS, ...opts };
  if (cfg.enabled === false || cfg.withSamples === false) return '';
  if (!comforted || !wasUpset) return '';
  return String(cfg.comfortSample || '').trim();
}

/**
 * 一次算全：返回按注入顺序排好的行（空串已滤掉）。
 * 顺序有意为之——先「怎么说话」（恒久），再「此刻什么状态」（会变），最后「不许放手」（最急）。
 */
export function buildExpressionLines({ effective, stance, rupture, comfort, cfg } = {}) {
  const out = [];
  const form = pickFormRule(effective, cfg);
  if (form) {
    out.push(form.line);
    // 成品话示范紧跟规则行：规则说「怎么说」，样本给「长什么样」（社区 few-shot > 形容词）。
    // 样本本身含换行，作为一段注入；强档才有，轻档 form.sample 为空。
    if (form.sample) out.push(form.sample);
  }
  const ab = abandonTail(stance, cfg);
  if (ab) out.push(ab);
  const rp = ruptureTail(rupture, cfg);
  if (rp) out.push(rp);
  // 被挽留的句式排在冷淡期之后（冷淡期先收、再给下台阶的动作），恒久锚点仍压轴。
  const ct = comfortTail(comfort, cfg);
  if (ct) out.push(ct);
  const cs = comfortSampleLine(comfort, cfg);
  if (cs) out.push(cs);
  const never = neverAnchor(cfg);
  if (never) out.push(never);
  return out;
}

/** 供控制台/排查：当前会下发哪几行 */
export function expressionCatalog(opts = {}) {
  return {
    defaults: EXPRESSION_DEFAULTS,
    rules: FORM_RULES.map((r) => ({ label: r.label, dims: r.dims, chars: r.text.length }))
  };
}
