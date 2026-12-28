// 控制台图书馆（建议登记 / 案例检索） —— 2 个工具（2026-12-15 第十刀从 mcp-snowluma-safe.js 整段搬出）。
//
// 这一族自带 8 个 kb 辅助函数（KB_DIR / kbQuiet / kbLibrary / kbClip / kbDesensitize / kbDigest /
// kbLookupCases / KB_PROMPT_HINT），全部跟着本段一起搬，段外依赖只有 server——不留两份。
// kbClip / kbDesensitize 已提到模块顶层并导出，因为脱敏是安全边界（她的消息不许出现本机路径/盘符），
// 必须能被直测碰到。
//
// 判据脚本 D:/agent-data/scan-deps.mjs（切前必跑，漏一个依赖在 MCP 启动时不报错，
// 只有真调用那个工具时才炸）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

import { cfg, agentApi } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';

// ── 图书馆查阅（只读，2026-11-28）──────────────────────────────────────────
// 为什么需要它：老大的原话是「让小吉干活，他还是不查图书馆」。查实的根因不是她懒，
// 是她**根本没有查的手段**——这条线只挂了聊天工具，图书管的项目卡/经验/案例
// 一个字都进不了她的上下文，于是只能凭印象答（再被当成"不查资料"）。
// 为什么不做成"往提示词里塞一份索引"：那会把每轮上下文撑大，还会让她在闲聊里
// 冒出一堆本机项目名（"不要误伤正常聊天"）。做成按需工具，不调就不占一分钱。
// 为什么放在桥接 MCP 里而不是给她开本地读文件：她这条线的安全边界是「没有本地工具」，
// 开个 read 等于把整盘给她；这里只放行图书馆一块，只读，且**不回任何绝对路径**
// ——她的消息有"别漏底"约束（不许出现本机路径/盘符/文件名），路径一旦进上下文就可能被当话发出去。
const KB_DIR = path.join(os.homedir(), '.workbuddy', 'kb');
let __kbLib = null;

/**
 * kb-library 载入与检索都会往 stdout 打表（人看的表格）。
 * stdio MCP 的 stdout 就是 JSON-RPC 通道，漏一行协议就废了（表现为"工具全灭"），
 * 所以整段静音，照 kb-mcp.mjs 的老做法。
 */
let __kbStdoutSafe = false;
function kbQuiet(fn) {
  // 一次性改道，不还原：还原式静音有个隐蔽洞——检索超时后后台那半截还会打表，
  // 那时 console.log 已被还原，表格正好漏进协议通道。永久改道到 stderr 才没有再漏的窗口。
  if (!__kbStdoutSafe) {
    __kbStdoutSafe = true;
    const toErr = (...a) => { try { console.error(...a); } catch {} };
    console.log = toErr;
    console.warn = toErr;
  }
  return fn();
}

async function kbLibrary() {
  if (__kbLib) return __kbLib;
  const file = path.join(KB_DIR, 'kb-library.mjs');
  if (!fs.existsSync(file)) throw new Error('图书馆脚本不在（kb-library.mjs）');
  __kbLib = await kbQuiet(() => import(pathToFileURL(file).href));
  return __kbLib;
}

export function kbClip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/**
 * 把本机绝对路径洗成「…/尾巴」。
 * 她的消息有「别漏底」约束（不许出现本机路径/盘符/文件名），而项目卡正文里满屏都是
 * D:/qq-bridge、/home/user —— 原样进她上下文，她一顺嘴就发出去了，那条消息会被闸门吃掉。
 * 留两层尾巴是为了还有用：她得知道「改的是 src/bridge.js」这种粒度。
 */
export function kbDesensitize(text) {
  return String(text ?? '')
    // 先洗 `~/xxx` 这种家目录写法（项目卡里到处是 `node ~/.workbuddy/kb/...`）。
    .replace(/~[\\/][^\s`'",;，。；）)\]}>]*/g, (m) => {
      const parts = m.split(/[\\/]+/).filter(Boolean);
      return parts.length > 1 ? `…/${parts.slice(-2).join('/')}` : '…';
    })
    .replace(/[A-Za-z]:[\\/][^\s`'",;，。；）)\]}>]*/g, (m) => {
      // 盘符段（`D:` / `C:`）、`Users`、纯数字用户名都丢掉：留着「…/user/.dsh」
      // 等于把她自己的用户名报出去，一样算漏底。
      const parts = m.split(/[\\/]+/).filter((s) => s && !/^[A-Za-z]:$/.test(s)
        && !/^(?:users?|用户)$/i.test(s) && !/^\d+$/.test(s));
      return parts.length ? `…/${parts.slice(-2).join('/')}` : '…';
    })
    // 2026-12-15：原来只洗 Windows 盘符和 `~/`，unix 绝对路径（/home/x、/root/x、/opt/x…）
    // 会原样漏出去。她的消息有「别漏底」约束，路径一旦进上下文就可能被当话发出去。
    .replace(/\/(?:home|root|opt|usr|var|tmp|mnt|srv|etc|Users)\/[^\s`'",;，。；）)\]}>]*/g, (m) => {
      const parts = m.split('/').filter((s) => s && !/^(?:home|root|opt|usr|var|tmp|mnt|srv|etc|users?)$/i.test(s) && !/^\d+$/.test(s));
      return parts.length ? `…/${parts.slice(-2).join('/')}` : '…';
    });
}

/** 从案例正文里抠「根因 / 解法 / 死胡同」。索引里这几项经常是空的，正文才有。 */
function kbDigest(file) {
  let md = '';
  try { md = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  md = md.replace(/^---[\s\S]*?\r?\n---\s*/, '');
  const grab = (res) => {
    for (const re of res) {
      const m = md.match(re);
      if (!m) continue;
      const t = String(m[1] || '').replace(/^[：:\s]+/, '').replace(/\s+/g, ' ').trim();
      if (t) return t;
    }
    return '';
  };
  return {
    root: grab([/\*\*根因\*\*[：:]\s*([^\n]+)/, /^#{1,4}\s*根因[^\n]*\n+([\s\S]*?)(?=\r?\n#{1,4}\s|\s*$)/m]),
    fix: grab([
      /\*\*解法\*\*[：:]\s*([^\n]+)/,
      /^#{1,4}\s*(?:解法|修法|怎么修|修好|改正|处理|结论|措施)[^\n]*\n+([\s\S]*?)(?=\r?\n#{1,4}\s|\s*$)/m,
    ]),
    dead: grab([/(?:死胡同|别再试|试过无效)[：:]\s*([^\n]+)/, /\*\*别再试\*\*[：:]\s*([^\n]+)/]),
    // 兜底：有些案例不用「根因/解法」这套标题（比如写成「关键判断」「硬纪律」）。
    // 这时给她正文开头那段人话，总比只给一句症状强。表格行/引用符号要剥掉，
    // 不然一堆 `| 类 | 现象 |` 竖线糊进来，她既读不懂也没法转述。
    lead: md.split(/\r?\n/)
      .filter((l) => l.trim() && !/^#{1,6}\s/.test(l) && !/^```/.test(l) && !/^\s*\|/.test(l))
      .map((l) => l.replace(/^\s*>\s?/, '').replace(/\*\*/g, '').trim())
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240),
  };
}

/** 案例检索：优先混合召回（BM25+向量），任何一环坏掉都回退纯 BM25，不抛错、不让她干等。 */
async function kbLookupCases(q) {
  const K = await kbLibrary();
  return kbQuiet(async () => {
    const bm = () => K.search(q) || [];
    try {
      const H = await import(pathToFileURL(path.join(KB_DIR, 'kb-hybrid.mjs')).href);
      /* 冷启动时 bge-m3 要现加载（1.2GB，实测 10s+）。她正在跟老大说话，不能陪模型等：
         4 秒没回就先用纯 BM25 交卷，那半截算完也没人接了（下次热了自然就快）。
         超时后仍在跑的那一路不会污染 stdout —— kbQuiet 已把 console.log 永久改道到 stderr。 */
      const slow = new Promise((resolve) => { const t = setTimeout(() => resolve(null), 4000); if (t.unref) t.unref(); });
      const rows = await Promise.race([H.hybridSearch(q, K), slow]);
      return Array.isArray(rows) && rows.length ? rows : bm();
    } catch {
      return bm();
    }
  });
}

const KB_PROMPT_HINT = '翻图书馆（只读）。老大让你办事、或你自己要说「应该是/一般是/我记得」时，先来这里看一眼，'
  + '别凭印象答。query：用老大的原话/症状短语搜案例（踩过的坑、死胡同、修法）。'
  + 'project：填项目名读它的项目卡（这项目是干什么的、改哪儿）和经验清单。'
  + '两个都不传 = 列出图书馆有哪些项目。**闲聊、接话、开玩笑不要调这个**；'
  + '查到的结论用你自己的话讲，别把这张表、项目名、路径原样贴进聊天。';


export function registerLibraryTools(server) {
  // ── 建议登记（2026-11-17）：把「提过但还没开工」的方案/风险记进控制台图书馆 ─────
  // 为什么需要它：老大忘性大，只在聊天里说过的建议等于没提；控制台「⏰ 待跟进」
  // 只认落盘的东西（项目卡/日志/手动登记），这里补上「聊天里提的建议」这条通道。
  if (cfg.socialV2?.tools?.library !== false) {
    server.tool(
      'qq_library_followup',
      '把一条「值得做但还没开工」的建议，或一个「发现了但没修」的风险，登记到老大的控制台图书馆待跟进区，'
      + '挂 12 小时没人动会自动提醒他。只在真的提了建议/发现风险时用；已经在办、马上要办的事不用记。'
      + 'project 填项目名（如 QQ微信桥接 / 模型链与路由，不确定就留空），title 一句话说清是什么事。',
      {
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        project: z.string().optional().describe('项目名，可留空'),
        title: z.string().min(2).describe('一句话，说清建议做什么 / 风险是什么')
      },
      async ({ token, project, title }) => {
        try {
          const data = await agentApi('/api/library/followups', {
            method: 'POST',
            headers: { 'x-agent-token': token, 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'add', project: project || '', title }),
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `登记建议失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  server.tool(
    'qq_library_lookup',
    KB_PROMPT_HINT,
    {
      query: z.string().optional().describe('老大原话/症状短语，如「发不出去」「改完没生效」'),
      project: z.string().optional().describe('项目名，如 QQ微信桥接 / 模型链与路由，写一部分也能匹配'),
      limit: z.number().optional().describe('案例条数，默认 5，最多 8')
    },
    async ({ query, project, limit }) => {
      const q = String(query || '').trim();
      const pj = String(project || '').trim();
      if (!q && !pj) {
        try {
          const K = await kbLibrary();
          const names = K.loadProjects().map((p) => p.id).filter(Boolean);
          return {
            content: [{ type: 'text', text: `图书馆里的项目：${names.join(' / ')}\n（要看哪个就传 project，想查坑就传 query）` }]
          };
        } catch (error) {
          return { content: [{ type: 'text', text: `图书馆这会儿读不到：${error?.message ?? error}` }], isError: true };
        }
      }

      const out = [];

      // ── 项目卡 + 经验清单 ──
      if (pj) {
        try {
          const K = await kbLibrary();
          const projects = K.loadProjects();
          const norm = (s) => String(s).replace(/\s+/g, '').toLowerCase();
          const hit = projects.find((p) => norm(p.id) === norm(pj))
            || projects.find((p) => norm(p.id).includes(norm(pj)) || norm(pj).includes(norm(p.id)));
          if (!hit) {
            out.push(`图书馆里没有叫「${pj}」的项目。现有：${projects.map((p) => p.id).join(' / ')}`);
          } else {
            const cardFile = path.join(hit.dir, '项目卡.md');
            const card = fs.existsSync(cardFile) ? fs.readFileSync(cardFile, 'utf8') : '';
            out.push(`【${hit.id}】项目卡：\n${kbDesensitize(kbClip(card, 2600)) || '（这张卡是空的）'}`);
            const expDir = path.join(hit.dir, '经验');
            if (fs.existsSync(expDir)) {
              const titles = fs.readdirSync(expDir)
                .filter((f) => f.endsWith('.md'))
                .sort()
                .slice(-8)
                .map((f) => `- ${f.replace(/\.md$/, '')}`);
              if (titles.length) out.push(`【${hit.id}】记过的经验（标题，要细看就问老大或传 query 搜）：\n${titles.join('\n')}`);
            }
          }
        } catch (error) {
          out.push(`读项目卡失败：${error?.message ?? error}`);
        }
      }

      // ── 案例检索 ──
      if (q) {
        try {
          const rows = await kbLookupCases(q);
          const n = Math.min(Math.max(Number(limit) || 5, 1), 8);
          if (!rows.length) {
            out.push(`用「${q}」翻不到对应案例。可能真没记过——这种情况直接说不知道，别编。`);
          } else {
            const lines = [`用「${q}」翻到 ${Math.min(rows.length, n)} 条（这些都是真踩过的）：`];
            rows.slice(0, n).forEach((x, i) => {
              const c = x.c || {};
              const dg = c.file ? kbDigest(path.join(c._root || '', c.file)) : {};
              lines.push(`${i + 1}. ${c.title || '（无标题）'}（${c._project || '-'}${c.date ? ` · ${c.date}` : ''}）`);
              const syms = Array.isArray(c.symptom) ? c.symptom : [c.symptom].filter(Boolean);
              if (syms.length) lines.push(`   症状：${kbClip(syms.join(' / '), 120)}`);
              const root = c.root || dg.root;
              if (root) lines.push(`   根因：${kbClip(root, 200)}`);
              const fix = c.fix || dg.fix;
              if (fix) lines.push(`   解法：${kbClip(fix, 260)}`);
              if (!root && !fix && dg.lead) lines.push(`   要点：${kbClip(dg.lead, 240)}`);
              const dead = Array.isArray(c.tried_and_failed) && c.tried_and_failed.length
                ? c.tried_and_failed.join('；')
                : dg.dead;
              if (dead) lines.push(`   别再试：${kbClip(dead, 160)}`);
              if (c.invalid) lines.push('   ⚠️ 这条已失效/被推翻，别照抄');
            });
            out.push(lines.join('\n'));
          }
        } catch (error) {
          out.push(`查案例失败：${error?.message ?? error}`);
        }
      }

      out.push('（以上是你自己看的东西：说人话，别复述"我查了图书馆"，也别贴路径。）');
      return { content: [{ type: 'text', text: kbDesensitize(out.join('\n\n')) }] };
    }
  );
}
