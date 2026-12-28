// 注入搬家（B1）：把「常驻块」从每轮 user message 搬进 DSH 的 system prompt section。
//
// 为什么（2026-12-25 查实，见 docs/压缩与注入架构方案-20261224.md B 线）：
//   我们原来把这些常驻文字当**用户消息**每轮发出去（[repeat-inject] 首轮 12220 字）。
//   社区 dsh-agent-persona 的 README 把这件的后果写明了：以 user message 到达的"规则"，
//   模型可以当成"建议"。DSH 原生做法是 system prompt section（本机已装 her-inject 插件，
//   读 /srv/qq-bridge\state\inject\<kind>.md 常驻注入）。
//
// 本模块只干三件事，都在投递出口这一层做，不碰内容的生产者：
//   ① tag()：给要搬的块套上内部标记 ⟦HI:name⟧ … ⟦/HI⟧（生产者那边只改一行）
//   ② migrate()：把标记块抠出来写进 state/inject/<kind>.md，正文里换一句指针
//   ③ 标记永远不进模型：开关关着时 migrate 只剥标记、块留在原位（等于零行为变更）
//
// 开关：cfg.socialV2.herInjectMigration === true 才真的搬。
// 回滚：把开关置 false（或删掉这个字段），下一轮就回到"用户消息里发"。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { venueOf } from '../bridge-pure-utils-misc.js';

export const HI_OPEN = '⟦HI:';   // 形如 ⟦HI:ourMemory⟧
export const HI_END = '⟦/HI⟧';    // 块结束
const NAME_RE = /⟦HI:([A-Za-z]+)⟧/g;

// 允许搬的块名：白名单，避免哪天别的块被误套标记就整段搬走。
export const MIGRATABLE = ['ourMemory', 'constitution', 'chatDir', 'sticker', 'bondTone'];

// 指针文案：块从正文里消失时告诉她"这些还在，只是换了地方"。
// 不写这句她会以为规矩失效——12-24 的 repeat-inject 省略段踩过同款坑。
const POINTER = '【常驻条款已在系统提示里】你的人格、底线、我们之间的事、表情与窗口这些长期条款，这一轮不再贴在你消息末尾，它们已经在你自己的设定里常驻、没有被取消。别因为这里看不见就换一种口气，也别把它们当"读过的文档"复述。';

export function tag(name, text) {
  const body = String(text || '');
  if (!body) return '';
  if (!MIGRATABLE.includes(name)) return body;
  return `${HI_OPEN}${name}⟧${body}${HI_END}`;
}

export function hasMarks(text) {
  const s = String(text || '');
  return s.includes(HI_OPEN) && s.includes(HI_END);
}

// 抠出所有标记块。返回 rest（去掉标记块后的正文）与 blocks（name → 正文）。
// 设计上故意只认成对标记：半个标记（生成侧写坏）就整段不动、原样留着，
// 少省一次 token，好过她这轮真的看不见自己的规矩。
export function extract(text) {
  const s = String(text || '');
  const blocks = {};
  let rest = '';
  let i = 0;
  NAME_RE.lastIndex = 0;
  for (;;) {
    NAME_RE.lastIndex = i;
    const m = NAME_RE.exec(s);
    if (!m) { rest += s.slice(i); break; }
    const name = m[1];
    const bodyStart = m.index + m[0].length;
    const bodyEnd = s.indexOf(HI_END, bodyStart);
    if (bodyEnd < 0) { rest += s.slice(i); break; } // 没闭合：整段保留
    const body = s.slice(bodyStart, bodyEnd);
    rest += s.slice(i, m.index);
    if (MIGRATABLE.includes(name) && body.trim()) {
      blocks[name] = (blocks[name] ? `${blocks[name]}\n\n` : '') + body.trim();
    } else {
      rest += body; // 白名单外的块：脱掉标记，内容原位留着
    }
    i = bodyEnd + HI_END.length;
  }
  rest = rest.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  return { rest, blocks };
}

// 只剥标记、不搬块（开关关着、或搬家失败兜底时走这条）：
// 块的内容一个字符都不能少，否则她那一轮真的看不见自己的规矩。
export function stripMarks(text) {
  return String(text || '').replace(/⟦HI:[A-Za-z]+⟧/g, '').replace(/⟦\/HI⟧/g, '');
}

// ── B3（2026-12-25）：直写版 ───────────────────────────────────────────────
// 上面 tag/extract 那条路是「先把全文拼进 prompt，再正则抠出来换成指针」。
// B1 上线后每轮都要拼一次全文、再抠一次，纯属自己给自己加活；标记一旦漏剥还会漏到出站文本里。
// stash() 把这跳去掉：要搬的块直接写文件，prompt 里只留一句指针，没有中间态。
//   返回值语义（调用方直接拼即可）：
//     · 开关关 / 非白名单 / 空内容 / 写盘失败 → 原样返回正文（零行为变更优先）
//     · 内容与上次相同 → ''（这轮一个字都不用发，比 B1 更省）
//     · 该 kind 本进程第一次真的搬走 → POINTER（告诉她条款还在，只是换了地方）
// 回滚：cfg.socialV2.herInjectMigration 置 false 或删掉，下一轮就回到全文照发。
const stashCache = new Map();   // `${kind}:${name}` → 上次写盘的内容
const pointerShown = new Set(); // 已发过指针的 kind

export function stash(name, text, key, cfg) {
  const body = String(text || '');
  if (!MIGRATABLE.includes(name)) return body;
  if (cfg?.socialV2?.herInjectMigration !== true) return body;
  const kind = kindOf(key);
  // 键带 key：chatDir/sticker 这类按会话生成的块，换会话后不能命中上一个会话的缓存
  const ck = `${kind}:${key}:${name}`;
  if (!body) {
    // 这轮没内容：清掉文件里上一轮的同名块，别让旧条款留在常驻 section 里
    if (stashCache.get(ck) === '') return '';
    try {
      mergeWrite(injectDir(), kind, { [name]: '' });
      stashCache.set(ck, '');
    } catch { /* 写盘失败不挡正文：下一轮有内容再补写 */ }
    return '';
  }
  if (stashCache.get(ck) === body) return '';
  try {
    mergeWrite(injectDir(), kind, { [name]: body });
    stashCache.set(ck, body);
  } catch {
    return body; // 写盘失败就把正文留在原位：少省一次 token，好过她这轮看不见规矩
  }
  if (pointerShown.has(kind)) return '';
  pointerShown.add(kind);
  return POINTER;
}

export function kindOf(key) {
  const v = venueOf(key);
  if (v.kind === 'private') return 'private';
  if (v.kind === 'group') return 'group';
  return 'home';
}

export function injectDir() {
  // 默认值按本文件位置推仓库根（src/reply/ → ../../state/inject），不再写死 '/srv/\qq-bridge\\...'：
  // 写死的话别人在自己的检出里跑会去写作者的盘，干净检出/CI 上更是指向不存在的目录。
  // 想换位置就设 HER_INJECT_DIR。
  return process.env.HER_INJECT_DIR
    || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'state', 'inject');
}

// 写文件：一个 kind 一份 md。顺序固定，方便她读，也方便人肉 diff。
const ORDER = ['constitution', 'bondTone', 'ourMemory', 'chatDir', 'sticker'];
const TITLE = {
  constitution: '底线（宪法摘要）',
  bondTone: '和老大的相处基调',
  ourMemory: '我们之间的事',
  chatDir: '你的窗口',
  sticker: '表情与画面',
};

export function renderFile(blocks) {
  const lines = ['以下是你自己的长期条款，常驻在你的设定里（不是别人转述，也不是这轮的任务）。', ''];
  ORDER.forEach((name) => {
    const body = blocks[name];
    if (!body) return;
    lines.push(`## ${TITLE[name] || name}`, '', body.trim(), '');
  });
  return lines.join('\n').trim() + '\n';
}

// 合并写：只覆盖本次真的拿到的块，缺的块保留文件里旧内容（进程刚起来那一轮可能只带一半）。
export function mergeWrite(dir, kind, blocks) {
  const file = path.join(dir, `${kind}.md`);
  let prev = {};
  try {
    // 只做"块级合并"，把旧文件按顶层块标题拆回来。顶层标题必须命中 TITLE
    // 白名单；正文里内嵌的 `## ` 小标题不算分隔——否则内嵌标题后的整段会被
    // 当成未知节丢弃（2026-12-27 审查 0fff7eb：ourMemory 正文 `line1\n## sub\nline2` 回读时 line2 永久丢失）。
    const old = fs.readFileSync(file, 'utf8');
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const titleRe = new RegExp(
      '^## (' + Object.values(TITLE).map(esc).join('|') + ')\\s*$', 'gm'
    );
    const byTitle = new Map(Object.entries(TITLE).map(([name, title]) => [title, name]));
    const matches = [...old.matchAll(titleRe)];
    for (let i = 0; i < matches.length; i++) {
      const mt = matches[i];
      const name = byTitle.get(mt[1]);
      if (!name) continue;
      const bodyStart = mt.index + mt[0].length;
      const bodyEnd = i + 1 < matches.length ? matches[i + 1].index : old.length;
      prev[name] = old.slice(bodyStart, bodyEnd).trim();
    }
  } catch { prev = {}; }
  const merged = { ...prev, ...blocks };
  fs.mkdirSync(dir, { recursive: true });
  const text = renderFile(merged);
  fs.writeFileSync(file, text, 'utf8');
  return { file, bytes: Buffer.byteLength(text, 'utf8'), names: Object.keys(blocks) };
}

// 投递出口统一入口。返回 { text, moved, bytes, file }。
// enabled=false 时只剥标记：块的正文还在原位，等于这次改动对她是零影响。
export function migrate(key, promptText, { enabled = false, dir = injectDir(), log = () => {} } = {}) {
  const src = String(promptText || '');
  if (!hasMarks(src)) return { text: src, moved: [], bytes: 0, file: '' };
  const { rest, blocks } = extract(src);
  const names = Object.keys(blocks);
  if (!names.length) return { text: rest, moved: [], bytes: 0, file: '' };
  const movedChars = names.reduce((n, k) => n + blocks[k].length, 0);
  // 开关关着就完全不碰文件系统（2026-12-25 审查 0fff7eb 指出的顺序问题）：
  // 之前是「先 mergeWrite 写盘、再判 enabled」，等于开关关着也在写 state/inject，
  // 插件照样会读到这些块，回滚开关根本回不到旧行为。现在只剥标记，块留在原位。
  if (!enabled) {
    return { text: stripMarks(src), moved: names, bytes: 0, file: '', kept: true };
  }
  const written = mergeWrite(dir, kindOf(key), blocks);
  log(`[her-inject] ${key} 常驻块已写 ${written.file}（${names.join('/')}，共 ${movedChars} 字）`);
  const text = `${POINTER}\n\n${rest}`;
  log(`[her-inject] ${key} 已从用户消息里搬走 ${names.join('/')}，本轮少发 ${movedChars} 字（改由 system prompt section 注入）`);
  return { text, moved: names, bytes: written.bytes, file: written.file };
}
