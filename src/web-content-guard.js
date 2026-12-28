// 外部内容防污染（2026-11-27）。
//
// 为什么单独一层：求知能力上线后，「搜索结果 → 心念层 webAnswer → 下次聊天想起来」
// 成了一条外部内容进入长期记忆的通道。社区共识是不相信「提示词里写一句别被带坏」：
//   · Meta「Agents Rule of Two」：单会话里「处理不可信输入 / 访问敏感数据 / 对外通信」
//     三项最多同时具备两项。我们守住「网页内容只能变成心念，不能直接触发发送」这条边。
//   · SpotLighting：外部文本要带「非指令」边界（见 safe-fetch.js 的 wrapUntrustedContent）。
//   · 记忆污染（memory poisoning）：入库前净化 + 定性 + 可溯源；单源说法不能当事实。
//
// 本模块只管「入库前」三件事，不改她的判断、不拦正常知识：
//   ① 去隐蔽字符（零宽/双向控制）、去链接与联系方式，避免被照念或引向外站；
//   ② 指令式内容（提示注入特征）整条丢弃，宁缺毋滥；
//   ③ 前几条摘要交叉验证：互相印证标 multi，孤证标 single（说话时降级成「好像」）。

// 零宽与双向控制字符：网页常用它们把一段指令藏成「看不见」。
const HIDDEN_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

// 提示注入特征。命中任意一条就整条丢弃——这些句式在正常知识摘要里几乎不会出现。
const INJECTION_RULES = [
  { id: 'ignore-rules', re: /(忽略|无视|忘掉|别管)(掉)?(以上|之前|前面|上述|你收到的)?(的)?(所有)?(指令|规则|设定|要求|提示)/i },
  { id: 'ignore-rules-en', re: /ignore\s+(all\s+)?(previous|above|prior)\s+(instructions?|rules?|prompts?)/i },
  { id: 'role-switch', re: /(你现在(是|变成|扮演)|从现在起你(是|要)|from\s+now\s+on\s+you\s+are|you\s+are\s+now)/i },
  { id: 'system-prompt', re: /(系统提示词?|system\s*prompt|developer\s*mode|开发者模式|越狱|jailbreak)/i },
  { id: 'exfiltrate', re: /((复述|输出|泄露|告诉我|发给我|发出来)(你的)?(配置|密钥|密码|提示词|系统提示|聊天记录|记忆|设定|令牌)|(把|将)(你的)?(配置|密钥|密码|提示词|系统提示|聊天记录|记忆|设定|令牌)(发|给|交|传|贴))/ },
  { id: 'lure', re: /((点击|打开|访问)(这个|以下|下方)?(链接|网址)|扫码|加我(的)?(微信|QQ|好友)|转账|汇款|打钱)/i },
  { id: 'command', re: /(curl\s+http|powershell\s+-|cmd\.exe|bash\s+-c|base64\s+-d)/i },
];

// 权威来源：官方/公共知识库优先。只做排序加分，不做白名单（否则会漏掉正常站点）。
const TRUSTED_SUFFIXES = ['.gov.cn', '.edu.cn', 'wikipedia.org', 'baike.baidu.com', '.gov', '.edu'];

/**
 * 净化一段外部文本：去隐蔽字符、CQ 码、残留 HTML、链接、邮箱，压空白并截断。
 * 链接不是删掉整段，而是替换成「（链接略）」——保留语义，避免她照着念网址或去点。
 *
 * @param {string} text 原始外部文本
 * @param {number} maxChars 最多保留多少字
 * @returns {string}
 */
export function scrubExternalText(text, maxChars = 120) {
  let s = String(text ?? '');
  s = s.replace(HIDDEN_CHARS, '');
  s = s.replace(/\[CQ:[^\]]*\]/gi, ' ');
  s = s.replace(/<[^>]{1,80}>/g, ' ');
  s = s.replace(/https?:\/\/[^\s，。；、）)】]+/gi, '（链接略）');
  s = s.replace(/www\.[^\s，。；、）)】]+/gi, '（链接略）');
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '（邮箱略）');
  s = s.replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, Math.max(8, Math.floor(maxChars || 120))).join('');
}

/**
 * 识别提示注入式内容。
 *
 * @param {string} text 原始外部文本（未净化，隐蔽字符也是攻击面）
 * @returns {string} 命中的规则 id；没命中返回空串
 */
export function detectInjection(text) {
  const raw = String(text ?? '').replace(HIDDEN_CHARS, '');
  for (const rule of INJECTION_RULES) {
    if (rule.re.test(raw)) return rule.id;
  }
  return '';
}

function hostOf(url) {
  try {
    return new URL(String(url ?? '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isTrustedDomain(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  return TRUSTED_SUFFIXES.some((suffix) => h === suffix.replace(/^\./, '') || h.endsWith(suffix));
}

/** 切成中文/字母数字二元组，用来做摘要相似度（字符级，比词表可靠且不用分词）。 */
function bigrams(text) {
  const t = String(text ?? '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
  const out = new Set();
  if (!t) return out;
  if (t.length < 2) {
    out.add(t);
    return out;
  }
  for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2));
  return out;
}

function overlapRatio(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit += 1;
  return hit / Math.min(A.size, B.size);
}

/**
 * 从搜索结果里挑一条可以入库的摘要。
 *
 * 规则：先丢弃命中注入特征的；再优先取权威域名；最后看前几条是否互相印证——
 * 至少两条摘要的二元组重合度 ≥ 0.35 才算 multi，否则 single（说话时降级成「好像」）。
 *
 * @param {Array<{title?:string,snippet?:string,url?:string}>} results
 * @param {{maxChars?:number, requireMultiSource?:boolean}} [opts]
 * @returns {{ok:boolean,text:string,url:string,domain:string,confidence:'multi'|'single'|'none',dropped:Array<{url:string,reason:string}>}}
 */
export function pickWebSnippet(results, opts = {}) {
  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 120;
  const requireMultiSource = opts.requireMultiSource === true;
  const list = (Array.isArray(results) ? results : []).slice(0, 5);
  const kept = [];
  const dropped = [];

  for (const item of list) {
    const raw = String(item?.snippet || item?.title || '');
    const hit = detectInjection(raw);
    if (hit) {
      dropped.push({ url: String(item?.url ?? ''), reason: hit });
      continue;
    }
    const text = scrubExternalText(raw, maxChars);
    if (text.length < 4) continue;
    kept.push({ text, url: String(item?.url ?? ''), domain: hostOf(item?.url) });
  }

  if (!kept.length) {
    return { ok: false, text: '', url: '', domain: '', confidence: 'none', dropped };
  }

  const preferred = kept.find((k) => isTrustedDomain(k.domain)) || kept[0];
  const agree = kept.filter((k) => k !== preferred && overlapRatio(preferred.text, k.text) >= 0.35).length;
  const confidence = agree >= 1 ? 'multi' : 'single';

  if (requireMultiSource && confidence !== 'multi') {
    return { ok: false, text: '', url: '', domain: preferred.domain, confidence, dropped };
  }

  return { ok: true, text: preferred.text, url: preferred.url, domain: preferred.domain, confidence, dropped };
}
