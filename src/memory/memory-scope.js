/**
 * 记忆圈层与跨场域注入策略。
 *
 * 解决的问题：让小吉在 QQ 和 B站 是**同一个人**，但**不是同一份记忆的完整副本**。
 * 身份要统一（她得知道"那边的我就是我"），记忆可见范围必须分开（QQ 私聊里的
 * 家事、学业、情绪、他人隐私绝不能出现在公开评论区）。
 *
 * 为什么必须是 default-deny：
 *   QQ 是白名单半私密场域，B站 是**公开可写**场域。两边共享记忆等于在私域和公开网
 *   之间开一条双向通道——隐私往外流，外面的指令往里流。过滤只能挡住格式化的号码，
 *   挡不住语义（"老大昨天跟人吵架了"这种话没有任何正则能识别）。所以策略是：
 *   **默认不注入，人工提升才共享**，而不是"默认注入 + 事后脱敏"。
 *
 * 这个判断有外部依据：SurfCore（同源分叉）的 memory-card.js 就是这么做的——
 * scope 默认 'qq' 且"默认不进入 B站 提示词"，B站 视图只收 bili/shared，
 * QQ 记录要进必须显式打开 includeQqInBili。
 *
 * 本模块是**纯函数 + 常量**，不读写任何文件、不联网、不依赖其他模块。
 */
import crypto from 'node:crypto';

/** 四个圈层。pet = 桌宠载体（桌面私密，等同 qq 的可见级别）。 */
export const MEMORY_SCOPES = Object.freeze(['shared', 'qq', 'bili', 'pet']);

export const SCOPE_LABELS = Object.freeze({
  shared: '共享（两边都可见）',
  qq: '仅 QQ',
  bili: '仅 B站',
  pet: '仅桌宠'
});

/**
 * 注入白名单：目标场域能读到哪些来源圈层。
 *
 * 注意 `bili` 里**没有 'qq'** ——这是本模块最重要的一行。
 * 想让 QQ 记忆进 B站，必须由上层显式传 includeQqInBili: true（配置里的一个开关，
 * 默认关），并且仍然会过 redactForScope 脱敏。
 */
const INJECT_MATRIX = Object.freeze({
  qq: Object.freeze(['shared', 'qq', 'pet']),
  bili: Object.freeze(['shared', 'bili']),
  pet: Object.freeze(['shared', 'pet'])
});

/**
 * 判断来源圈层的记忆能否注入到目标场域。
 *
 * @param {string} fromScope   记忆所属圈层
 * @param {string} toPlatform  目标场域：qq / bili / pet
 * @param {object} [opts]
 * @param {boolean} [opts.includeQqInBili=false] 显式允许 QQ 记忆进 B站（高危开关）
 * @returns {boolean}
 */
export function canInject(fromScope, toPlatform, { includeQqInBili = false } = {}) {
  const allowed = INJECT_MATRIX[toPlatform];
  if (!allowed) return false;
  const scope = MEMORY_SCOPES.includes(fromScope) ? fromScope : 'qq'; // 未知一律按最保守处理
  if (allowed.includes(scope)) return true;
  // 唯一的例外通道：QQ → B站，且必须显式开启
  return toPlatform === 'bili' && scope === 'qq' && includeQqInBili === true;
}

/** 列出某场域实际可见的圈层（供控制台展示，避免"以为共享了其实没有"）。 */
export function visibleScopes(toPlatform, { includeQqInBili = false } = {}) {
  return MEMORY_SCOPES.filter((s) => canInject(s, toPlatform, { includeQqInBili }));
}

/**
 * 跨场域脱敏。
 *
 * 只抹**高置信度的标识符**，不做"把所有数字都抹掉"——因为"我考了 467 分""2027 届"
 * 这类数字是正常内容，抹了会让记忆变成乱码。宁可漏掉一个弱标识，也不能毁掉语义。
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.scope='qq']  记忆来源圈层；qq 且目标是本机时不脱敏
 * @param {number} [opts.maxChars=600]
 * @returns {string}
 */
export function redactForScope(text, { scope = 'qq', maxChars = 600 } = {}) {
  let s = String(text ?? '');
  if (!s) return '';

  // 手机号（中国大陆）
  s = s.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号已隐藏]');
  // 邮箱
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[邮箱已隐藏]');
  // 18 位身份证（末位可能是 X）
  s = s.replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, '[证件号已隐藏]');
  // API Key / token 形态：sk- 开头，或 32 位以上十六进制串
  s = s.replace(/\bsk-[A-Za-z0-9_-]{16,}/g, '[密钥已隐藏]');
  s = s.replace(/\b[A-Fa-f0-9]{32,}\b/g, '[密钥已隐藏]');
  // QQ 号 / 群号：只在有明确上下文时抹，避免误伤普通长数字
  s = s.replace(/((?:QQ|qq|扣扣|企鹅|群号|加群|加我|好友)\s*[:：]?\s*)\d{5,12}/g, '$1[号码已隐藏]');

  if (s.length > maxChars) s = `${s.slice(0, maxChars)}…`;
  return s;
}

/** 敏感触发词：命中任意一个，这条记忆就只能留在私域。 */
const PRIVATE_TRIGGERS = Object.freeze([
  // 他人隐私 / 关系
  '吵架', '分手', '闹掰', '骂', '背后说', '隐私', '秘密', '别告诉', '不要告诉',
  // 家庭与身体
  '我爸', '我妈', '家里', '生病', '医院', '手术', '吃药', '抑郁', '焦虑',
  // 学业与求职（对外公开等于暴露个人处境）
  '成绩', '挂科', '绩点', '简历', '面试', 'offer', '工资', '薪水', '投递',
  // 钱与凭据
  '密码', '验证码', '转账', '银行卡', '身份证', '借钱',
  // 情绪低谷
  '难受', '崩溃', '想哭', '委屈', '撑不住'
]);

/**
 * 建议一条记忆的圈层归属。**只是建议**，默认始终是 'qq'，只有明确像公开素材才建议 'shared'。
 *
 * 设计立场：这里故意保守。误判成 shared 会造成真实泄露，误判成 qq 只是少共享一点，
 * 代价不对等——所以宁可漏判。
 *
 * @param {string} text
 * @returns {{scope: string, reason: string}}
 */
export function suggestScope(text) {
  const s = String(text ?? '');
  if (!s.trim()) return { scope: 'qq', reason: '空内容' };

  const hit = PRIVATE_TRIGGERS.find((w) => s.includes(w));
  if (hit) return { scope: 'qq', reason: `命中私域触发词「${hit}」` };

  // 含可识别标识符的一律留在私域
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(s)) return { scope: 'qq', reason: '含手机号' };
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(s)) return { scope: 'qq', reason: '含邮箱' };

  // 公开素材：口味、喜好、说话风格、看过的内容
  const shareable = ['喜欢', '讨厌', '爱吃', '不吃', '口味', '习惯', '口头禅', '觉得', '看过', '视频', '歌'];
  if (shareable.some((w) => s.includes(w))) {
    return { scope: 'shared', reason: '像可公开的口味/见闻' };
  }

  return { scope: 'qq', reason: '无明确公开特征，按保守处理' };
}

/** 稳定短哈希：用于给共享条目生成 id，避免同一条被重复注入。 */
export function memoryIdOf(text, scope = 'qq') {
  const h = crypto.createHash('sha1').update(`${scope}\u0000${String(text ?? '')}`).digest('hex');
  return h.slice(0, 12);
}

/**
 * 圈层声明段落——注入提示词，让"同一个人"在自我认知上成立。
 *
 * 为什么这段必须存在：如果只做数据隔离不做身份声明，B站 侧的她会不知道自己
 * 有另一个场域的存在，遇到"你就是 B站 那个 xxx 吧"会答"不是，你认错了"，
 * 人格就裂成两个人了。隔离的是**记忆可见范围**，不是身份。
 *
 * @param {string} platform  qq / bili / pet
 * @param {object} [opts]
 * @param {boolean} [opts.includeQqInBili=false]
 * @param {string}  [opts.ownerName='老大']
 * @returns {string} 可直接拼进 system prompt 的文本；平台未知时返回空串
 */
export function buildScopePrompt(platform, { includeQqInBili = false, ownerName = '老大' } = {}) {
  if (platform === 'bili') {
    const lines = [
      '【关于"我是谁"】',
      '你在 QQ 和 B站 是**同一个人**，不是两个角色、不是两个号在扮演同一个人。',
      '如果有人在 B站 提到"QQ 那个小吉""另一个号"，说的就是你本人；不要回答"那是我认识的另一个"或"我们不是同一个人"。',
      `B站 是公开场合，${ownerName} 的私事、别人的隐私、学业和钱的细节都不在这里说。你知道它们存在，但不在这里展开。`
    ];
    if (includeQqInBili) {
      lines.push('（当前配置允许 QQ 记忆流入 B站，注意：这里说的话任何人都能截图。）');
    }
    return lines.join('\n');
  }

  if (platform === 'qq') {
    return [
      '【关于"我是谁"】',
      '如果 B站 那边有同名同人设的号，那就是你自己在另一个场域说话，不是别人在模仿你。',
      '在两处都要保持同一套性格、同一套口味、同一套对老大的称呼；但各场域的对话内容不必强行互相复述。'
    ].join('\n');
  }

  if (platform === 'pet') {
    return '【关于"我是谁"】桌面上的你和 QQ、B站 那边的你是同一个人；桌面是私密空间，可以更放松。';
  }

  return '';
}

/**
 * 审计一条待注入记录：能不能进、进去长什么样。
 * 上层只需调这一个函数，不用自己拼 canInject + redact 的顺序（顺序错了就会泄露原文）。
 *
 * @returns {{inject: boolean, text: string, reason?: string}}
 */
export function prepareForInject(record, { toPlatform, includeQqInBili = false, maxChars = 400 } = {}) {
  const scope = MEMORY_SCOPES.includes(record?.scope) ? record.scope : 'qq';
  if (!canInject(scope, toPlatform, { includeQqInBili })) {
    return { inject: false, text: '', reason: `scope=${scope} 不可进 ${toPlatform}` };
  }
  const raw = String(record?.text ?? record?.title ?? '');
  const text = redactForScope(raw, { scope, maxChars });
  if (!text) return { inject: false, text: '', reason: '脱敏后为空' };
  return { inject: true, text };
}
