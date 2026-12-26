// her-memory-cli — 命令行查她记得什么、还缺什么。只读，不改她的库。
// 用法：
//   node her-memory-cli.mjs stats
//   node her-memory-cli.mjs catalog
//   node her-memory-cli.mjs gaps
//   node her-memory-cli.mjs relations "老大"
//   node her-memory-cli.mjs find "失败 压缩" [--limit=5]
//   node her-memory-cli.mjs read <ref>
import { pathToFileURL } from 'node:url';

const { createMemory } = await import(pathToFileURL('D:/agent-data/.dsh/plugins/her-memory/lib/index.js').href);
const [command, ...rest] = process.argv.slice(2);
const flag = (name, fallback) => {
    const hit = process.argv.find(a => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
};
const memory = createMemory({ worldDir: flag('world', process.env.HER_WORLD_DIR) });

try {
    if (command === 'stats') {
        const s = memory.stats();
        console.log(`世界：${s.worldDir}`);
        console.log(`认识页 ${s.pages} 页 / ${s.pageChars} 字；归档 ${s.archiveReadable ? `可读，${s.records} 条、跨 ${s.chatDays} 天` : '读不到'}`);
    }
    else if (command === 'catalog') {
        console.log(memory.catalog() ?? '（她还没有写过任何认识页）');
    }
    else if (command === 'gaps') {
        console.log(memory.gaps() ?? '（没有断链，目录也齐）');
    }
    else if (command === 'relations') {
        const r = memory.relations(rest.join(' '));
        console.log(r.found ? JSON.stringify(r, null, 2) : `没有这一页；相近的：${(r.near || []).join('、') || '（无）'}`);
    }
    else if (command === 'find') {
        const result = memory.find(rest.join(' '), { limit: Number(flag('limit', 5)) });
        if (!result.wiki.length && !result.chat.length)
            console.log('（没找到）');
        for (const hit of result.wiki)
            console.log(`[页] ${hit.title}｜${hit.excerpt}`);
        for (const hit of result.chat)
            console.log(`[聊天] ${hit.time} ${hit.title}｜${hit.excerpt.replace(/\s+/g, ' ')}`);
    }
    else if (command === 'read') {
        const item = memory.read(rest[0]);
        console.log(`${item.time} ${item.title}\n${item.content}`);
    }
    else {
        console.log('用法：stats | catalog | gaps | relations <页名> | find <词> | read <ref>');
    }
}
finally {
    memory.close();
}
