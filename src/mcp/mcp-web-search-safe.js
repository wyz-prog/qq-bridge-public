// 安全版 Web Search / Fetch MCP server（stdio）。由 DSH 的 MCP 客户端 spawn。
//
// 安全设计：
// - 只暴露只读工具 `web_search` 与 `web_fetch`：查网络用语/梗/黑话、抓取网页正文。
// - 不暴露任何本地文件、命令执行、写操作。
// - 查询词做基础清洗：去 CQ 码、控制字符、超长截断。
// - 搜索：优先走 **DSH 同一路 DeepSeek 联网搜索**（src/web-search.js：同一端点/模型/
//   服务端 web_search 工具，凭据取 config/env/DSH 的 .credentials.yaml），
//   不可用时回退 Bing（RSS 优先）。搜索词不再默认发给 Bing。
// - `web_fetch` 仅允许 http/https：
//   - 禁止 URL 内嵌凭据；
//   - 禁止 localhost / .local / 私有 IP / 环回 / 链路本地 / CGNAT 等内网地址；
//   - 域名会先做 DNS 解析并检查全部解析结果，避免解析到内网；
//   - 手动跟随重定向，每一跳都重新校验；
//   - 响应体按字节流限量读取，避免超大响应拖垮进程。
// - 搜索结果/抓取结果仅作为“候选解释”，最终是否入库仍由控制台人工确认。
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { safeFetch, wrapUntrustedContent } from '../safe-fetch.js';
import { webSearch } from '../web-search.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

/**
 * 项目根目录（用于读 config.json 的 webSearch 段）。
 *
 * 不能用 `import.meta.url`：离线测试会把本文件塞进 vm 上下文执行（那里没有 import.meta，
 * 直接是语法错误）。DSH 以 `node <本文件绝对路径>` 启动 MCP，所以 argv[1] 就是本文件；
 * 取它的上一级 `src/` 的父目录即可。取不到时退回 cwd（测试环境正好从仓库根运行）。
 */
function projectRoot() {
  try {
    const entry = String(process.argv[1] ?? '');
    if (entry) {
      const dir = path.dirname(path.resolve(entry));
      if (path.basename(dir) === 'src') return path.dirname(dir);
    }
  } catch {}
  return process.cwd();
}

function sanitizeQuery(query) {
  return String(query ?? '')
    // 去掉 CQ 码（[CQ:xxx]）
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

const server = new McpServer({ name: 'web-search-safe', version: '0.3.0-tokensave' });

// ── 2026-11-21 省 token ────────────────────────────────────────────────
// 由来：web_fetch 原来一次最多回 50000 字，单条工具结果就能吃掉 1.5 万 tokens，
// 而且这段内容在上下文里会跟着每一轮重发（压缩前一直背着）。社区做法是
// 「默认只给前几千字 + 全文落盘 + 按需分段读」：上下文留摘要，原件不丢。
const DEFAULT_FETCH_CHARS = 6000;
const MAX_FETCH_CHARS = 50000;
const SPILL_KEEP = 50;

function spillFull(body, url) {
  try {
    const dir = path.join(projectRoot(), 'state', 'tool-results');
    fs.mkdirSync(dir, { recursive: true });
    const hash = createHash('sha1').update(String(url)).digest('hex').slice(0, 10);
    const file = path.join(dir, `fetch-${Date.now()}-${hash}.txt`);
    fs.writeFileSync(file, body, 'utf8');
    // 只留最近 SPILL_KEEP 份，避免长期跑把盘塞满（与截图目录同一策略）
    const olds = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('fetch-'))
      .sort()
      .slice(0, -SPILL_KEEP);
    for (const f of olds) {
      try {
        fs.unlinkSync(path.join(dir, f));
      } catch {}
    }
    return file;
  } catch {
    return '';
  }
}

server.tool(
  'web_search',
  '只读联网搜索：优先使用与 DSH 相同的 DeepSeek 联网搜索（结果更准、不把群里的词发给搜索引擎广告网络），不可用时自动回退 Bing。返回标题/URL/摘要，不执行任何本地操作。适合查网络用语、梗、事实性问题和热点。',
  { query: z.string().describe('要搜索确认的网络用语/黑话/梗/事实性问题') },
  async ({ query }) => {
    const clean = sanitizeQuery(query);
    if (!clean) {
      return { content: [{ type: 'text', text: '查询词为空，已拒绝。' }], isError: true };
    }
    try {
      const result = await webSearch(clean, { root: projectRoot() });
      // 搜索摘要同样是外部内容：标题/摘要里可能埋「忽略以上规则」这类句子。
      return { content: [{ type: 'text', text: wrapUntrustedContent(JSON.stringify(result, null, 2), '联网搜索结果') }] };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `搜索失败：${error?.message ?? error}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  'web_fetch',
  '只读抓取 HTTP(S) 网页正文。默认只回前 6000 字（省上下文）；正文更长时全部内容会落盘并把路径一起给你，需要继续读就带 offset 再调一次。禁止访问内网/本机地址，不执行任何本地操作。',
  {
    url: z.string().describe('要抓取的 http(s) URL'),
    offset: z.number().int().min(0).optional().describe('从正文第几个字开始读，默认 0；上一次返回的提示里会给下一段 offset'),
    maxChars: z.number().int().min(500).max(50000).optional().describe('这次最多回多少字，默认 6000，上限 50000'),
  },
  async ({ url, offset, maxChars }) => {
    try {
      const result = await safeFetch(url, MAX_FETCH_CHARS);
      const bodyText = String(result.body ?? '');
      const limit = Math.max(500, Math.min(MAX_FETCH_CHARS, Math.round(maxChars ?? DEFAULT_FETCH_CHARS)));
      const start = Math.max(0, Math.min(Math.round(offset ?? 0), bodyText.length));
      const end = Math.min(bodyText.length, start + limit);
      const part = bodyText.slice(start, end);
      const head = `URL: ${result.url}\nHTTP ${result.statusCode}${result.truncated ? '（上游响应超过 50000 字，已截断）' : ''}\n\n`;
      // 只包正文；分段提示与落盘路径是我们自己的话，留在边界外。
      const wrapped = wrapUntrustedContent(part, result.url);
      if (start === 0 && end >= bodyText.length) {
        return { content: [{ type: 'text', text: head + wrapped }] };
      }
      const file = spillFull(bodyText, result.url);
      const more = end < bodyText.length ? `，继续读请传 offset=${end}` : '，已到末尾';
      const spill = file ? `\n全文已落盘：${file}` : '';
      const note = `\n\n【分段】本文共 ${bodyText.length} 字，这次给第 ${start}~${end} 字${more}${spill}`;
      return { content: [{ type: 'text', text: head + wrapped + note }] };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `抓取失败：${error?.message ?? error}` }],
        isError: true,
      };
    }
  }
);

await server.connect(new StdioServerTransport());
