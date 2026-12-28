// 测试安全版 QQ MCP server 的「按需挂载（懒注册）」
//
// 跑法：node scripts/test-mcp-lazy-tools.mjs
// 为什么要有这个测试：懒注册是「少注册工具」——少注册错了就是功能静默消失，
// 而且宿主看不到工具时不会报错，只会让模型说「我没这个能力」。所以必须真起一个
// stdio 子进程走 MCP 协议，验清单、验激活、验兜底调用、验回滚阀。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = fileURLToPath(new URL('../src/mcp/mcp-snowluma-safe.js', import.meta.url));

// 懒工具总数不硬编码：原 LAZY_TOTAL = 41 在 2026-11-26 已漂到 42（分组加过工具），
// 硬编码只会制造假红灯。统一以 qq_tools_list detail 的实测 total 为准。
// 默认注册的核心工具：原 26 个 + 2026-11-21 提升的 10 个（qq_send_meme / qq_fetch_meme /
// qq_generate_image / qq_speak / qq_send_voice / qq_get_my_qzone / qq_post_qzone / qq_learn /
// qq_study_recall / qq_memory_query）+ 之后陆续常驻的 qq_status / qq_digest_write 等，
// 2026-11-27 实测校准为 33（原注释里的 38 是 11-22 的旧口径，期间有工具按 config 开关关闭）。
// 加 qq_study 前实测 32，提为核心后 33。
const CORE_TOTAL = 33;
const PROMOTED_TOOLS = [
  'qq_send_meme', 'qq_fetch_meme', 'qq_generate_image', 'qq_speak', 'qq_send_voice',
  'qq_get_my_qzone', 'qq_post_qzone', 'qq_learn', 'qq_study_recall', 'qq_study', 'qq_memory_query'
];
// 仍留在 qzone 懒组里的三个（qq_get_my_qzone / qq_post_qzone 已提升为核心）
const LAZY_QZONE_TOOLS = ['qq_like_qzone', 'qq_comment_qzone', 'qq_get_qzone_feeds'];
// 元工具（2026-11-26 起只剩 2 个：activate 已删除，见下方反向断言）
const META_TOOLS = ['qq_tools_list', 'qq_tool_call'];

let failures = 0;
function check(ok, label, extra = '') {
  console.log(`${ok ? '✅' : '❌'} ${label}${extra ? ` —— ${extra}` : ''}`);
  if (!ok) failures += 1;
}

async function connect(envValue) {
  const env = { ...process.env };
  if (envValue === undefined) delete env.QQ_MCP_LAZY_TOOLS;
  else env.QQ_MCP_LAZY_TOOLS = envValue;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY],
    env,
    stderr: 'pipe'
  });
  const stderr = [];
  transport.stderr?.on('data', (chunk) => stderr.push(String(chunk)));
  // 显式声明 tools.listChanged：宿主（DSH）支持时才会订阅；这里同时验证通知不会把服务打挂
  const client = new Client(
    { name: 'lazy-tools-test', version: '0.1.0' },
    { capabilities: { tools: { listChanged: true } } }
  );
  await client.connect(transport);
  return { client, stderr };
}

const textOf = (result) => result?.content?.map((c) => c?.text ?? '').join('\n') ?? '';

const watchdog = setTimeout(() => {
  console.error('❌ 测试超时（120s）：MCP 子进程没有按时回应');
  process.exit(1);
}, 120000);

let ok = true;
try {
  // ── 场景 1：默认（懒挂载开启）────────────────────────────────────────────
  const { client: c1, stderr: e1 } = await connect(undefined);
  const defNames = (await c1.listTools()).tools.map((t) => t.name);
  const defCount = defNames.length;
  console.log(`\n[默认模式] 工具数 ${defCount}：${defNames.join(', ')}`);
  // 2026-12-05：CORE_TOTAL=33 是 11-27 实测口径，期间陆续常驻了 7 个工具（实测 42）。
  // 精确关系由场景2的 fullCount - defCount === detailPayload.total 动态守住，
  // 这里只断言下界：默认清单必须含齐已知核心工具 + 元工具，避免硬编码数字反复假红。
  check(defCount >= CORE_TOTAL + META_TOOLS.length, `默认工具数 ≥ 已知核心工具(${CORE_TOTAL}) + ${META_TOOLS.length} 个元工具`,
    `${defCount} >= ${CORE_TOTAL} + ${META_TOOLS.length}`);
  check(defCount < 88 && defCount > 20, '默认工具数明显少于 88（已瘦身）', `${defCount} 个`);
  check(META_TOOLS.every((n) => defNames.includes(n)), '元工具都已注册',
    META_TOOLS.filter((n) => !defNames.includes(n)).join(', ') || '全部存在');
  check(!LAZY_QZONE_TOOLS.some((n) => defNames.includes(n)), '懒工具默认不在工具清单里',
    LAZY_QZONE_TOOLS.filter((n) => defNames.includes(n)).join(', ') || '一个都不在');
  check(defNames.includes('qq_send_message') && defNames.includes('qq_get_recent_messages'), '核心工具仍在（没误伤）');
  const missingPromoted = PROMOTED_TOOLS.filter((n) => !defNames.includes(n));
  check(missingPromoted.length === 0, `${PROMOTED_TOOLS.length} 个提升工具默认已注册`, missingPromoted.join(', ') || '全部在默认清单里');

  const listText = textOf(await c1.callTool({ name: 'qq_tools_list', arguments: {} }));
  console.log('--- qq_tools_list 前 10 行 ---');
  console.log(listText.split('\n').slice(0, 10).join('\n'));
  console.log('---');
  check(['fun', 'voice', 'qzone', 'mind'].every((g) => listText.includes(`[${g}]`)), 'qq_tools_list 能看到 fun/voice/qzone/mind 四组');
  check(listText.includes('qq_like_qzone'), 'qq_tools_list 里有 qzone 懒工具名');
  // 「不在未挂载清单里」必须按结构化名字判断：清单摘要的正文里会拿这些名字举例/互相引用，
  // 纯文本 grep 会把「描述里提到 qq_send_meme」误判成「它还在懒组」。
  const detailPayload = JSON.parse(textOf(await c1.callTool({ name: 'qq_tools_list', arguments: { detail: true } })));
  const detailNames = detailPayload.tools.map((t) => t.name);
  check(detailPayload.tools.every((t) => t.parameters && typeof t.parameters === 'object'),
    'qq_tools_list detail 模式给出参数 JSON Schema（目录生成的数据源）', `${detailPayload.total} 个工具`);
  const promotedLeaked = PROMOTED_TOOLS.filter((n) => detailNames.includes(n));
  check(promotedLeaked.length === 0, `提升的 ${PROMOTED_TOOLS.length} 个工具不在未挂载清单里`, promotedLeaked.join(', ') || '一个都不在');

  // 2026-11-26：qq_tools_activate 已删除。实测上线以来 0 次调用（qq_tool_call 7 次、qq_tools_list 3 次），
  // 根因是开局已由 config/tool-catalog.txt 注入「名字 — 用途｜参数」，模型直接裸名调就行，
  // 「先挂载再调」是多余的一条路。这里做反向断言，防止日后被手滑加回。
  const allNames = (await c1.listTools()).tools.map((t) => t.name);
  check(!allNames.includes('qq_tools_activate'), 'qq_tools_activate 已从工具表移除（只留 qq_tool_call 一条路）',
    `当前 tools_* 只剩：${allNames.filter((n) => n.includes('tools_')).join(', ')}`);

  const direct = await c1.callTool({ name: 'qq_tool_call', arguments: { name: 'qq_emotion' } });
  const directText = textOf(direct);
  check(!directText.includes('工具不存在') && !directText.includes('参数没通过校验'),
    'qq_tool_call 能调到未挂载的 mind 工具', directText.slice(0, 160).replace(/\n/g, ' '));

  // 自愈通道：未挂载工具的必填参数缺失时，回包里必须带完整 parameters schema + 「必填」提示，
  // 让模型在同一轮内改对，不必先 qq_tools_list。
  const healed = await c1.callTool({ name: 'qq_tool_call', arguments: { name: 'qq_like_qzone' } });
  const healedText = textOf(healed);
  check(healed.isError === true
    && healedText.includes('parameters')
    && healedText.includes('必填')
    && healedText.includes('"required"')
    && healedText.includes('qq_tool_call'),
  'qq_tool_call 缺必填参数时返回完整 schema 与修正提示', healedText.slice(0, 180).replace(/\n/g, ' '));

  const badType = await c1.callTool({
    name: 'qq_tool_call',
    arguments: { name: 'qq_like_qzone', arguments: { tid: 123 } }
  });
  check(badType.isError === true && textOf(badType).includes('类型不对'), '参数类型明显不符时也走自愈通道',
    textOf(badType).split('\n').slice(0, 3).join(' | '));

  const unknown = await c1.callTool({ name: 'qq_tool_call', arguments: { name: 'qq_not_a_tool' } });
  // 2026-11-22：报错文案改成「按需工具里没有这个名字」，并给出下一步动作（先 qq_tools_list）。
  // 断言不绑死措辞，只验「是不是错 + 有没有把可用清单/下一步交出去」——文案本来就该随时能改。
  check(unknown.isError === true
    && /按需工具里没有这个名字|工具不存在/.test(textOf(unknown))
    && textOf(unknown).includes('qq_tools_list')
    && textOf(unknown).includes('qq_like_qzone'),
    'qq_tool_call 对未知名字返回可用清单与下一步',
    textOf(unknown).slice(0, 100));

  // 常驻工具被误送兜底通道：它本就在默认工具表里，门面应提示直接按原名调，
  // 不能一句「按需清单没有」把模型劝退成「我没这个能力」。取默认清单里一个真实常驻名，
  // 不硬编码（避免开关/分组调整后断言假红）。
  const residentName = defNames.find((n) => !META_TOOLS.includes(n));
  const resident = await c1.callTool({ name: 'qq_tool_call', arguments: { name: residentName } });
  const residentText = textOf(resident);
  check(resident.isError === true
    && residentText.includes('常驻工具')
    && residentText.includes(residentName)
    && !residentText.includes('按需工具里没有这个名字'),
    `门面误送常驻工具 ${residentName} 时提示直接按原名调`,
    residentText.slice(0, 120).replace(/\n/g, ' '));

  const lazyLog = e1.join('');
  console.log('[默认模式 stderr]', lazyLog.trim().split('\n').filter((l) => l.includes('按需挂载')).join(' | ') || '(无)');
  await c1.close();

  // ── 场景 2：QQ_MCP_LAZY_TOOLS=0（回滚阀）──────────────────────────────────
  const { client: c2 } = await connect('0');
  const fullNames = (await c2.listTools()).tools.map((t) => t.name);
  const fullCount = fullNames.length;
  console.log(`\n[QQ_MCP_LAZY_TOOLS=0] 工具数 ${fullCount}`);
  // 2026-11-26：懒工具总数不再硬编码（原 41 已漂到 42，红了一次）。以 detail 模式的实测值为准，
  // 再加一条常量自检——真要改分组，只改这里一处，别让数字散落在断言里。
  check(fullCount - defCount === detailPayload.total, `关闭懒挂载后工具数恢复为全量（= 默认 + ${detailPayload.total} 个懒工具）`,
    `${defCount} + ${detailPayload.total} = ${defCount + detailPayload.total}，实际 ${fullCount}`);
  check(fullCount >= 77, '全量工具数 ≥ 77（改动前口径）', `${fullCount} 个`);
  check(['qq_get_my_qzone', 'qq_speak', 'qq_learn', 'qq_search_face'].every((n) => fullNames.includes(n)),
    '全量模式下四组样本工具都在（qzone/voice/mind/fun）');
  await c2.close();

  // ── 场景 3：工具目录快照必须与当前注册一致 ────────────────────────────────
  // 工具描述/参数一改，config/tool-catalog.txt 就过期；过期后模型按目录里的旧参数
  // 调 qq_tool_call，只会白跑一轮。这里把「重生成目录」变成硬断言。
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'gen-tool-catalog.mjs'), '--check'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    check(/工具目录已同步/.test(out), 'config/tool-catalog.txt 与当前 MCP 注册同步（gen-tool-catalog --check）',
      out.trim().split('\n').slice(-1)[0]?.slice(0, 160));
  } catch (error) {
    const detail = `${error?.stdout ?? ''}${error?.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | ');
    check(false, 'config/tool-catalog.txt 已过期（跑 node scripts/gen-tool-catalog.mjs 重生成）', detail.slice(0, 240));
  }
} catch (error) {
  ok = false;
  console.error('❌ 测试异常：', error?.stack ?? error);
}

clearTimeout(watchdog);
console.log(`\n${failures === 0 && ok ? '✅ 全部通过' : `❌ 失败 ${failures} 项`}`);
process.exit(failures === 0 && ok ? 0 : 1);
