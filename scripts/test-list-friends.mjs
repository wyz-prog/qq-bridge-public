// qq_list_friends 端到端测试：真的 spawn MCP server，走 stdio 调工具。
// 断言重点：
//   1. 工具已注册（reserved2 模式下也要在）
//   2. 默认只返回白名单内的好友，且给出 key=private:QQ号
//   3. scope="all" 展开全部，白名单外标 canMessage=false
//   4. 自己的设备（我的电脑/手机/Pad）不算好友
// 运行：node scripts/test-list-friends.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`✓ ${name}`);
  } else {
    fail += 1;
    console.log(`✗ ${name}${extra ? '  →  ' + extra : ''}`);
  }
}

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
const allowPrivate = (cfg.allow?.private ?? []).map(String);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js')],
  cwd: ROOT,
  stderr: 'pipe'
});
const client = new Client({ name: 'test-list-friends', version: '0.0.1' }, { capabilities: {} });

function textOf(res) {
  return (res?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

try {
  await client.connect(transport);

  console.log('## 工具注册');
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  ok(names.includes('qq_list_friends'), 'qq_list_friends 已注册');
  ok(!names.includes('qq_list_groups'), 'reserved2 下仍不注册旧 qq_list_groups（未回归）');

  console.log('\n## 默认 scope=allowed');
  const r1 = await client.callTool({ name: 'qq_list_friends', arguments: {} });
  const t1 = textOf(r1);
  console.log(t1);
  ok(!r1.isError, '默认调用未报错');
  ok(/可私聊的好友/.test(t1), '标题是「可私聊的好友」');
  for (const id of allowPrivate) {
    const inFriends = t1.includes(`QQ ${id}`);
    // 只有真正存在于账号好友列表里的白名单号才应出现
    if (inFriends) ok(t1.includes(`key=private:${id}`), `白名单命中 ${id} 并给出 key`);
  }
  const listedIds = [...t1.matchAll(/QQ (\d+)/g)].map((m) => m[1]);
  ok(listedIds.every((id) => allowPrivate.includes(id)), '默认不返回白名单外的 QQ 号', listedIds.join(','));
  ok(!/canMessage=false/.test(t1), '默认视图不出现 canMessage=false');

  console.log('\n## scope=all');
  const r2 = await client.callTool({ name: 'qq_list_friends', arguments: { scope: 'all' } });
  const t2 = textOf(r2);
  console.log(t2);
  const allIds = [...t2.matchAll(/QQ (\d+)/g)].map((m) => m[1]);
  ok(!r2.isError, 'scope=all 未报错');
  ok(allIds.length >= listedIds.length, 'scope=all 数量 >= 默认视图', `${allIds.length} vs ${listedIds.length}`);
  const outside = allIds.filter((id) => !allowPrivate.includes(id));
  ok(outside.length === 0 || /canMessage=false/.test(t2), '白名单外的号都带 canMessage=false 标记');
  ok(!/我的电脑|我的手机|我的Pad|我的平板/i.test(t2), '自己的设备已从通讯录过滤');
} catch (e) {
  fail += 1;
  console.log('✗ 端到端调用抛错:', e?.message ?? e);
} finally {
  await client.close().catch(() => {});
}

console.log(`\n=== ${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail === 0 ? 0 : 1);
