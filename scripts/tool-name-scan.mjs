// tool-name-scan.mjs — 查插件之间重名工具（2026-12-14）
// 为什么要有这个：社区结论是 MCP/工具宿主对同名工具静默解析（Python SDK 先注册者胜、TS SDK 后注册者覆盖），
// 不报错、不告警。相册从 her-world 拆到 her-album 后，两边的 keep_photo/list_photos/forget_photo 同名，
// 谁生效取决于加载顺序。这里把当前所有插件的工具名扫出来、列出冲突，供人工确认后再决定改名或卸旧。
// 用法：node scripts/tool-name-scan.mjs [--json]
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = [
    '/home/user/.dsh/plugins',
    '/home/user/.dsh/profiles/desktop/local-plugins',
    'D:/agent-data/.dsh/plugins',
    'D:/agent-data/.dsh/profiles/desktop/local-plugins',
];
const TOOL_RE = /defineTool\s*\(\s*\{[\s\S]{0,400}?name\s*:\s*['"`]([A-Za-z0-9_.-]+)['"`]/g;

function walk(dir, out = [], depth = 0) {
    if (depth > 6) return out;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
        if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('_backup')) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p, out, depth + 1);
        else if (/\.(js|mjs|cjs)$/.test(e.name)) {
            try { if (statSync(p).size < 2 * 1024 * 1024) out.push(p); } catch { /* 跳过读不到的文件 */ }
        }
    }
    return out;
}

const found = new Map(); // toolName -> Set(plugin/file)
for (const root of ROOTS) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const pluginDir = join(root, dir.name);
        const files = walk(pluginDir).filter((f) => /(?:^|[\\/])(lib|src)[\\/]/.test(f) || /index\.(js|mjs)$/.test(f));
        for (const file of files) {
            let text;
            try { text = readFileSync(file, 'utf8'); } catch { continue; }
            if (!text.includes('defineTool')) continue;
            for (const m of text.matchAll(TOOL_RE)) {
                const name = m[1];
                if (!found.has(name)) found.set(name, new Set());
                found.get(name).add(`${dir.name}/${file.slice(pluginDir.length + 1).replace(/\\/g, '/')}`);
            }
        }
    }
}

const dups = [...found.entries()].filter(([, owners]) => new Set([...owners].map((o) => o.split('/')[0])).size > 1);
if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ tools: found.size, duplicates: dups.map(([name, owners]) => ({ name, owners: [...owners] })) }, null, 2));
} else {
    console.log(`扫描到工具名 ${found.size} 个；跨插件重名 ${dups.length} 个`);
    for (const [name, owners] of dups) console.log(`  冲突 ${name}: ${[...owners].join(' | ')}`);
    if (!dups.length) console.log('  没有跨插件重名');
}
