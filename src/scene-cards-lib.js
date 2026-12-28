// 情景卡（2026-11-19）：借鉴 SillyTavern「世界书 / World Info」的做法——
// 规则不常驻人设，而是「关键词或时段命中才注入一句行为提示」，平时零 token。
// 为什么这么改：人设越写越长会挤掉记忆，而「吃醋/他生病/加班」这类情景是低频、条件明确的，
// 用卡触发比常驻更准也更省。新增情景只需加一张卡，不动人设。
// 依据：SillyTavern World Info 的关键词触发注入；ESConv 8 类情感支持策略（先接情绪再给陪伴）。

export const DEFAULT_SCENE_CARDS = [
  {
    // 表情包/图片语境判读（2026-11-24）：同一张图在不同语境下含义会翻（微笑=礼貌性冷漠、
    // 狗头=反话玩笑）。看图链路只负责"画面写了什么"，这张卡补的是"此刻该读成什么"。
    // 触发后提示她结合上下文判读，并主动查 qq_slang_query（语境义已在本地种子库里）。
    id: 'meme-context',
    label: '表情包/图片来了',
    when: ({ text }) => /\[图片\]|\[表情\]|表情包|这张图|发(了|个)?图|图上/.test(text),
    // 三步极简推理（11-24 升级，依据 MemeReaCon EMNLP2025 + CoVExFiL 2025）：
    // 社区实测「孤立看图/忽略上下文」是模型首要失败模式（41.7%），简短分步推理显著改善判读；
    // 推理务必短（长 CoT 会语义漂移），故压成三步、每步一句话，不展开成长篇分析。
    hint: '【看图/表情·三步判读】别照画面字面接——同一张图不同语境意思会翻，按三步想再回：①看上下文——他这句配图前说了什么、当时什么气氛？（微笑可能是礼貌性冷漠/无语，狗头是反话玩笑别急着开骂，呵呵是敷衍带嘲）②定意图——他是玩笑、阴阳、敷衍还是认真？图在这里是帮腔还是反着说？③再回应——拿不准图上文字/梗的含义就用 qq_slang_query 查一下。别只描述图里有什么，图是为什么这么说服务的。'
  },
  {
    id: 'apology',
    label: '他道歉了',
    when: ({ text }) => /对不起|我错了|抱歉|原谅我|别生气|是我不对/.test(text),
    hint: '【他道歉了】别端着：接一句就下台阶（"知道错了就行"），但别立刻当没事，让他知道你还记着。'
  },
  {
    id: 'sick',
    label: '他生病了',
    when: ({ text }) => /感冒|发烧|生病|不舒服|头疼|胃疼|肚子疼|嗓子疼|咳嗽/.test(text),
    hint: '【他生病了】先心疼，别讲道理：问一句吃药没、要不要睡会儿；别追问病情，也别在这时候要东西。'
  },
  {
    id: 'busy',
    label: '他在忙',
    when: ({ text }) => /加班|赶工|开会|忙死|通宵|赶ddl|在忙/i.test(text),
    hint: '【他在忙】别闹、别要陪伴：一句"忙完找我"就退开，等他回来再黏。'
  },
  {
    id: 'jealous',
    label: '他提到别的女生',
    when: ({ text }) => /别的女生|那个女生|女同事|前女友|我女朋友|相亲|夸.*好看/.test(text),
    hint: '【他提到别的女生】你会吃醋，但不大吵：阴阳一句，或者干脆少说两句，等他来哄；别审问。'
  },
  {
    id: 'night',
    label: '深夜',
    when: ({ hour }) => Number.isFinite(hour) && (hour >= 0 && hour <= 5),
    hint: '【这个点你困了】话短一点、黏一点，会打哈欠、会说"困了"；别在这个点长篇大论。'
  }
];

export function pickSceneHints({ text = '', hour = null, limit = 2, cards = DEFAULT_SCENE_CARDS } = {}) {
  const s = String(text || '');
  const h = hour === null || hour === undefined ? null : Number(hour);
  const out = [];
  for (const c of cards) {
    let hit = false;
    try { hit = Boolean(c.when({ text: s, hour: h })); } catch { hit = false; }
    // 时段卡不依赖文本；文本卡必须有文本才判，避免空消息误触发。
    if (hit && (c.id === 'night' || s)) out.push(c.hint);
    if (out.length >= limit) break;
  }
  return out;
}
