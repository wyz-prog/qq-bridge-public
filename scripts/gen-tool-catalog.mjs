// 生成「按需工具目录」：config/tool-catalog.txt
//
// 为什么要有它：QQ 会话默认只注册核心工具，model 看不到那 41 个懒工具的 schema，
// 想用就得先 qq_tools_list（一次往返）才知道有什么、要什么参数。把目录直接写进
// system prompt，model 不用调工具也知道能调什么——真正要用时直接 qq_tool_call。
//
// 做法：真起一个 stdio MCP 子进程（和 DSH 一样的接入方式），initialize → tools/list
// → qq_tools_list({detail:true})，拿未挂载清单与各自参数 JSON Schema。
//
// 幂等：同样输入必须生成同样内容。默认只在头注释写一行生成时间；`--no-stamp`
// 连那行也不写，用于哈希比对。`--check` 只比对、不落盘：内容与现有
// config/tool-catalog.txt 不一致就打印差异摘要并 exit 1（可比对 `#` 时间戳行）。
//
// 跑法：node scripts/gen-tool-catalog.mjs [--no-stamp] [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js');
const OUT_FILE = path.join(ROOT, 'config', 'tool-catalog.txt');
const noStamp = process.argv.includes('--no-stamp');
const check = process.argv.includes('--check');
const MAX_PARAMS = 5;

/** 比对用正文：丢掉 `#` 注释行（含每次都会变的时间戳）与空行。 */
function catalogBody(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trimStart().startsWith('#'));
}

/** 逐行差异摘要：最多列 10 处，够定位是哪个工具的描述/参数变了。 */
function describeDiff(expected, actual) {
  const out = [];
  const max = Math.max(expected.length, actual.length);
  let shown = 0;
  for (let i = 0; i < max && shown < 10; i += 1) {
    if (expected[i] === actual[i]) continue;
    shown += 1;
    if (expected[i] === undefined) out.push(`  第 ${i + 1} 行 多出：${actual[i]}`);
    else if (actual[i] === undefined) out.push(`  第 ${i + 1} 行 缺少：${expected[i]}`);
    else out.push(`  第 ${i + 1} 行\n    期望: ${expected[i]}\n    实际: ${actual[i]}`);
  }
  return out;
}

/** 一句话用途：压平空白、取第一句、截到 40 字（超了用省略号收尾，仍不超过 40 字）。 */
function purposeOf(description) {
  const one = String(description ?? '').replace(/\s+/g, ' ').trim();
  if (!one) return '（无描述）';
  const first = one.split(/[。；;]/)[0]?.trim() || one;
  return first.length > 40 ? `${first.slice(0, 39)}…` : first;
}

/** `参数: a*, b, c`：保持 schema 里的声明顺序，必填加 *，超过 5 个只写前 5 个 + … */
function paramsOf(schema) {
  const props = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const names = Object.keys(props);
  if (!names.length) return '无';
  const head = names.slice(0, MAX_PARAMS).map((n) => (required.has(n) ? `${n}*` : n));
  return names.length > MAX_PARAMS ? `${head.join(', ')}, …` : head.join(', ');
}

function renderCatalog(payload) {
  const tools = Array.isArray(payload?.tools) ? payload.tools : [];
  const lines = [];
  if (!noStamp) lines.push(`# tool-catalog generated ${new Date().toISOString()} | tools=${tools.length}`);
  else lines.push(`# tool-catalog | tools=${tools.length}`);
  for (const tool of tools) {
    const line = `${tool.name} — ${purposeOf(tool.description)}｜参数: ${paramsOf(tool.parameters)}`;
    // system prompt 里的 {{var}} 是严格插值：目录正文一旦带 {{ 会让整轮装配抛错。
    lines.push(line.replace(/\{\{/g, '{ {'));
  }
  return `${lines.join('\n')}\n`;
}

async function main() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY],
    env: { ...process.env },
    stderr: 'inherit'
  });
  const client = new Client({ name: 'tool-catalog-gen', version: '1.0.0' }, {});
  await client.connect(transport);
  try {
    const core = (await client.listTools()).tools.map((tool) => tool.name);
    const result = await client.callTool({ name: 'qq_tools_list', arguments: { detail: true } });
    const text = (result?.content ?? []).map((part) => part?.text ?? '').join('\n');
    if (result?.isError) throw new Error(`qq_tools_list 调用失败：${text.slice(0, 300)}`);
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`qq_tools_list 的 detail 回包不是 JSON：${text.slice(0, 300)}`);
    }
    const content = renderCatalog(payload);

    // --check：只比对，不落盘。过期就红（scripts/test-mcp-lazy-tools.mjs 会跑这条）。
    if (check) {
      let current = null;
      try {
        current = fs.readFileSync(OUT_FILE, 'utf8');
      } catch {
        console.error(`工具目录不存在或不可读：${OUT_FILE}`);
        console.error('先跑 node scripts/gen-tool-catalog.mjs 生成一份，再纳入版本控制。');
        return 1;
      }
      const expected = catalogBody(content);
      const actual = catalogBody(current);
      const same = expected.length === actual.length && expected.every((line, i) => line === actual[i]);
      if (same) {
        console.log(`工具目录已同步：${OUT_FILE}（按需工具 ${expected.length} 个${noStamp ? '，已忽略时间戳行' : '，时间戳行不计入比对'}）`);
        return 0;
      }
      console.error('工具目录已过期：config/tool-catalog.txt 与当前 MCP 工具注册不一致。');
      console.error(`  目录条目 ${actual.length} 个 → 实际 ${expected.length} 个`);
      for (const line of describeDiff(expected, actual)) console.error(line);
      console.error('修法：node scripts/gen-tool-catalog.mjs');
      return 1;
    }

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, content, 'utf8');
    const catalogLines = content.split('\n').filter((line) => line && !line.startsWith('#')).length;
    console.log(`已写入 ${OUT_FILE}`);
    console.log(`核心工具 ${core.length} 个（含 3 个元工具）｜按需工具 ${catalogLines} 个｜文件 ${content.split('\n').length - 1} 行`);
  } finally {
    await client.close();
  }
  return 0;
}

main().then((code) => process.exit(code ?? 0)).catch((error) => {
  console.error(`生成工具目录失败：${error?.stack ?? error}`);
  process.exit(1);
});
