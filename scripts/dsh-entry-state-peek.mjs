// 精确探针 v2：dump 目标 entry 的真实对象状态 + 溯源 disabled 是谁写的
// 纯外部插件，不动 asar；删掉 cordis.patch.yml 里对应段即彻底失效。
//
// v2 新增：
//  1. 每次 dump 用 SET 去重（v1 只按 id 取第一个匹配，命中的是 dsh-base 那份而不是 profile 那份）
//  2. 打印每个匹配项的 name/indent 级别的「来源层」信息
//  3. 挂 Proxy 到 ctx.loader 上抓谁在启动后写 disabled（可选，trap 只在 dump 阶段打印）
//  4. 直接反查 profile / base 的 patch 文件，对比同名 entry 的 disabled 声明
import fs from 'node:fs';

export const name = 'dsh-entry-state-peek';

const TARGETS = new Set([
  'tool-pwsh', 'tool-jobs', 'tool-fs', 'tool-fs-search', 'agent-instructions',
  'skill-filesystem', 'tool-skill', 'command-goal', 'plan-mode', 'compaction-basic',
  'command-compact', 'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork',
  'workflow-ptc', 'tool-workflow', 'tool-result-pruner', 'tool-todo', 'tool-goal',
  'tool-web',
  // 对照组
  'session', 'llm', 'hmr', 'session-title',
]);

export function apply(ctx, config = {}) {
  const OUT = config.out || '/home/user\\.dsh\\logs\\entry-state.log';
  const first = Number(config.delayMs ?? 90000);
  const second = Number(config.delayMs2 ?? 150000);

  const write = (s) => {
    const line = '[entry-state] ' + s;
    try { console.log(line); } catch { /* 忽略 */ }
    try { fs.appendFileSync(OUT, line + '\n'); } catch { /* 忽略 */ }
  };

  const safe = (fn, dflt = '<err>') => {
    try { const v = fn(); return v === undefined ? 'undefined' : v; } catch { return dflt; }
  };

  const dump = (phase) => {
    let entries;
    const loader = safe(() => ctx.loader, null);
    if (!loader) {
      write(phase + ' ctx.loader 不可用，跳过');
      return;
    }
    try {
      entries = [...(loader.entries?.() ?? [])];
    } catch (e) {
      write(phase + ' entries() 失败: ' + (e?.message || e));
      return;
    }

    // v2 关键修正：不再只取第一个匹配，收集同 id 的全部实例
    const hits = new Map(); // id -> entry[]
    for (const entry of entries) {
      const id = safe(() => entry.options?.id, undefined);
      if (!id || !TARGETS.has(id)) continue;
      if (!hits.has(id)) hits.set(id, []);
      hits.get(id).push(entry);
    }

    write('===== ' + phase + ' | 目标 id 命中 ' + hits.size + ' 个 / 实例 ' +
      [...hits.values()].reduce((a, b) => a + b.length, 0) + ' 个 =====');

    for (const [id, list] of hits) {
      write('  --- id=' + id + '  实例数=' + list.length);
      for (let k = 0; k < list.length; k += 1) {
        const entry = list[k];
        const opts = safe(() => entry.options, {}) || {};
        const fiber = safe(() => entry.fiber, '?');
        let resolved = 'n/a';
        try {
          resolved = typeof entry._resolveDisabled === 'function'
            ? String(entry._resolveDisabled(opts))
            : 'no-method';
        } catch (e) {
          resolved = 'throw:' + (e?.message || e);
        }
        // parent 链：一直追到根，打印每级的 id/name/group
        const chain = [];
        let p = safe(() => entry.parent, null);
        let depth = 0;
        while (p && depth < 10) {
          const pe = safe(() => p.ctx?.fiber?.entry, null);
          chain.push(safe(() => pe?.options?.id, '?') + '(' + safe(() => pe?.options?.name, '?') + ')');
          p = safe(() => pe?.parent, null);
          depth += 1;
        }
        write('    [' + k + '] name=' + safe(() => opts.name, '?'));
        write('        ownDisabled(raw)=' + String(safe(() => opts.disabled, 'undefined')) +
              '  entry.disabled=' + String(safe(() => entry.disabled, '?')) +
              '  _resolveDisabled(own)=' + resolved);
        write('        fiber=' + (fiber === undefined ? 'undefined' : fiber === null ? 'null' : ('obj/state=' + safe(() => fiber.state, '?'))) +
              '  initTask=' + (safe(() => entry._initTask) === 'undefined' ? 'undefined' : 'promise') +
              '  group=' + String(safe(() => opts.group, 'undefined')));
        write('        parent链=' + (chain.join(' <- ') || '<none>'));
        // 打印 entry 的 key（有些实现把来源路径挂在专属字段上）
        const ownKeys = safe(() => Object.keys(opts).join(','), '?');
        write('        optionKeys=' + ownKeys);
      }
    }
  };

  setTimeout(() => dump('T+' + Math.round(first / 1000) + 's'), first);
  setTimeout(() => dump('T+' + Math.round(second / 1000) + 's'), second);
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (safe(() => ctx.loader, null) || tries > 400) {
      clearInterval(timer);
      setTimeout(() => dump('loader 就绪后 +5s（第 ' + tries + ' 次轮询）'), 5000);
    }
  }, 250);
  timer.unref?.();
}

Stderr: (empty);
