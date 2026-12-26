// 语音 · 文本层（2026-12-12 从 tts-edge.js 切出）
//
// 这一块只做「把回复转成适合念的文本」和「情绪名 → 预设」：纯转换，不起进程、不碰音频文件。
// 依赖方向：本文件不 import tts-edge.js；tts-edge.js 单向依赖本文件。

const DEFAULT_MAX_CHARS = 80;
export const TTS_PREFIX = 'tts-';

/**
 * ── 情绪档位（2026-11-03 建，2026-11-25 换大肥鱼后重做）────────────────
 *
 * GPT-SoVITS 的感情**完全来自参考音频**，模型本身没有"情绪"这个输入维度。
 * 换句话说：「这句话该用什么语气说」= 「这句话该配哪一段参考音频」。
 * 实测同一句话只换参考：时长差 37%、音域差 56%、能量动态差 23%。
 *
 * 所以情感能力的落点是**一张对照表**（config.tts.emotionRefs），而不是调参数。
 * 六个档位的参考都取自大肥鱼训练集里「带真情绪」的原声（145 条里只有 26 条非中性），
 * 并按目标音高反推变调量，使六档输出落点集中在 243~287Hz——是同一个人换语气，不是六个人。
 *
 * annoyed ⑥（2026-11-25 新增）：以前「火气」没有自己的档，被塞进 low（低落抱怨）去演，
 * 结果生气听起来像委屈内耗——情绪维度对了、语气全错。嗔怪要有句尾的重量，不能是往下掉的。
 */
export const EMOTION_DEFS = Object.freeze([
  { key: 'happy', label: '开心雀跃', aliases: ['开心', '高兴', '兴奋', '雀跃', '欢呼', '激动', 'joy', 'excited'] },
  { key: 'tender', label: '温柔心疼', aliases: ['温柔', '关心', '心疼', '安慰', '哄', 'soft'] },
  { key: 'pout', label: '撒娇黏人', aliases: ['撒娇', '黏人', '嘟囔', '娇气', 'coquettish'] },
  { key: 'annoyed', label: '嗔怪生气', aliases: ['嗔怪', '生气', '恼', '不爽', '烦', '不耐烦', '气死', '火大', '凶', 'angry', 'annoyed'] },
  { key: 'low', label: '低落抱怨', aliases: ['低落', '抱怨', '委屈', '失落', '郁闷', '没劲', '累了', '困', 'down'] },
  { key: 'calm', label: '平静认真', aliases: ['平静', '认真', '陈述', '正经', 'calm'] }
]);

const EMOTION_BY_ALIAS = (() => {
  const m = new Map();
  for (const d of EMOTION_DEFS) {
    m.set(d.key.toLowerCase(), d);
    m.set(d.label, d);
    for (const a of d.aliases) m.set(a.toLowerCase(), d);
  }
  return m;
})();

/** 把 emotionRefs 配置归一成 { key: {label, refAudioPath, promptText, speed, temperature} }。 */
function parseEmotionRefs(t) {
  const raw = t.emotionRefs;
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const def of EMOTION_DEFS) {
    const e = raw[def.key];
    if (!e || typeof e !== 'object') continue;
    const refAudioPath = String(e.refAudioPath || '');
    if (!refAudioPath) continue;            // 没给参考音频的档位等于没配，跳过
    const speed = Number(e.speed);
    const temperature = Number(e.temperature);
    out[def.key] = {
      key: def.key,
      label: def.label,
      refAudioPath,
      // undefined 表示"沿用基础配置的 promptText"；空字符串是**有意留空**（唱歌时验证过：
      // 空 prompt 让模型从参考音频自身推语义，反而绕开错误转写，不吞字）
      promptText: e.promptText === undefined ? undefined : String(e.promptText),
      speed: Number.isFinite(speed) && speed > 0 ? Math.min(2, Math.max(0.5, speed)) : undefined,
      temperature: Number.isFinite(temperature) && temperature > 0 ? Math.min(1.5, Math.max(0.1, temperature)) : undefined,
      // ── 句读三件套（2026-11-03）────────────────────────────────────
      // 情绪不只改音高，更明显的是"怎么断、停多久"：
      //   splitMethod  断句粒度：cut2 凑 50 字（一口气往下冲）/ cut3 一句一单元（说完换气）
      //   pauseScale   句内停顿缩放：0.65 急促 / 1.0 原样 / 1.4 留白多
      //   commaBoost   是否在连接词前无条件断一刀（温柔档"边说边停"）
      //   fragmentInterval  段间隔（秒）：api_v2 默认 0.3，是「喘」的来源，见 589 行注释
      splitMethod: e.splitMethod ? String(e.splitMethod) : undefined,
      pauseScale: Number.isFinite(Number(e.pauseScale)) && Number(e.pauseScale) > 0
        ? Math.min(2.5, Math.max(0.3, Number(e.pauseScale)))
        : undefined,
      fragmentInterval: Number.isFinite(Number(e.fragmentInterval)) && Number(e.fragmentInterval) >= 0
        ? Math.min(1, Number(e.fragmentInterval))
        : undefined,
      commaBoost: e.commaBoost === true
    };
  }
  return out;
}

/** 情绪名（key / 中文标签 / 口语别名都认）→ 档位；认不出返回 null。 */
export function resolveEmotionPreset(cfg, emotion) {
  const refs = cfg?.emotionRefs;
  if (!refs) return null;
  const raw = String(emotion || '').trim();
  if (!raw) return null;
  const want = raw.toLowerCase();

  // ① 精确命中（英文 key / 中文标签 / 别名）
  const exact = EMOTION_BY_ALIAS.get(want) || EMOTION_BY_ALIAS.get(raw);
  if (exact && refs[exact.key]) return refs[exact.key];

  // ② 否定式先拦：「不开心」里含「开心」，不能按开心算
  if (/不开心|不高兴|不快乐|不情愿/.test(raw) && refs.low) return refs.low;

  // ③ 包含式：AI 常写「有点烦」「超开心」这种带修饰的说法，取最长的别名命中
  let hit = null;
  let hitLen = 0;
  for (const [alias, def] of EMOTION_BY_ALIAS) {
    if (!refs[def.key]) continue;
    if (alias.length > hitLen && want.includes(alias)) { hit = def; hitLen = alias.length; }
  }
  return hit ? refs[hit.key] : null;
}

/** 给提示词用的一行摘要：告诉模型"你能用哪几种语气，各自适合什么话"。 */
export function describeEmotions(cfg) {
  const refs = cfg?.emotionRefs || {};
  const keys = EMOTION_DEFS.map((d) => d.key).filter((k) => refs[k]);
  if (!keys.length) return '';
  const names = keys.map((k) => `${k}(${refs[k].label})`).join(' ');
  return `${names}，默认 ${cfg.defaultEmotion && refs[cfg.defaultEmotion] ? cfg.defaultEmotion : keys[0]}`;
}

/** 把 config.socialV2.voice.tts 归一成确定的形状（缺省值全部在这里，别散落各处）。 */
export function ttsConfig(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  const engine = String(t.engine || 'edge-tts');
  return {
    enabled: t.enabled === true,
    engine,
    pythonPath: String(t.pythonPath || 'python'),
    voice: String(t.voice || 'zh-CN-XiaoyiNeural'),
    rate: String(t.rate ?? ''),
    pitch: String(t.pitch ?? ''),
    volume: String(t.volume ?? ''),
    maxChars: Math.floor(num(t.maxChars, DEFAULT_MAX_CHARS, 10, 300)),
    timeoutMs: Math.floor(num(t.timeoutMs, 45000, 5000, 180000)),
    keepFiles: t.keepFiles === true,
    prefix: String(t.prefix || TTS_PREFIX),
    // ── GPT-SoVITS（engine='gptsovits'）────────────────────────────────
    // api_v2 默认端口 9880；参考音频是**必填**的（零样本模式：一段 5~10 秒
    // 的目标音色 wav + 它的逐字转写）。服务没起/参考音频缺失都会在合成时报错。
    apiBase: String(t.apiBase || 'http://127.0.0.1:9880'),
    refAudioPath: String(t.refAudioPath || ''),
    promptText: String(t.promptText || ''),
    promptLang: String(t.promptLang || 'zh'),
    textLang: String(t.textLang || 'zh'),
    speed: num(t.speed, 1, 0.5, 2),
    // 文本切分策略（api_v2 的 text_split_method）：
    //   cut0 不切 / cut1 凑四句 / cut2 凑50字 / cut3 按中文句号 / cut4 按英文句号 / cut5 按任意标点
    // ⚠️ cut5 是 api_v2 的默认值，但它会在**每个逗号**处切断：一句长话被拆成多个独立合成单元，
    //    每个单元单独生成、各自以句末降调收尾再拼接 —— 听感就是"一顿一顿、句读错乱"。
    // cut3（按中文句号切）最贴语义：一句 = 一个合成单元，句内逗号交模型处理，
    //    句间停顿数与真实句子数一致（实测 4 句 → 4 次停顿）。配合下方 toSpeechText
    //    的换行→句号，一段多行回复的节奏才正常。
    textSplitMethod: String(t.textSplitMethod || 'cut3'),
    // 段间隔（秒）：api_v2 的 fragment_interval 默认 0.3，桥接 2026-11-25 之前从未传过，
    // 于是每个切段后面都硬插 300ms 纯静音 —— 听感就是"说话老是喘气"。
    // 0.12 保留一点句末气口、不再有空洞；0 会显得赶；情绪档可用 fragmentInterval 单独覆盖。
    fragmentInterval: (() => {
      const n = Number(t.fragmentInterval);
      return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.12;
    })(),
    // ── 表现力（2026-11-03）──────────────────────────────────────────────
    // temperature 越高，音高与节奏越"活"、越有起伏，但也越容易不稳；
    // top_k/top_p 收窄采样范围能压住乱调。这三个之前**一个都没传**，
    // api_v2 一直用默认值 temperature=1.0 在跑 —— 所有话都一个味儿的原因之一。
    temperature: num(t.temperature, 0.9, 0.1, 1.5),
    topK: Math.floor(num(t.topK, 12, 1, 100)),
    topP: num(t.topP, 0.95, 0.1, 1),
    repetitionPenalty: num(t.repetitionPenalty, 1.35, 1, 2),
    // 情绪档位表（见上方 EMOTION_DEFS）。空表 = 没有情感能力，行为与旧版完全一致。
    emotionRefs: parseEmotionRefs(t),
    defaultEmotion: String(t.defaultEmotion || ''),
    // ── 兜底拉起（看门狗缺位时的第二条命）──────────────────────────────
    // 正常情况下 scripts/gptsovits-watchdog.mjs 管起停；但它是用户侧启动的，
    // 可能压根没跑（比如这次开机没执行 boot-all）。桥接本身是长期进程，
    // 让它自己 spawn 一次即可自救 —— 不必等用户发现"语音坏了"。
    servicePython: String(t.servicePython || ''),
    serviceWorkDir: String(t.serviceWorkDir || ''),
    serviceConfig: String(t.serviceConfig || 'GPT_SoVITS/configs/tts_infer_dafeiyu.yaml'),
  };
}

/**
 * 把模型输出清洗成「适合念出来」的一句话。
 *
 * 模型回复是给人**看**的（含 markdown、emoji、链接、代码块），
 * 直接丢给 TTS 会把星号、"反引号"、URL 一路念出来，非常出戏。
 */
/** 中文里天然适合断句的连接词：在它们前面补逗号，比按字数硬切自然得多。 */
const BARE_SPLIT_WORDS = [
  '然后', '但是', '可是', '不过', '所以', '因为', '如果', '要是', '而且', '并且',
  '其实', '反正', '就是', '还有', '另外', '结果', '后来', '接着', '于是', '不然',
  '首先', '其次', '最后', '总之', '不然的话', '这样的话', '也就是说'
];

/**
 * 给「全程没有标点」的长句补上句读。
 *
 * 模型有时会输出一长串不带任何标点的话（"你知道吗我今天看到一只猫它一直跟着我"）。
 * 这种文本丢给 TTS，模型只能自己猜停顿位置，容易念成一口气。
 *
 * 只在**连接词前**补逗号 —— 这是天然的分句点，绝不会切断词。
 * 刻意不做"每 N 字硬切"：没有分词器就无法保证切在词边界，
 * 实测会把「它一直」切成「它一，直」、「理清楚」切成「理，清楚」，比不切更糟。
 *
 * @param {string} text
 * @param {object} opts
 *   boost  true = 不设长度门槛，只要出现连接词就断（温柔/低落档用：
 *          一句一顿、边说边停，是这些情绪最明显的句读特征）
 */
function punctuateIfBare(text, { boost = false } = {}) {
  let s = String(text || '');
  if (!s) return s;

  const len = [...s].length;
  const punctCount = (s.match(/[，,。！？；;、…]/g) || []).length;
  if (!boost) {
    // 每 15 字至少一个标点就算合格，不动
    if (punctCount >= Math.max(1, Math.floor(len / 15))) return s;
    // 太短也没必要切
    if (len < 16) return s;
  } else if (len < 8) {
    return s;
  }

  for (const w of BARE_SPLIT_WORDS) {
    // 连接词前补逗号；前面已经是标点或行首时跳过（避免出现双逗号）
    s = s.replace(new RegExp(`(?<=[^，,。！？；;、…\\s])${w}`, 'g'), `，${w}`);
  }
  s = s.replace(/[，,]{2,}/g, '，').replace(/^[，,]+/, '');
  return s;
}

export function toSpeechText(input, maxChars = DEFAULT_MAX_CHARS, { commaBoost = false } = {}) {
  let s = String(input ?? '');
  if (!s.trim()) return { text: '', chars: 0, truncated: false, originalChars: 0 };

  const originalChars = [...s.replace(/\s/g, '')].length;

  s = s.replace(/\r/g, '');
  s = s.replace(/```[\s\S]*?```/g, ' ');            // 代码块整段丢掉，念代码没有意义
  s = s.replace(/`([^`]*)`/g, '$1');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');       // 图片
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');     // 链接只留文字
  s = s.replace(/<?https?:\/\/\S+>?/g, ' ');
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');         // 残留标签
  s = s.replace(/[*_~#>|]+/g, '');                   // markdown 记号
  // emoji / 变体选择符 / 零宽连接符：TTS 读不出来，有的还会念成"表情符号"
  s = s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}]/gu, '');

  // ── 句读修复（此前"一顿一顿念不清"的三个主因）──────────────────────
  // 1) 行首列表序号：「1. 」「2、」「(3)」「①」「一、」——留着会被念成"一点""二点"
  s = s.replace(/^[ \t]*(?:[（(]?\d{1,2}[)）.、]\s*|[①-⑳]\s*|[一二三四五六七八九十]{1,2}[、.．]\s*)/gm, '');
  // 2) 冒号后面紧跟逗号：「：，」这种病句，模型会在这里产生一段多余停顿
  s = s.replace(/([：:；;])[，,、]+/g, '$1');
  // 3) 换行 → 句号。TTS 需要句子边界才能收尾降调；旧实现把换行改成逗号，
  //    导致整段连成一口气、句子永远不会收尾，是句读浑浊的主因。
  s = s.replace(/[ \t]*\n+[ \t]*/g, '。');
  // 3b) 冒号/分号紧贴句号时去掉多余的冒号（「提醒你：。明天」→「提醒你。明天」）
  s = s.replace(/[：:；;]+(?=[。！？])/g, '');
  // 4) 标点归一
  s = s.replace(/[，,]{2,}/g, '，');
  s = s.replace(/。{2,}/g, '。');
  s = s.replace(/[，,、]+。/g, '。');
  s = s.replace(/。[，,、]+/g, '。');
  s = s.replace(/^[，,、。；;\s]+/, '');
  s = s.trim();

  // 5) 全程无标点的长句：补句读，否则模型只能一口气念完
  s = punctuateIfBare(s, { boost: commaBoost });

  let truncated = false;
  const arr = [...s];
  if (arr.length > maxChars) {
    const head = arr.slice(0, maxChars).join('');
    // 优先在句读处收尾，实在找不到才硬切
    const cut = Math.max(
      head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'),
      head.lastIndexOf('，'), head.lastIndexOf('；')
    );
    if (cut >= Math.floor(maxChars * 0.5)) {
      s = head.slice(0, cut + 1);
    } else {
      // 硬切时补一个句号收尾，避免听起来"话没说完就断了"
      s = head.replace(/[，,、]+$/, '') + '。';
    }
    truncated = true;
  }

  // 6) 结尾补句号：给模型一个明确的句子终点，避免尾音拖散
  if (s && !/[。！？…～~]$/.test(s)) s += '。';

  return { text: s, chars: [...s].length, truncated, originalChars };
}
