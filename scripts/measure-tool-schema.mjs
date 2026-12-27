// 量工具 schema 的常驻成本（2026-12-20）。
// 为什么量：社区（AWS AGENTCOST02 / TagOut）都说"每轮重发全量工具目录"是最大的一笔隐藏开销，
// 而我们的分块审计只看得到 prompt 正文，看不到 schema。这里用假 ctx 把每个插件 apply 一遍，
// 把注册出来的工具定义原样 JSON 化，量它有多少字、多少个。
import { pathToFileURL } from 'node:url';

const PLUGINS = [
  'her-selftools', 'her-album', 'her-qq-say', 'her-wikiedit', 'her-review',
  'her-life-clock', 'her-browser', 'her-desktop', 'her-life',
];
const ROOT = 'D:/agent-data/.dsh/plugins';

const measure = async (name) => {
  const file = `${ROOT}/${name}/lib/index.js`;
  let mod;
  try { mod = await import(pathToFileURL(file).href); } catch (error) { return { name, error: `导入失败：${error.message}` }; }
  if (typeof mod.apply !== 'function') return { name, error: '没有 apply' };
  const registered = [];
  const ctx = {
    get: (k) => (k === 'tools' ? { register: (t) => { registered.push(t); return () => {}; } } : undefined),
    on: () => () => {},
    inject: () => {},
    logger: { warn: () => {}, info: () => {} },
  };
  try { mod.apply(ctx, { stateDir: 'D:/qq-bridge/state' }); } catch (error) { return { name, error: `apply 抛错：${error.message}` }; }
  const rows = registered.map((t) => ({
    tool: String(t?.name || '?'),
    chars: JSON.stringify({ name: t?.name, description: t?.description, parameters: t?.parameters }).length,
  }));
  return { name, tools: rows.length, chars: rows.reduce((s, r) => s + r.chars, 0), rows };
};

let total = 0;
for (const name of PLUGINS) {
  const r = await measure(name);
  if (r.error) { console.log(`${name.padEnd(16)} —  ${r.error}`); continue; }
  if (!r.tools) { console.log(`${name.padEnd(16)} —  没注册工具`); continue; }
  total += r.chars;
  console.log(`${name.padEnd(16)} ${String(r.tools).padStart(2)} 个  ${String(r.chars).padStart(5)} 字  ${r.rows.map((x) => `${x.tool}:${x.chars}`).join(' ')}`);
}
console.log(`\n合计常驻 schema：${total} 字（这只是插件侧的；桥的 qq_* 与宿主自带工具另算）`);
