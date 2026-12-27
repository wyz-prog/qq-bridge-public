// 共享的敏感信息审计正则：桥接回复、MCP 发送、审批/提问文本等统一使用，避免两处维护不一致。
// 拦截本机路径/凭据特征；凭据关键词需带赋值关系才判定，避免误伤正常聊天。
// UNC 的主机/共享名之间只有一个反斜杠；JSON 键名可能带引号。
// 这是内容审计的启发式规则，不能代替会话权限控制或对已知令牌的精确拦截。
//
// 两道内容闸门是**有意互补**的，不是重复实现：
//   ① 这里（启发式）：抓"长得像路径 / 像凭据赋值"的文本，任何一条出站文本都能过；
//   ② KNOWN_AGENT_TOKENS 精确名单（bridge.js）：抓**已知的**会话令牌原文，
//      覆盖 onebotSend / redactKnownTokensOnly 这类刻意不跑 SENSITIVE_RE 的发送路径。
// 为什么第二条不可省：32 位十六进制的裸会话令牌**不匹配**下面的正则（它既不是路径，
// 也没有 token= 这种赋值形态），只有精确名单能拦住它。
// 反过来，**不要**为了让这条正则"顺带"覆盖裸 32-hex 而往里加 [0-9a-f]{32}：
// 表情 md5、图片 URL、消息里的十六进制串本身就是 32-hex，加进去会把正常的表情包与消息
// 整条拦掉/打码（误伤面远大于收益）。要收紧令牌泄漏，请走精确名单那条路。
//
// 2026-10-26 安全测试追加：带厂商前缀的裸 API Key（无赋值形态，如 `cat` 密钥文件后
// 直接粘贴原文）此前全部放行——DashScope/DeepSeek/OpenAI 的 key 都是 sk- 开头，
// 不匹配任何已有分支。这里只加**有明确厂商前缀**的裸 key 特征，lookbehind 排除
// 字母/数字/下划线/连字符/斜杠前缀，避免误伤 task-xxx 这类单词和 URL 路径段。
// 智谱 key 是 `id.secret` 两段式、无稳定前缀，泛化拦截会误伤，仍只能靠赋值分支兜底。
export const SENSITIVE_RE = /((?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'<>|]+|\\\\[^\\\s"'<>|]+\\[^\s"'<>|]+|(?<![A-Za-z0-9])(?:\/home\/|\/Users\/|\/etc\/|\/var\/|\/root\/)[^\s"'<>|]*|(?<![A-Za-z0-9_\-\/])sk-[A-Za-z0-9_\-]{20,}|(?<![A-Za-z0-9_\-\/])ghp_[A-Za-z0-9]{30,}|(?<![A-Za-z0-9_\-\/])AKIA[A-Z0-9]{16}|(?:token|密码|密钥|口令|password|passwd|secret|api[_-]?key|authorization|bearer|access[_-]?key|credential)["']?(?:\s*(?:[:=：]|是|为)\s*["']?[^\s，。；、"']{3,}|\s+[A-Za-z0-9_\-./]{3,}))/i;

// ── 路径「软化」：改写而不是丢弃 ────────────────────────────────────────────
//
// 2026-10-30 实证缺陷：小吉会把写在屋里的东西以 Markdown 链接形式发给老大，例如
//
//     [门.md](</home/user\.dsh\worlds\default\room\门.md>)
//
// 这类文本命中上面正则的路径分支，而调用方（bridge.auditAndSend）的原逻辑是
// **整条回复直接丢弃**、只发一句「被安全策略拦截」—— 于是正常聊天内容连同链接一起消失，
// 老大在 QQ 里只看到那条提示（他称之为「错码」）。实测 802 个 turn 里 22 个含路径特征，
// 其中 16 个（73%）都在 Markdown 链接里，指向的是她自己的屋子、日记与头像。
//
// 判断：**这里是改写场景，不是拦截场景**。QQ 里点不开本机路径，群友看到一串
// `/home/user 既没有用，也确实是泄露；但为此把整段话吞掉属于过度反应。
// 所以拆成两层：
//   ① 本函数把「本地路径」就地改写成可读文本（链接只留锚文本），内容照常发出；
//   ② 改写后仍命中 SENSITIVE_RE 的（sk-/ghp_/AKIA/凭据赋值/会话令牌）**照旧整条拦**。
//
// 边界（刻意保留的硬拦）：
//   · 只处理**路径形态**，不碰任何凭据特征 —— 凭据一条都不能发；
//   · 只改写本机/家目录/UNC 路径，普通 https 链接与普通文字不动；
//   · 锚文本为空时不臆造内容，退回文件名（去扩展名），再不行才给 `[本地文件]`。
const LOCAL_PATH_ONLY_RE = /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'<>|]+|\\\\[^\\\s"'<>|]+\\[^\s"'<>|]+|(?<![A-Za-z0-9])(?:\/home\/|\/Users\/|\/etc\/|\/var\/|\/root\/)[^\s"'<>|]*/i;

/** 这段文本是否为本机/家目录/UNC 路径（不含凭据判定）。 */
export function looksLikeLocalPath(text) {
  return LOCAL_PATH_ONLY_RE.test(String(text ?? ''));
}

/**
 * 把本地路径改写成可读文本。**不删除内容，只替换形态。**
 *
 * @param {string} text 原始出站文本
 * @returns {{ text: string, changed: boolean }} 改写结果与是否发生过改写
 */
export function softenLocalPaths(text) {
  const raw = String(text ?? '');
  if (!raw) return { text: raw, changed: false };
  let changed = false;
  let s = raw;

  // ① Markdown 链接：[锚文本](<path>) / [锚文本](path)
  //    只处理「目标确实是本地路径」的链接；http(s)、mailto、锚点等一律原样保留。
  //    前面的 `!` 一并吃掉：图片语法 `![新头像](<path>)` 改写后应只剩「新头像」，
  //    留着 `!` 会变成 `!新头像` 这种半截语法。
  s = s.replace(/!?\[([^\]\n]*)\]\(\s*<([^>\n]*)>\s*\)|!?\[([^\]\n]*)\]\(([^)\s]*)\)/g, (whole, a1, t1, a2, t2) => {
    const anchor = String(a1 ?? a2 ?? '');
    const target = String(t1 ?? t2 ?? '').trim();
    if (!target || !looksLikeLocalPath(target)) return whole;
    changed = true;
    
    // 增强的锚文本处理
    const label = anchor.replace(/\s+/g, ' ').trim();
    if (label) {
      // 检查锚文本是否包含敏感信息，如果包含则也需要处理
      if (SENSITIVE_RE.test(label)) {
        return extractSafeLabel(label);
      }
      return label;
    }
    
    // 锚文本为空：退回文件名（去扩展名），再不行给占位
    return extractFileName(target) || '[本地文件]';
  });

  // ② 散落在正文里的绝对路径（不在链接语法内的）
  s = s.replace(new RegExp(LOCAL_PATH_ONLY_RE.source, 'gi'), () => {
    changed = true;
    return '[本地文件]';
  });

  // ③ 清掉改写后残留的空链接外壳（例如 [](<path>) 变成空串后留下的边角空白）
  if (changed) s = s.replace(/[ \t]{2,}/g, ' ').trim();

  return { text: s, changed };
}

/**
 * 从锚文本中提取安全的标签，移除敏感信息
 */
function extractSafeLabel(label) {
  // 移除可能的路径片段
  let safeLabel = label.replace(/(?:[A-Za-z]:[\\/]|\\\\|\/[a-z]\/Users\/|\/home\/|\/Users\/|\/etc\/|\/var\/|\/root\/)[^\s"'<>|]*/gi, '');
  
  // 移除凭据信息
  safeLabel = safeLabel.replace(/(?:token|密码|密钥|口令|password|passwd|secret|api[_-]?key|authorization|bearer|access[_-]?key|credential)["']?(?:\s*(?:[:=：]|是|为)\s*["']?[^\s，。；、"']{3,}|\s+[A-Za-z0-9_\-./]{3,})/gi, '***');
  
  // 清理多余空格并返回
  return safeLabel.replace(/\s+/g, ' ').trim() || '[文件]';
}

/**
 * 从路径中提取安全的文件名
 */
function extractFileName(path) {
  const base = path.split(/[\\/]/).filter(Boolean).pop() || '';
  const stem = base.replace(/\.[^.\\/]+$/, '');
  
  // 检查文件名是否包含敏感信息
  if (SENSITIVE_RE.test(stem)) {
    return '[文件]';
  }
  
  return stem || '[本地文件]';
}

