// 地点目录工具的自检（2026-12-19）：不启 DSH，直接把 MCP 的 register 函数喂给一个假 server，
// 把 qq_list_channels 真正跑一遍。验证的是「她会看到的输出」，不是"代码看着对"。
//
//   node scripts/test-channel-directory.mjs
//
// 会真的问一次 OneBot 网关要群列表/好友列表（只读），不往任何地方发消息。
import { registerCoreSocialTools } from '../src/mcp/mcp-snowluma-tools-core-social.mjs';

const tools = new Map();
const fakeServer = {
  tool(name, description, schema, handler) {
    tools.set(name, { description, schema, handler });
  }
};

registerCoreSocialTools(fakeServer);

const t = tools.get('qq_list_channels');
if (!t) {
  console.error('✗ qq_list_channels 没有注册上');
  process.exit(1);
}
console.log(`✓ 已注册 qq_list_channels（描述 ${t.description.length} 字，无参数：${Object.keys(t.schema).length === 0}）`);

const res = await t.handler({});
const text = res?.content?.[0]?.text ?? '';
if (res?.isError) {
  console.error(`✗ 调用失败：${text}`);
  process.exit(1);
}

let payload;
try { payload = JSON.parse(text); } catch {
  console.error(`✗ 返回不是 JSON：${text.slice(0, 200)}`);
  process.exit(1);
}

const places = payload?.places ?? [];
console.log(`✓ 返回 ${places.length} 个地点`);
for (const p of places) {
  console.log(`   ${p.kind} ${p.key}  ${p.name}  未读 ${p.unread}  最后 ${p.lastAt || '-'}`);
}
const groups = places.filter((p) => p.kind === '群');
const named = groups.filter((p) => p.name && !p.name.startsWith('（'));
if (!groups.length) {
  console.error('✗ 白名单里没有群，目录等于没用');
  process.exit(1);
}
if (!named.length) {
  console.error('✗ 群名一个都没拿到（网关没给 group_list？）');
  process.exit(1);
}
if (!payload.hint) {
  console.error('✗ 缺 hint：她看到表也不知道能自己过去');
  process.exit(1);
}
console.log(`✓ 群名可用 ${named.length}/${groups.length}，hint 已带`);
