// 桥接后端 MCP 工具名收集器直测：`collectBridgeBackendToolNames`（scripts/dsh-tool-names.mjs）。
//
// 口径：这是桥接自己挂给会话的后端注册集合（src/mcp 的 server.tool('name', ...)），
// 与 DSH 包/插件守卫名单是两个独立口径。本测试只验收集器形状解析正确、不漏扫、
// 不抽非法名；现役/退役判定由对账闸（check-tool-prompt-consistency / restrict）负责。
//
// 2026-12-22 实测基线：src/mcp 下 131 个 server.tool 调用、去重 131 个名字，
// 全部首参在下一行。后端加工具只会增不会减，故数量只设下限防「整段扫描失效」，
// 不在正常新增工具时假红；精确数量随测试输出可见。

import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectBridgeBackendToolNames, TOOL_NAME_RE } from './dsh-tool-names.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('扫到 src/mcp 下的后端工具文件', () => {
  const { names, files } = collectBridgeBackendToolNames();
  assert.ok(files.length > 0, '应扫到 src/mcp 下的 .js/.mjs 文件');
  assert.ok(names.size > 0, '应抽到至少一个注册工具名');
});

test('抽到的名字全部合规，无空串/非法形态', () => {
  const { names } = collectBridgeBackendToolNames();
  for (const name of names.keys()) {
    assert.ok(TOOL_NAME_RE.test(name), `工具名 ${JSON.stringify(name)} 形态不合规`);
    assert.ok(name.length > 0, '不允许空名');
  }
});

test('下一行首参形状能正确解析（已知样本在集合内）', () => {
  const { names } = collectBridgeBackendToolNames();
  for (const known of ['memory_query', 'memory_write']) {
    assert.ok(names.has(known), `后端注册工具 ${known} 应被抽到`);
  }
});

test('数量基线：未整段漏扫（当前 131，下限 100）', () => {
  const { names, files } = collectBridgeBackendToolNames();
  console.log(`  ℹ️  src/mcp 文件 ${files.length} 个；后端注册工具名 ${names.size} 个（基线 131）`);
  assert.ok(names.size >= 100, `抽到 ${names.size} 个，低于下限 100，疑似整段漏扫`);
});

test('后端集合不混入 DSH 包/插件目录（口径独立）', () => {
  const { names, files } = collectBridgeBackendToolNames();
  const mcpDir = path.join(ROOT, 'src', 'mcp');
  for (const f of files) {
    assert.ok(path.resolve(f).startsWith(mcpDir), `收集文件应在 src/mcp 内：${f}`);
  }
  assert.ok(names.size > 0);
});
