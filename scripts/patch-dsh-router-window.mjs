// 路由组合窗口补丁（2026-11-19，方案 B+C + 持久化兜底）：
//
// 症状：DSH 桌面「家」里看不到上下文环（圆环+百分比），同时自动压缩静默不工作。
// 根因：dsh-router 的 comboContextWindow 只读**内存**模型表；组合里任何一家供应商
//       还没缓存过就直接 return undefined（不猜）。DSH 重启后缓存是冷的，若那家上游
//       模型接口拉取失败（或预热还没跑到），整个会话都报不出 contextWindow，
//       而 dsh-compaction-basic 在拿不到窗口时直接抛错并**静默关闭自动压缩**。
//
// 方案 B：某家没缓存时跳过它，按已知供应商的最小窗口算（原逻辑：一家未知 → 整体未知）。
// 方案 C：启动预热改为「按供应商去重 + 失败重试 3 次（5s/10s）+ 成功/失败都落日志」，
//         这样下次哪家拉不到能直接在 desktop.log 里看到名字。
// 持久化：把每家的模型表落盘到 ~/.dsh/cache/router-models/<供应商>.json，启动时回填——
//         这是对 B 的代价（跳过未知供应商 → 百分比可能偏乐观）的修正：缓存跨重启存活，
//         几乎不会走到「未知」分支；B 只作为最后兜底。
//
// 幂等：升级 dsh-router-core 后跑一次即可；每段补丁各自带标记，已打过就跳过。
// 备份：~/.dsh/_backup-router-window-<日期>/（独立目录，不留在 profile 里，免得 doctor 报残留）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PKG = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-router-core');
const LIB = path.join(PKG, 'lib', 'index.js');
const SRC_ENTRY = path.join(PKG, 'src', 'index.ts');
const SRC_ROUTER = path.join(PKG, 'src', 'router', 'index.ts');
const MARK = '本地补丁·窗口兜底';
const MARK2 = '本地补丁·模型表持久化';

/** 单文件按段替换：每段带自己的标记，已打过跳过；结构对不上直接报错，绝不盲改。 */
function patchFile(file, pairs, { optional = false } = {}) {
  if (!fs.existsSync(file)) {
    if (optional) return 'skip';
    throw new Error(`找不到文件：${file}`);
  }
  const src = fs.readFileSync(file, 'utf8');
  let next = src;
  let applied = 0;
  for (const [i, { old, neo, mark }] of pairs.entries()) {
    if (mark && next.includes(mark)) continue;
    if (!next.includes(old)) {
      throw new Error(`${path.basename(file)} 第 ${i + 1} 段没找到预期代码（上游结构变了）：先人工比对，再更新本脚本`);
    }
    next = next.replace(old, neo);
    applied++;
  }
  if (applied === 0) return 'already';
  const stamp = new Date().toISOString().slice(0, 10);
  const backupDir = path.join(os.homedir(), '.dsh', `_backup-router-window-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  const flat = path.relative(PKG, file).replace(/[\\/]/g, '__');
  fs.copyFileSync(file, path.join(backupDir, flat));
  fs.writeFileSync(file, next, 'utf8');
  return `patched ${applied} 段 -> 备份 ${path.join(backupDir, flat)}`;
}

const libPairs = [
  {
    mark: MARK,
    // B：未知供应商从「整体放弃」改成「跳过」
    old: `\t\t\tconst hit = this.modelsCache.get(supplierId);\n\t\t\tif (hit === void 0) return void 0;`,
    neo: `\t\t\tconst hit = this.modelsCache.get(supplierId);\n\t\t\t// ${MARK}（2026-11-19）：只跳过「这家还没缓存」的供应商，按已知模型取最小值。\n\t\t\t// 原逻辑任何一家未知就整体返回 undefined → 界面上下文环消失、自动压缩静默关闭。\n\t\t\tif (hit === void 0) continue;`,
  },
  {
    mark: '本地补丁·预热日志',
    // C：预热去重 + 重试 + 日志（另写文件：ctx.logger 在本机不落盘，desktop.log 里搜不到 [dsh-router]）
    old: `\t\t(async () => {\n\t\t\tfor (const c of await router.combos()) for (const ref of c.models) {\n\t\t\t\tconst at = ref.indexOf(",");\n\t\t\t\tif (at < 0) continue;\n\t\t\t\ttry {\n\t\t\t\t\tawait router.modelsOf(ref.slice(0, at));\n\t\t\t\t} catch {}\n\t\t\t}\n\t\t})().catch(() => {});`,
    neo: `\t\t// 本地补丁·预热日志（2026-11-19）：ctx.logger 在本机不落盘，预热成败只能看 ~/.dsh/logs/router-warmup.log\n\t\tconst warmLog = (msg) => { try { const f = join(homedir(), ".dsh", "logs", "router-warmup.log"); let prev = ""; try { prev = readFileSync(f, "utf8"); } catch {} writeFileSync(f, (prev.length > 20000 ? prev.slice(-20000) : prev) + new Date().toISOString() + " " + msg + "\\n"); } catch {} };\n\t\t(async () => {\n\t\t\t// ${MARK}（2026-11-19）：按供应商去重 + 失败重试 3 次（5s/10s 退避）+ 结果落日志。\n\t\t\t// 原先失败被空 catch 吞掉，日志里查不到是哪家没拉到模型表。\n\t\t\tconst supplierIds = [];\n\t\t\tfor (const c of await router.combos()) for (const ref of c.models) {\n\t\t\t\tconst at = ref.indexOf(",");\n\t\t\t\tif (at < 0) continue;\n\t\t\t\tconst supplierId = ref.slice(0, at);\n\t\t\t\tif (!supplierIds.includes(supplierId)) supplierIds.push(supplierId);\n\t\t\t}\n\t\t\twarmLog(\`start suppliers=[\${supplierIds.join(",")}]\`);\n\t\t\t// 供应商由另一个 async 任务加载（loadSuppliers），先等 active 就绪，否则 modelsOf 找不到人直接回 []。\n\t\t\tfor (let wait = 0; wait < 15 && (router.active?.length ?? 0) === 0; wait++) await new Promise((r) => setTimeout(r, 1e3));\n\t\t\tfor (const supplierId of supplierIds) {\n\t\t\t\tlet lastErr;\n\t\t\t\tfor (let attempt = 1; attempt <= 3; attempt++) {\n\t\t\t\t\ttry {\n\t\t\t\t\t\tconst got = await router.modelsOf(supplierId);\n\t\t\t\t\t\tif (!Array.isArray(got) || got.length === 0) throw new Error("该供应商未注册或模型表为空");\n\t\t\t\t\t\ttry { const hit = router.modelsCache?.get(supplierId); if (hit !== void 0) router.persistModels(supplierId, hit); } catch {}\n\t\t\t\t\t\tlastErr = void 0;\n\t\t\t\t\t\tbreak;\n\t\t\t\t\t} catch (err) {\n\t\t\t\t\t\tlastErr = err;\n\t\t\t\t\t\tif (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 5000));\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t\tif (lastErr !== void 0) {\n\t\t\t\t\tctx.logger.warn(\`[dsh-router] 预热模型表失败 supplier=\${supplierId}（已重试 3 次）: \${lastErr?.message ?? lastErr}；该家窗口暂不可知，comboContextWindow 会跳过它\`);\n\t\t\t\t\twarmLog(\`fail supplier=\${supplierId}: \${lastErr?.message ?? lastErr}\`);\n\t\t\t\t} else {\n\t\t\t\t\tlog(\`预热模型表 ok supplier=\${supplierId}\`);\n\t\t\t\t\twarmLog(\`ok supplier=\${supplierId}\`);\n\t\t\t\t}\n\t\t\t}\n\t\t})().catch((err) => {\n\t\t\tctx.logger.warn(\`[dsh-router] 预热任务异常: \${err?.message ?? err}\`);\n\t\t\twarmLog(\`task error: \${err?.message ?? err}\`);\n\t\t});`,
  },
  {
    mark: MARK2,
    // 构造时回填磁盘缓存
    old: `\t\tthis.usage = new UsageStore(stateFile);\n\t\tthis.loadCombos();`,
    neo: `\t\tthis.usage = new UsageStore(stateFile);\n\t\tthis.loadCombos();\n\t\t// ${MARK2}（2026-11-19）·启动回填：重启后直接从磁盘回填模型表，窗口不必等预热\n\t\t// （预热失败时界面也不会把上下文环整块藏起来）。\n\t\tthis.loadPersistedModels();`,
  },
  {
    mark: '·刷新落盘',
    // 刷新成功即落盘
    old: `\t\t\tthis.modelsCache.set(supplierId, {\n\t\t\t\tmodels,\n\t\t\t\tfetchedAt: Date.now()\n\t\t\t});\n\t\t\treturn models;`,
    neo: `\t\t\tconst snapshot = {\n\t\t\t\tmodels,\n\t\t\t\tfetchedAt: Date.now()\n\t\t\t};\n\t\t\tthis.modelsCache.set(supplierId, snapshot);\n\t\t\t// ${MARK2}（2026-11-19）·刷新落盘：落盘一份，供下次启动回填。\n\t\t\tthis.persistModels(supplierId, snapshot);\n\t\t\treturn models;`,
  },
  {
    mark: '·方法体',
    // 新增三个方法
    old: `\t/** 失效某供应商的模型缓存（增删改模型后调用）。 */\n\tinvalidateModels(supplierId) {`,
    neo: `\t/**\n\t* ${MARK2}（2026-11-19）·方法体：内存缓存一重启就空，组合窗口跟着变 undefined，\n\t* 界面上下文环消失、自动压缩静默关闭。这里把每家模型表落盘到\n\t* ~/.dsh/cache/router-models/<供应商>.json，启动时回填（fetchedAt 保留，过期仍会后台刷新）。\n\t* 注意：整份快照原样落盘，别只挑 id/context_length——面板还要读 enabled/custom。\n\t*/\n\tmodelsCacheDir() {\n\t\treturn join(homedir(), ".dsh", "cache", "router-models");\n\t}\n\tloadPersistedModels() {\n\t\ttry {\n\t\t\tconst dir = this.modelsCacheDir();\n\t\t\tfor (const name of readdirSync(dir)) {\n\t\t\t\tif (!name.endsWith(".json")) continue;\n\t\t\t\ttry {\n\t\t\t\t\tconst f = JSON.parse(readFileSync(join(dir, name), "utf8"));\n\t\t\t\t\tif (!Array.isArray(f.models)) continue;\n\t\t\t\t\tconst supplierId = decodeURIComponent(name.slice(0, -5));\n\t\t\t\t\tif (!this.modelsCache.has(supplierId)) this.modelsCache.set(supplierId, {\n\t\t\t\t\t\tmodels: f.models,\n\t\t\t\t\t\tfetchedAt: Number(f.fetchedAt) || 0\n\t\t\t\t\t});\n\t\t\t\t} catch {}\n\t\t\t}\n\t\t} catch {}\n\t}\n\tpersistModels(supplierId, snapshot) {\n\t\ttry {\n\t\t\tconst dir = this.modelsCacheDir();\n\t\t\tmkdirSync(dir, { recursive: true });\n\t\t\twriteFileSync(join(dir, encodeURIComponent(supplierId) + ".json"), JSON.stringify(snapshot));\n\t\t} catch {}\n\t}\n\t/** 失效某供应商的模型缓存（增删改模型后调用）。 */\n\tinvalidateModels(supplierId) {`,
  },
];

const routerSrcPairs = [
  {
    mark: MARK,
    old: `      const hit = this.modelsCache.get(supplierId)\n      if (hit === undefined) return undefined // 这家还没缓存过,不猜`,
    neo: `      const hit = this.modelsCache.get(supplierId)\n      // ${MARK}（2026-11-19）：只跳过「这家还没缓存」的供应商，按已知模型取最小值。\n      // 原逻辑任何一家未知就整体返回 undefined → 界面上下文环消失、自动压缩静默关闭。\n      if (hit === undefined) continue`,
  },
  {
    mark: MARK2,
    old: `    this.usage = new UsageStore(stateFile)\n    this.loadCombos()`,
    neo: `    this.usage = new UsageStore(stateFile)\n    this.loadCombos()\n    // ${MARK2}（2026-11-19）：重启后直接从磁盘回填模型表，窗口不必等预热。\n    this.loadPersistedModels()`,
  },
  {
    mark: '·刷新落盘',
    old: `      this.modelsCache.set(supplierId, { models, fetchedAt: Date.now() })\n      return models`,
    neo: `      const snapshot = { models, fetchedAt: Date.now() }\n      this.modelsCache.set(supplierId, snapshot)\n      // ${MARK2}（2026-11-19）·刷新落盘：落盘一份，供下次启动回填。\n      this.persistModels(supplierId, snapshot)\n      return models`,
  },
  {
    mark: '·方法体',
    old: `  /** 失效某供应商的模型缓存（增删改模型后调用）。 */\n  invalidateModels(supplierId: string): void {`,
    neo: `  /**
   * ${MARK2}（2026-11-19）·方法体：内存缓存一重启就空，组合窗口跟着变 undefined，
   * 界面上下文环消失、自动压缩静默关闭。这里把每家模型表落盘到
   * ~/.dsh/cache/router-models/<供应商>.json，启动时回填（fetchedAt 保留，过期仍会后台刷新）。
   */
  modelsCacheDir(): string {
    return join(homedir(), '.dsh', 'cache', 'router-models')
  }
  loadPersistedModels(): void {
    try {
      const dir = this.modelsCacheDir()
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.json')) continue
        try {
          const f = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { models?: ModelWithEnabled[]; fetchedAt?: number }
          if (!Array.isArray(f.models)) continue
          const supplierId = decodeURIComponent(name.slice(0, -5))
          if (!this.modelsCache.has(supplierId)) this.modelsCache.set(supplierId, {
            models: f.models,
            fetchedAt: Number(f.fetchedAt) || 0
          })
        } catch { /* 单个坏文件跳过 */ }
      }
    } catch { /* 目录不存在＝首次 */ }
  }
  persistModels(supplierId: string, snapshot: unknown): void {
    try {
      const dir = this.modelsCacheDir()
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, encodeURIComponent(supplierId) + '.json'), JSON.stringify(snapshot))
    } catch { /* 落盘失败不影响主流程 */ }
  }
  /** 失效某供应商的模型缓存（增删改模型后调用）。 */
  invalidateModels(supplierId: string): void {`,
  },
  {
    mark: MARK2,
    // 补两个 import：readdirSync + homedir
    old: `import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'\nimport { dirname, join } from 'node:path'`,
    neo: `import { mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs'\nimport { dirname, join } from 'node:path'\nimport { homedir } from 'node:os'`,
  },
];

const entrySrcPairs = [
  {
    mark: '本地补丁·预热日志',
    old: `      void (async () => {\n        for (const c of await router.combos()) {\n          for (const ref of c.models) {\n            const at = ref.indexOf(',')\n            if (at < 0) continue\n            try { await router.modelsOf(ref.slice(0, at)) } catch { /* 单家失败不连坐 */ }\n          }\n        }\n      })().catch(() => {})`,
    neo: `      // 本地补丁·预热日志（2026-11-19）：ctx.logger 在本机不落盘，预热成败只能看 ~/.dsh/logs/router-warmup.log\n      const warmLog = (msg: string): void => { try { const f = join(homedir(), '.dsh', 'logs', 'router-warmup.log'); let prev = ''; try { prev = readFileSync(f, 'utf8') } catch { /* 首次 */ } writeFileSync(f, (prev.length > 20000 ? prev.slice(-20000) : prev) + new Date().toISOString() + ' ' + msg + '\\n') } catch { /* 日志失败不影响主流程 */ } }\n      void (async () => {\n        // ${MARK}（2026-11-19）：按供应商去重 + 失败重试 3 次（5s/10s 退避）+ 结果落日志。\n        // 原先失败被空 catch 吞掉，日志里查不到是哪家没拉到模型表。\n        const supplierIds: string[] = []\n        for (const c of await router.combos()) {\n          for (const ref of c.models) {\n            const at = ref.indexOf(',')\n            if (at < 0) continue\n            const supplierId = ref.slice(0, at)\n            if (!supplierIds.includes(supplierId)) supplierIds.push(supplierId)\n          }\n        }\n        warmLog(\`start suppliers=[\${supplierIds.join(',')}]\`)\n        // 供应商由另一个 async 任务加载（loadSuppliers），先等 active 就绪，否则 modelsOf 找不到人直接回 []。\n        for (let wait = 0; wait < 15 && ((router as any).active?.length ?? 0) === 0; wait++) await new Promise((r) => setTimeout(r, 1e3))\n        for (const supplierId of supplierIds) {\n          let lastErr: unknown\n          for (let attempt = 1; attempt <= 3; attempt++) {\n            try {\n              const got = await router.modelsOf(supplierId)\n              if (!Array.isArray(got) || got.length === 0) throw new Error('该供应商未注册或模型表为空')\n              try { const hit = (router as any).modelsCache?.get(supplierId); if (hit !== undefined) (router as any).persistModels(supplierId, hit) } catch { /* 落盘失败不影响预热 */ }\n              lastErr = undefined\n              break\n            } catch (err) {\n              lastErr = err\n              if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 5000))\n            }\n          }\n          if (lastErr !== undefined) {\n            ctx.logger.warn(\`[dsh-router] 预热模型表失败 supplier=\${supplierId}（已重试 3 次）: \${(lastErr as Error)?.message ?? lastErr}；该家窗口暂不可知，comboContextWindow 会跳过它\`)\n            warmLog(\`fail supplier=\${supplierId}: \${(lastErr as Error)?.message ?? lastErr}\`)\n          } else {\n            log(\`预热模型表 ok supplier=\${supplierId}\`)\n            warmLog(\`ok supplier=\${supplierId}\`)\n          }\n        }\n      })().catch((err) => {\n        ctx.logger.warn(\`[dsh-router] 预热任务异常: \${(err as Error)?.message ?? err}\`)\n        warmLog(\`task error: \${(err as Error)?.message ?? err}\`)\n      })`,
  },
  {
    mark: `import { readFileSync, writeFileSync } from 'node:fs'`,
    old: `import { join } from 'node:path'`,
    neo: `import { readFileSync, writeFileSync } from 'node:fs'\nimport { homedir } from 'node:os'\nimport { join } from 'node:path'`,
  },
];

/** 从补丁后的 lib 里抽出 comboContextWindow 方法体，真跑三种场景（自验证）。 */
function verifyLib() {
  const src = fs.readFileSync(LIB, 'utf8');
  const m = src.match(/comboContextWindow\(combo\) \{\n([\s\S]*?)\n\t\}/);
  if (!m) throw new Error('自验证失败：抽不出 comboContextWindow 方法体');
  const fn = new Function('combo', m[1]); // 方法体只用到 this.modelsCache，可直接绑 this 调用

  const cache = new Map([['a', { models: [{ id: 'a-1', context_length: 128 }, { id: 'a-2', context_length: 1000 }] }]]);
  const call = (combo, modelsCache) => fn.call({ modelsCache }, combo);

  const known = call({ models: ['a,a-1', 'a,a-2'] }, cache);
  if (known !== 128000) throw new Error(`自验证失败：已知两家应取最小 128000，实际 ${known}`);

  const partial = call({ models: ['a,a-1', 'b,b-1'] }, cache);
  if (partial !== 128000) throw new Error(`自验证失败：未知供应商应被跳过（期望 128000），实际 ${partial}`);

  const none = call({ models: ['b,b-1'] }, cache);
  if (none !== undefined) throw new Error(`自验证失败：全部未知应返回 undefined，实际 ${none}`);

  console.log('自验证通过：已知取最小 / 未知跳过 / 全未知仍为 undefined');
}

/** 持久化自验证：抽出 load/persist 方法体，真落盘再真读回。 */
function verifyPersist() {
  const src = fs.readFileSync(LIB, 'utf8');
  const pick = (name) => {
    const m = src.match(new RegExp(`${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n\\t\\}`));
    if (!m) throw new Error(`自验证失败：抽不出 ${name} 方法体`);
    // 方法体里引用的 node 模块函数在模块作用域，new Function 拿不到，显式当参数传进去。
    // supplierId/snapshot 是方法形参，同样要显式声明。
    return new Function('mkdirSync', 'readFileSync', 'readdirSync', 'writeFileSync', 'join', 'encodeURIComponent', 'decodeURIComponent', 'supplierId', 'snapshot', m[1]);
  };
  const bind = (fn, self, ...extra) => fn.bind(self, fs.mkdirSync, fs.readFileSync, fs.readdirSync, fs.writeFileSync, path.join, encodeURIComponent, decodeURIComponent, ...extra);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'router-cache-'));
  const self = {
    modelsCache: new Map(),
    modelsCacheDir: () => tmp,
  };
  const persist = pick('persistModels');
  const load = pick('loadPersistedModels');

  const snapshot = { models: [{ id: 'glm', name: 'GLM', context_length: 1049, enabled: true }], fetchedAt: Date.now() };
  bind(persist, self)('loomy', snapshot);
  self.modelsCache.clear();
  bind(load, self)();
  const back = self.modelsCache.get('loomy');
  if (!back || back.models?.[0]?.context_length !== 1049 || back.models?.[0]?.enabled !== true) {
    throw new Error(`自验证失败：落盘/回填不一致：${JSON.stringify(back)}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('自验证通过：模型表落盘后能原样回填（含 enabled，面板不受影响）');
}

if (!fs.existsSync(LIB)) {
  console.error(`未装 dsh-router-core（${LIB} 不存在），跳过`);
  process.exit(0);
}
console.log(`lib/index.js: ${patchFile(LIB, libPairs)}`);
console.log(`src/router/index.ts: ${patchFile(SRC_ROUTER, routerSrcPairs, { optional: true })}`);
console.log(`src/index.ts: ${patchFile(SRC_ENTRY, entrySrcPairs, { optional: true })}`);
verifyLib();
verifyPersist();
console.log('生效方式：重启 DSH（dsh-guard 保持运行，勿杀）');

