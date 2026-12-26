// 验证探针 v2：直接读 agent preset registry 的挂载树（registry.inspectCompositions /
// generation.mount.tree），而不是主 loader.entries()——preset 走 createScope 独立子树，
// 主 loader 枚举不到它，这正是上一版 0/20 假阴性的原因。
import fs from 'node:fs';

export const name = 'dsh-preset-verify';

const WATCH = [
  'tool-pwsh', 'tool-fs', 'tool-fs-search', 'tool-jobs', 'agent-instructions',
  'skill-filesystem', 'tool-skill', 'command-goal', 'tool-goal', 'plan-mode',
  'compaction-basic', 'command-compact', 'tool-result-pruner',
  'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork',
  'workflow-ptc', 'tool-workflow', 'tool-todo', 'tool-web',
];
const STATE = { 0: 'PENDING', 1: 'LOADING', 2: 'ACTIVE', 3: 'FAILED', 4: 'DISPOSED', 5: 'UNLOADING' };

export function apply(ctx, config = {}) {
  const OUT = config.out || '/home/user\\.dsh\\logs\\preset-verify-v2.log';
  const delay = Number(config.delayMs ?? 60000);

  const write = (s) => {
    const line = '[preset-verify] ' + s;
    try { console.log(line); } catch { /* 忽略 */ }
    try { fs.appendFileSync(OUT, line + '\n'); } catch { /* 忽略 */ }
  };
  const safe = (fn, dflt) => {
    try { const v = fn(); return v === undefined ? dflt : v; } catch { return dflt; }
  };
  // 从 moduleName 里捞出包短名，用于按 id 也能对上
  const shortOf = (n) => (typeof n === 'string' ? n.replace(/^@[^/]+\//, '') : '');

  const dump = async (phase) => {
    const reg = safe(() => ctx.get?.('agentPresets'), null);
    if (!reg) { write(phase + ' agentPresets 服务不可达，无法审计 preset 树'); return; }
    write(phase + ' defaultId = ' + safe(() => reg.defaultId, '?'));

    // 逐个 preset 审计其挂载树
    const list = await safe(() => reg.list?.(), undefined) || [];
    for (const row of list) {
      write(phase + ' preset ' + String(row.id).padEnd(12) + ' broken=' + (row.broken ?? '-'));
    }

    // 取当前默认 preset 的 generation
    let gen;
    try { gen = await reg.retain?.(undefined); }
    catch (e) { write(phase + ' retain(default) 失败：' + (e?.message ?? e)); return; }
    if (!gen?.mount?.tree) { write(phase + ' 默认 preset 没有挂载树'); return; }

    const tree = gen.mount.tree;
    write(phase + ' 默认 preset 挂载树 id = ' + safe(() => gen.mount.presetId, '?'));
    let entries = [];
    try { entries = [...(tree.entries?.() ?? [])]; }
    catch (e) { write(phase + ' tree.entries() 失败：' + (e?.message ?? e)); }

    const agg = new Map();
    for (const entry of entries) {
      if (safe(() => entry.options?.group, false)) continue;
      const id = safe(() => entry.options?.id, undefined);
      const nm = shortOf(safe(() => entry.options?.name, ''));
      const st = safe(() => entry.fiber?.state, undefined);
      const label = STATE[st] ?? ('state=' + st);
      for (const key of [id, nm]) {
        if (!key) continue;
        if (!agg.has(key)) agg.set(key, { total: 0, states: {} });
        const slot = agg.get(key);
        slot.total += 1;
        slot.states[label] = (slot.states[label] || 0) + 1;
      }
    }

    write(phase + ' ===== preset 子树里的 20 个目标 entry =====');
    let ok = 0;
    for (const id of WATCH) {
      const slot = agg.get(id);
      if (!slot) { write(phase + '   ' + id.padEnd(24) + ' ✗ 不在 preset 树中'); continue; }
      const parts = Object.entries(slot.states).map(([k, v]) => k + '×' + v).join(', ');
      const active = (slot.states.ACTIVE || 0) > 0;
      if (active) ok += 1;
      write(phase + '   ' + id.padEnd(24) + (active ? ' ✓ ACTIVE' : ' ✗ 无 ACTIVE') + '  [' + parts + ']');
    }
    write(phase + ' 结论：' + ok + '/' + WATCH.length + ' 个目标 entry 在 preset 树中 ACTIVE');
    // 释放 retain 引用，避免影响后续会话组合
    try { gen.users--; } catch { /* 忽略 */ }
  };

  const t = setTimeout(() => { void dump('第1次').catch((e) => write('dump 异常：' + (e?.message ?? e))); }, delay);
  t.unref?.();
  ctx.effect(() => () => clearTimeout(t), 'preset-verify: timer');
}
