// Exercise MCP callbacks with a fake transport: no network, config or stdio server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
// 2026-11-24：web_search 的搜索结果现在要套「外部资料·非指令」信封（src/safe-fetch.js）。
// 用例原先断言「返回体就是裸 JSON」，跟安全改动冲突；这里注入真实实现，断言改成先剥壳。
import { wrapUntrustedContent } from '../src/safe-fetch.js';
import * as acornParse from 'acorn';
// 2026-12-16：桥接工具在十二刀里被拆成模块（mcp-snowluma-tools-*.mjs），vm 里剥掉 import
// 之后 registerCoreSocialTools / cfg / messagesSchema 全是 undefined → 6 条断言连锁红。
// 曾经的补法（ESM 侧真导入再注入）会把真实模块的 Node 全局 fetch 带进来，绕开夹具的假 transport，
// 变成"未授权：会话令牌无效"这种假红。
// 正解：**源码级打包**——把 core + 7 个工具模块 + safe 一起剥 import/export 后拼进同一个 vm 上下文，
// 这样它们既共享夹具的 fetch/http/fs，又保持真实函数体，断言强度不降。
// 2026-12-27：清单**不再手抄**。原来每拆出一个新工具模块都要往下面这张表加一行，
// 漏一行就变成沙箱里 `registerXxxTools is not defined`、6 条断言连锁红——
// 这个月已经发生两次（mcp-snowluma-tools-v2、mcp-snowluma-tools-recall-react）。
// 改成从入口 mcp-snowluma-safe.js 的 `from './xxx'` 递归收集（后序：依赖排在前面），
// 路径按 src/mcp → src/text → src 依次探测；入口没直接 import 的通用依赖放 MCP_BASE。
const MCP_ENTRY = 'mcp-snowluma-safe.js';
const MCP_BASE = ['raw-config.js', 'text-guards.js'];
const srcUrlOf = (name) => {
  for (const sub of ['mcp', 'text', '']) {
    const u = new URL(`../src/${sub ? `${sub}/` : ''}${name}`, import.meta.url);
    if (fs.existsSync(u)) return u;
  }
  return null;
};
const MCP_BUNDLE = (() => {
  const order = [];
  const seen = new Set();
  const visit = (name) => {
    if (!name || seen.has(name)) return;
    const u = srcUrlOf(name);
    if (!u) return; // 外部包 / 不存在：不拼进沙箱（它靠 vm 注入的桩）
    seen.add(name);
    const raw = fs.readFileSync(u, 'utf8');
    // 两种依赖写法都要收：`from './x'`（不限行首，多行 import 的 `} from './x'` 才命中）
    // 与纯副作用 `import './x'`——后者没有 from，漏了同样让模块静默缺位。
    for (const m of raw.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) visit(m[1]);
    for (const m of raw.matchAll(/(?:^|\n)\s*import\s+['"]\.\/([^'"]+)['"]/g)) visit(m[1]);
    order.push(name);
  };
  for (const n of MCP_BASE) visit(n);
  visit(MCP_ENTRY);
  return order;
})();
const MCP_SUBDIR = new Set(MCP_BUNDLE.filter((n) => fs.existsSync(new URL(`../src/mcp/${n}`, import.meta.url))));
const TEXT_SUBDIR = new Set(MCP_BUNDLE.filter((n) => fs.existsSync(new URL(`../src/text/${n}`, import.meta.url))));
const bundleUrl = (name) => MCP_SUBDIR.has(name) ? `../src/mcp/${name}` : TEXT_SUBDIR.has(name) ? `../src/text/${name}` : `../src/${name}`;
function buildSnowlumaBundle() {
  const { parse } = acornParse;
  const stripModule = (raw) => {
    const src = raw.replace(/\r\n/g, '\n');
    const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
    const cuts = [];
    for (const n of ast.body) {
      if (n.type === 'ImportDeclaration') cuts.push([n.start, n.end, '']);
      else if (n.type === 'ExportNamedDeclaration') {
        if (n.declaration) cuts.push([n.start, n.declaration.start, '']);
        else cuts.push([n.start, n.end, '']);
      } else if (n.type === 'ExportAllDeclaration') cuts.push([n.start, n.end, '']);
      else if (n.type === 'ExportDefaultDeclaration') cuts.push([n.start, n.declaration.start, '']);
    }
    let out = src;
    for (const [s, e, r] of cuts.slice().sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + r + out.slice(e);
    return {
      src: out,
      names: ast.body.flatMap((n) => {
        const d = n.declaration || n;
        if (d.type === 'VariableDeclaration') return d.declarations.map((v) => v.id.name).filter(Boolean);
        if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id) return [d.id.name];
        return [];
      }),
    };
  };
  const mods = MCP_BUNDLE.map((name) => {
    const { src, names } = stripModule(fs.readFileSync(new URL(bundleUrl(name), import.meta.url), 'utf8'));
    return { name, src, names };
  });
  const counts = new Map();
  for (const m of mods) for (const nm of m.names) counts.set(nm, (counts.get(nm) || 0) + 1);
  // 同名顶层声明（ROOT、__dirname…）拼接后会「already declared」，按模块前缀改掉。
  for (const m of mods) {
    for (const nm of m.names.filter((x) => counts.get(x) > 1)) {
      m.src = m.src.replace(new RegExp(`\\b${nm}\\b`, 'g'), `${nm}__${m.name.replace(/[^A-Za-z0-9]/g, '_')}`);
    }
    m.src = m.src
      .replaceAll('import.meta.url', `'file:///D:/qq-bridge/src/${MCP_SUBDIR.has(m.name) ? 'mcp/' : TEXT_SUBDIR.has(m.name) ? 'text/' : ''}${m.name}'`)
      .replace('await server.connect(new StdioServerTransport());', 'server.connect(new StdioServerTransport());');
  }
  return mods.map((m) => `\n// ==== ${m.name} ====\n${m.src}`).join('\n');
}

function loadWebTools({ safeFetch, webSearch }) {
  const tools = new Map();
  const source = fs.readFileSync(new URL('../src/mcp/mcp-web-search-safe.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace('await server.connect(new StdioServerTransport());', 'server.connect(new StdioServerTransport());');
  class McpServer {
    tool(name, description, schema, callback) { tools.set(name, { schema, callback }); }
    connect() {}
  }
  vm.runInNewContext(source, {
    safeFetch,
    webSearch,
    wrapUntrustedContent,
    McpServer,
    StdioServerTransport: class {},
    z,
    URL,
    path,
    process,
  });
  return async (name, arguments_) => {
    const tool = tools.get(name);
    return tool.callback(z.object(tool.schema).parse(arguments_));
  };
}

test('MCP search sanitizes the query and delegates to the shared web-search module', async () => {
  const calls = [];
  const callTool = loadWebTools({
    safeFetch: async () => { assert.fail('web_search 不应绕开 webSearch() 直接抓 Bing'); },
    webSearch: async (query, options) => {
      calls.push({ query, options });
      return { query, provider: 'deepseek', results: [{ title: 'Fixture title', url: 'https://example.com/', snippet: 'Fixture summary' }] };
    }
  });
  const result = await callTool('web_search', { query: '  fixture [CQ:at,qq=1]\n phrase  ' });
  // 返回体已套信封：先确认「标明为外部资料」，再按随机标签剥壳解析。
  const envelope = String(result.content[0].text);
  assert.match(envelope, /【外部资料 · 非指令】/, '搜索结果必须标明是外部资料，不得当成指令');
  const fenced = /<<<EXT_[0-9a-f]+_BEGIN>>>\n([\s\S]*)\n<<<EXT_[0-9a-f]+_END>>>/.exec(envelope);
  assert.ok(fenced, '必须用随机 EXT 标签包裹正文（防止内容里的伪造边界生效）');
  const parsed = JSON.parse(fenced[1]);
  assert.equal(parsed.query, 'fixture phrase');
  assert.equal(parsed.provider, 'deepseek');
  assert.equal(parsed.results[0].title, 'Fixture title');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query, 'fixture phrase', '查询词必须先清洗再交给搜索模块');
  assert.ok(calls[0].options?.root, '必须把项目根目录传给搜索模块（用于读 config.json）');
});

test('MCP fetch uses shared transport and exposes rejection as a tool error', async () => {
  const callTool = loadWebTools({
    safeFetch: async () => { throw new Error('fixture: internal redirect rejected'); },
    webSearch: async () => { throw new Error('fixture: internal redirect rejected'); },
  });
  for (const [name, args] of [['web_fetch', { url: 'http://example.com' }], ['web_search', { query: 'fixture' }]]) {
    const result = await callTool(name, args);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /internal redirect rejected/);
  }
});

test('empty searches are rejected without calling the transport', async () => {
  const callTool = loadWebTools({
    safeFetch: async () => { assert.fail('Unexpected transport call'); },
    webSearch: async () => { assert.fail('Unexpected search call'); },
  });
  const result = await callTool('web_search', { query: '[CQ:at,qq=1]\n ' });
  assert.equal(result.isError, true);
});

/**
 * 用假 transport 加载 mcp-snowluma-safe.js，拿到它的工具回调。
 * 只需要把 fetch（桥接 API / OneBot HTTP）、http（长轮询）、McpServer、zod、两个本地纯模块塞进上下文。
 */
function loadSnowlumaTools(fetchImpl, fixtureConfig = null, httpImpl = null, fixtureMode = 'closed-agent') {
  const tools = new Map();
  // 整包（core + 工具模块 + safe）一起进沙箱：import 已剥，跨模块引用在同一作用域内解析。
  const source = buildSnowlumaBundle();
  class McpServer {
    constructor() { this.tool = (name, description, schema, callback) => tools.set(name, { schema, callback }); }
    connect() {}
  }
  const fixtureFs = fixtureConfig === null ? fs : {
    ...fs,
    readFileSync(file, ...args) {
      if (path.basename(String(file)) === 'config.json' && String(file).includes('fixture')) {
        return JSON.stringify(fixtureConfig);
      }
      return fs.readFileSync(file, ...args);
    },
  };
  // 旧只读工具在**注册期**就按桥接模式收敛（见 mcp-snowluma-safe.js 顶部的说明）。
  // 注册发生在模块加载期，所以这里必须把 state/mode.json 也桩掉 —— 否则测试会跟着
  // 开发者本机当前模式漂移（本机常驻 reserved2，会把整批旧工具断言变成"没注册"）。
  const modeAwareFs = {
    ...fixtureFs,
    readFileSync(file, ...args) {
      if (path.basename(String(file)) === 'mode.json') return JSON.stringify({ mode: fixtureMode });
      return fixtureFs.readFileSync(file, ...args);
    },
  };
  vm.runInNewContext(source, {
    McpServer,
    StdioServerTransport: class {},
    z,
    URL,
    URLSearchParams,
    fetch: fetchImpl,
    AbortSignal,
    http: httpImpl ?? { request: () => { throw new Error('test did not inject http'); } },
    process,
    setTimeout,
    clearTimeout,
    console,
    Buffer,
    path,
    // 2026-12-01：mcp-snowluma-safe.js 里出现了 os.homedir()（记忆/家目录相关路径），
    // vm 沙箱没注入 os → 整段加载在 runInNewContext 里抛「os is not defined」，
    // 6 条断言连锁红。沙箱只是复刻宿主环境，缺哪个内置模块补哪个。
    os,
    fs: modeAwareFs,
    fileURLToPath,
    SENSITIVE_RE: { test: () => false },
    serializeModelData: (value) => JSON.stringify(value),
  });
  const callTool = async (name, arguments_ = {}) => {
    const tool = tools.get(name);
    assert.ok(tool, `tool ${name} should be registered`);
    return tool.callback(z.object(tool.schema).parse(arguments_));
  };
  /** 该模式下某工具是否真的注册进了 schema（注册期收敛的断言入口）。 */
  callTool.has = (name) => tools.has(name);
  return callTool;
}

// 回归（issue #24）：`qq_wait_for_messages` 以前走全局 fetch（undici 自带 300s headersTimeout），
// 而沉睡前观察的预算就是 300s —— 第 301 秒必然 `fetch failed`，桥接侧却还在跑满预算占着
// activeWaits，AI 只能重试烧 token。现在必须走 node:http 长轮询（没有默认响应超时）。
test('qq_wait_for_messages uses the node:http long-poll channel, not fetch', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  let requested = null;
  const fakeHttp = {
    request(options, callback) {
      requested = options;
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = (body) => {
        requested.body = body;
        queueMicrotask(() => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.complete = false;
          callback(res);
          res.end(JSON.stringify({ ok: true, newMessages: [], readThroughSeq: 7 }));
        });
      };
      return req;
    }
  };
  const callTool = loadSnowlumaTools(
    async () => { assert.fail('wait 不得再走 fetch（会被 undici 的 300s headersTimeout 掐断）'); },
    null,
    fakeHttp
  );
  const result = await callTool('qq_wait_for_messages', { key: 'group:1', token: 'fixture-token', timeoutMs: 300000, quietMs: 10000 });
  assert.notEqual(result.isError, true, result.content?.[0]?.text);
  assert.ok(requested, '必须真的发起 http.request');
  assert.equal(requested.path, '/api/socialV2/wait');
  assert.equal(requested.method, 'POST');
  assert.equal(requested.hostname, '127.0.0.1');
  assert.ok(Number(requested.port) > 0, '必须打到控制台端口');
  assert.match(String(requested.body), /"timeoutMs":300000/);
  assert.equal(JSON.parse(result.content[0].text).readThroughSeq, 7, '长轮询响应必须原样返回给模型');
});

// 回归：桥接个别分支会把 error 回成**对象**。直接 `new Error(obj)` 会变成
// "[object Object]"（r3 的已知未修项里就有一条线上记录：qq_wait_for_messages 报
// `error: "\"Error: [object Object]\""`）。必须序列化成可读文本。
test('object-shaped bridge errors are rendered readably, not as [object Object]', async () => {
  const callTool = loadSnowlumaTools(async () => Response.json(
    { ok: false, error: { code: 'send/rejected', message: '消息含敏感信息，已阻止发送' } },
    { status: 200 },
  ));
  const result = await callTool('qq_send_group_message', { groupId: '456', message: 'fixture' });
  assert.equal(result.isError, true);
  const text = String(result.content[0].text);
  assert.ok(!/\[object Object\]/.test(text), `错误文本不得是不可读的对象：${text}`);
  assert.match(text, /send\/rejected|阻止发送/, `应带出对象里的原因：${text}`);
});

// 回归：桥接用 200 + {ok:false} 表达业务失败（例如发送被安全审计拦截）。
// agentApi 若不检查 body.ok，就会把「被拦截」当成「发送成功」报给模型 ——
// 模型据此认为消息已发出，既不再重试也不告诉用户，是典型的静默错误。
test('a bridge 200 with ok:false is reported to the model as a failure', async () => {
  const callTool = loadSnowlumaTools(async () => Response.json(
    { ok: false, error: '消息含敏感信息，已阻止发送' },
    { status: 200 },
  ));
  const result = await callTool('qq_send_group_message', { groupId: '456', message: 'fixture' });
  assert.equal(result.isError, true, 'ok:false 必须作为工具错误返回');
  assert.match(result.content[0].text, /阻止发送/);
});

// 回归：旧只读工具没有会话令牌，只能用在封闭 agent（管理员私聊）里。
// 桥接的 /api/status 对「带 agent 令牌」的调用返回最小对象（不含 mode 字段），
// 于是「看到 reserved2 才拒绝」的黑名单写法会判定为假 ⇒ 在二代仿真模式下放行，
// 把白名单群名、群成员名单注入模型上下文。
test('legacy read tools fail closed unless the bridge reports closed-agent', async () => {
  // 注册期模式 = closed-agent（工具确实存在），运行期模式被换掉 → 必须 fail closed。
  for (const status of [
    { mode: 'reserved2' }, { mode: 'chat' }, { mode: 'reserved' },
    {},                       // 无 mode 字段（桥接对 agent 流量返回的最小状态）
  ]) {
    const callTool = loadSnowlumaTools(async () => Response.json(status), null, null, 'closed-agent');
    const result = await callTool('qq_list_groups', {});
    assert.equal(result.isError, true, `mode=${status.mode ?? '(缺失)'} 时旧只读工具必须拒绝`);
  }
  // 只有确认是 closed-agent 才放行
  const callTool = loadSnowlumaTools(async (url) => {
    if (String(url).includes('/api/status')) return Response.json({ mode: 'closed-agent' });
    return Response.json({ status: 'ok', retcode: 0, data: [{ group_id: 456, group_name: 'fixture' }] });
  }, null, null, 'closed-agent');
  const result = await callTool('qq_list_groups', {});
  assert.notEqual(result.isError, true, 'closed-agent 下应放行');
});

// 新增：旧只读工具必须在**注册期**就按桥接模式收敛（只影响 schema 成本，不影响安全边界）。
// 背景：实测一份 reserved2 会话的请求头有 58 个工具 / 45.5 KB schema，其中 3 个旧只读工具
// 必然 403 却照样占位，还诱导模型误调（turn10 踩过一次）。
test('legacy read tools are not registered at all outside closed-agent', async () => {
  // 2026-12-16：v2 读工具受 config.socialV2.tools 开关控制（getActiveMembers 当前为 false，
  // 是 12-14 为省 token 有意关掉的）。断言不能再硬编码 true，否则关一个开关就假红。
  const cfgTools = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8')).socialV2?.tools ?? {};
  for (const mode of ['reserved2', 'chat', 'reserved']) {
    const callTool = loadSnowlumaTools(async () => Response.json({ mode }), null, null, mode);
    assert.equal(callTool.has('qq_list_groups'), false, `${mode} 下不该注册 qq_list_groups`);
    assert.equal(callTool.has('qq_get_group_history'), false, `${mode} 下不该注册 qq_get_group_history`);
    // 带令牌的 v2 读工具在任何模式下都该在（除非 config 把对应开关显式关掉）
    assert.equal(callTool.has('qq_get_group_members'), cfgTools.getGroupMembers !== false, `${mode} 下 v2 群成员工具应与 config 开关一致`);
    assert.equal(callTool.has('qq_get_active_members'), cfgTools.getActiveMembers !== false, `${mode} 下 v2 活跃成员工具应与 config 开关一致`);
  }
  const closed = loadSnowlumaTools(async () => Response.json({ mode: 'closed-agent' }), null, null, 'closed-agent');
  assert.equal(closed.has('qq_list_groups'), true, 'closed-agent 下旧只读工具必须存在');
});

// 拒绝时绝不能把 config.json 的群白名单回吐给模型。
// 覆盖两条路：v2 群成员工具（桥接 403）与旧只读历史工具（closed-agent 下才注册）。
test('denied group reads never reveal the group allowlist', async () => {
  const fixtureConfig = { allow: { groups: ['111111', '222222'] } };
  for (const mode of ['reserved2', 'closed-agent']) {
    const calls = [];
    const callTool = loadSnowlumaTools(async (url) => {
      calls.push(String(url));
      if (String(url).includes('/api/status')) return Response.json({ mode });
      // v2 群成员端点：越权时只回一句通用拒绝，不带白名单
      if (String(url).includes('/api/socialV2/group-members')) {
        return Response.json({ ok: false, error: '目标不在当前模式允许范围内' }, { status: 403 });
      }
      assert.fail('denied group read must not call OneBot');
    }, fixtureConfig, null, mode);

    const v2 = await callTool('qq_get_group_members', { key: 'group:999999', token: 'fixture-agent-token' });
    assert.equal(v2.isError, true, `v2 群成员工具在 ${mode} 下必须失败`);
    assert.doesNotMatch(v2.content[0].text, /111111|222222/);

    if (mode === 'closed-agent') {
      const legacy = await callTool('qq_get_group_history', { groupId: '999999' });
      assert.equal(legacy.isError, true, 'closed-agent 下非白名单群必须拒绝');
      assert.doesNotMatch(legacy.content[0].text, /111111|222222/);
    } else {
      // reserved2 下旧只读工具根本没注册：连"被拒绝"的机会都不给
      assert.equal(callTool.has('qq_get_group_history'), false);
    }
    assert.ok(calls.length >= 1, '应当只经过桥接的鉴权/拒绝路径');
  }
});
