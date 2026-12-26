// 小吉「顺手小修」内核（2026-12-14）
//
// 定位：她偶尔看见一个简单小毛病，用一句话问老大要不要她顺手弄掉；
// 她自己不拿主意、更不动手改仓库。这个文件只做判断和说话，零 I/O，全部可测。
//
// 为什么 fixable 只放两类（边界是硬的，别放宽）：
//   1) path-missing：日志里「文件不存在 / ENOENT / cannot find」，且路径看起来像笔误
//      （和常见词只差一个字符、或只是大小写 / 单复数不符）；
//   2) unknown-key：配置里多写了一个不存在的键。
//   其余（语法错误、测试红、认不出的东西）她判断力不够，一律 fixable:false，
//   不假装能修——认不出就别伸手，这是她「不装懂」的那一面。
//
// 铁律：任何坏输入（null / 数字 / 空串 / 数组）都不许抛错，一律降级成 unknown。

const KNOWN_WORDS = [
  'doubao', 'config', 'log', 'state', 'src', 'scripts', 'data', 'note', 'notes',
  'playground', 'handy', 'autonomous', 'audit', 'bridge', 'package', 'readme',
  'session', 'memory', 'schedule', 'backup', 'queue', 'ledger'
];

// 发问排序：同类里先报最确定的。path-missing 比 unknown-key 更具体，排前面。
export const KIND_ORDER = Object.freeze({
  'path-missing': 0,
  'unknown-key': 1,
  'permission': 2,
  'syntax': 3,
  'test-red': 4,
  'unknown': 5
});

// 动作词 → 人话：audit 里 action=draw，开口要说「我画画」，不能直译
const ACTION_VERB = Object.freeze({
  draw: '画画',
  sing: '唱歌',
  write: '写文件',
  read: '读文件'
});

export const DEFAULT_MIN_GAP_MS = 20 * 60 * 60 * 1000; // 一天最多一条，默认按 20 小时节流
export const DEFAULT_WHITELIST = Object.freeze([
  'state/autonomous/playground/', // 她自己的游乐场
  'state/autonomous/handy/'       // 她自己留草稿、留痕的地方
]);

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const cur = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : Math.min(prev, cur, dp[j - 1]) + 1;
      prev = cur;
    }
  }
  return dp[n];
}

// 从一行日志里抠出可疑目标：引号包着的路径 > 带分隔符的裸路径 > 单独一个词
function extractTarget(text) {
  if (typeof text !== 'string' || !text) return '';
  const quoted = text.match(/[`'"]([^`'"]{2,120})[`'"]/);
  if (quoted && (/[\\/]/.test(quoted[1]) || /\.(json|js|mjs|log|md|txt|patch)$/i.test(quoted[1]))) {
    return quoted[1];
  }
  const bare = text.match(/[A-Za-z0-9_.-]+[\\/][A-Za-z0-9_./\\-]+/);
  if (bare) return bare[0];
  const word = text.match(/\b[A-Za-z]{4,20}\b/);
  return word ? word[0] : '';
}

// 笔误判定：逐段和常见词比，等号是拼对了，差一个字符 / 大小写 / 单复数才算笔误
function findTypo(token) {
  const t = String(token || '').toLowerCase();
  const segs = t.split(/[\\/]+/).filter(Boolean);
  for (const seg of segs) {
    // 比较前先剥扩展名：notee.md 要能对到 note，而不是被 .md 拖成距离 4
    const bare = seg.replace(/\.(json|js|mjs|log|md|txt|patch)$/i, '');
    for (const word of KNOWN_WORDS) {
      if (bare === word) break; // 这一段没问题，看下一段
      if (bare === word.toLowerCase()) return { bad: seg, fix: word, kind: 'case' };
      // 单复数差异不判笔误：backups/ 本身就是真目录，没有 FS 核对时复数太容易误报
      if (bare === `${word}s` || bare === `${word}es`) continue;
      if (levenshtein(bare, word) <= 1) return { bad: seg, fix: word, kind: 'typo' };
    }
  }
  return null;
}

// 从报错路径里取所在目录名当「写不进哪」的短标签：
// <系统公共目录>\DSH-Playground\draw-x.png → DSH-Playground
function dirLabel(pathStr) {
  const segs = normalizePath(pathStr).split('/').filter(Boolean);
  return segs.length >= 2 ? segs[segs.length - 2] : (segs[0] || '');
}

/**
 * classifyBug({text, source, action}) → {kind, fixable, offerable, snippet, target, hints, source}
 * kind: 'path-missing' | 'unknown-key' | 'permission' | 'syntax' | 'test-red' | 'unknown'
 * fixable 只有 path-missing（像笔误）与 unknown-key 为 true；
 * permission（EPERM/EACCES 写不进）fixable:false 但 offerable:true——
 * 她自己改不了权限，不等于不该开口要一个写权限。
 */
export function classifyBug(input = {}) {
  const safe = typeof input === 'object' && input !== null ? input : {};
  const text = typeof safe.text === 'string' ? safe.text : '';
  const source = typeof safe.source === 'string' ? safe.source : '';
  const action = typeof safe.action === 'string' ? safe.action : '';
  const snippet = text.trim().slice(0, 120);
  const base = { snippet, target: '', hints: [], source, offerable: false };

  if (/SyntaxError|Unexpected\s+(token|identifier|string)/i.test(text)) {
    return { ...base, kind: 'syntax', fixable: false };
  }
  if (/\bFAIL\b|✖|✗|断言失败|AssertionError/i.test(text)) {
    return { ...base, kind: 'test-red', fixable: false };
  }
  const permMatch = text.match(/(EPERM|EACCES|permission denied|Access is denied|拒绝访问|权限不足)/i);
  if (permMatch) {
    const target = extractTarget(text);
    return {
      ...base,
      kind: 'permission',
      fixable: false,
      offerable: true,
      target,
      hints: [{ type: 'permission', err: permMatch[1], path: target, action }]
    };
  }
  if (/ENOENT|文件不存在|cannot find|no such file|找不到(文件|路径|模块)/i.test(text)) {
    const target = extractTarget(text);
    const typo = target ? findTypo(target) : null;
    return {
      ...base,
      kind: 'path-missing',
      fixable: !!typo,
      target,
      hints: typo ? [{ type: typo.kind, bad: typo.bad, fix: typo.fix }] : []
    };
  }
  const keyMatch =
    text.match(/Unknown option\s+['"]?([\w.-]+)['"]?/i) ||
    text.match(/未识别(?:的)?(?:字段|配置项|键)\s*[:：]?\s*['"]?([\w.-]+)/) ||
    text.match(/unknown (?:config )?key\s+['"]?([\w.-]+)['"]?/i) ||
    text.match(/unrecognized option\s+['"]?([\w.-]+)['"]?/i) ||
    text.match(/多余(?:的)?(?:配置)?键\s*[:：]?\s*['"]?([\w.-]+)/);
  if (keyMatch) {
    return {
      ...base,
      kind: 'unknown-key',
      fixable: true,
      target: keyMatch[1],
      hints: [{ type: 'extra-key', key: keyMatch[1] }]
    };
  }
  return { ...base, kind: 'unknown', fixable: false };
}

/**
 * composeOffer({bugs, at, presence}) → 一句话（≤60 字，第一人称、口语、不用敬语、不说"作为AI"）
 * 候选顺序：fixable 优先（能顺手代劳），其次 offerable（不能修但该开口求助）；
 * 多个 bug 只报最确定的一条；没有可开口的就返回空串，不硬找话说。
 */
export function composeOffer({ bugs = [], at = Date.now(), presence = '' } = {}) {
  const candidates = (Array.isArray(bugs) ? bugs : [])
    .filter((b) => b && (b.fixable || b.offerable))
    .sort((a, b) =>
      Number(b.fixable) - Number(a.fixable) ||
      Number(b.offerable) - Number(a.offerable) ||
      (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)
    );
  const pick = candidates[0];
  if (!pick) return '';
  const where = presence || pick.source || '日志';
  if (pick.kind === 'path-missing') {
    const bad = pick.hints?.[0]?.bad || pick.target || '那个路径';
    return `老大，${where}里那个${bad}好像打错了，要我顺手改掉不？`;
  }
  if (pick.kind === 'unknown-key') {
    const key = pick.hints?.[0]?.key || pick.target || '多余的键';
    return `老大，${where}里多了个${key}，要不要我顺手清掉？`;
  }
  if (pick.kind === 'permission') {
    const verb = ACTION_VERB[pick.hints?.[0]?.action] || pick.hints?.[0]?.action || '这事';
    const dir = dirLabel(pick.target) || where;
    const err = pick.hints?.[0]?.err || 'EPERM';
    return `老大，我${verb}老是写不进${dir}（${err}），是不是少给我一个写权限？`;
  }
  return '';
}

/**
 * shouldOffer({lastOfferAt, at, minGapMs}) → 一天最多一条，默认 minGapMs=20 小时。
 * 没有历史就放行；时间戳坏了不抛错，按没有历史处理。
 */
export function shouldOffer({ lastOfferAt, at = Date.now(), minGapMs = DEFAULT_MIN_GAP_MS } = {}) {
  const now = Number(at);
  if (!Number.isFinite(now)) return false;
  const last = Number(lastOfferAt);
  if (!Number.isFinite(last)) return true;
  const gap = Number(minGapMs);
  const effective = Number.isFinite(gap) && gap >= 0 ? gap : DEFAULT_MIN_GAP_MS;
  return now - last >= effective;
}

function normalizePath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/**
 * planSmallFix({bug, whitelist}) → {allowed, target, draft}
 * 白名单只有 state/autonomous/playground/** 与 state/autonomous/handy/**；
 * 白名单外一律 allowed:false，draft 只是文本建议，不动手。
 */
export function planSmallFix({ bug, whitelist = DEFAULT_WHITELIST } = {}) {
  const list = Array.isArray(whitelist) && whitelist.length ? whitelist : DEFAULT_WHITELIST;
  if (bug && bug.kind === 'permission') {
    return { allowed: false, target: bug.target || '', draft: '这是写权限的事，我自己改不了，得老大开口给' };
  }
  if (!bug || !bug.fixable || !bug.target) {
    return { allowed: false, target: bug?.target || '', draft: '这条得你点头我才动' };
  }
  const target = normalizePath(bug.target);
  const allowed = list.some((prefix) => target.startsWith(normalizePath(prefix)));
  if (allowed) {
    if (bug.kind === 'path-missing') {
      const bad = bug.hints?.[0]?.bad || '?';
      const fix = bug.hints?.[0]?.fix || '?';
      return { allowed: true, target, draft: `草稿：把 ${target} 里的 ${bad} 改成 ${fix}，只写草稿没动文件` };
    }
    return { allowed: true, target, draft: `草稿：删掉多余的键 ${bug.target}，只写草稿没动文件` };
  }
  if (bug.kind === 'unknown-key') {
    return { allowed: false, target, draft: `这是配置里多出来的键 ${target}，得你点头我才动` };
  }
  const top = target.split('/').filter(Boolean)[0] || '这处';
  return { allowed: false, target, draft: `这条在 ${top}/ 下，得你点头我才动` };
}
