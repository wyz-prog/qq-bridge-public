// 桥接自身配置端点：重载配置 / DSH 模型与思考强度 / 安全拦截通知。
// 从 bridge.js startConsoleServer 的内联 if 链整段搬出（2026-12-15 第十刀）。行为逐字保持。
//
// 这五段原本是连续的（config/reload、dsh/model、dsh/effort、security GET、security POST），
// 语义上也确实是一族：都在改「桥接自己怎么跑」，跟 QQ 会话数据无关。
//
// 三个 let 写点，全部走回调（同第七、八刀的解法）：
//   modelCatalogInFlight  —— 模型目录请求去重用的在飞 Promise，读写都要
//   modelSelectionEpoch   —— 递增代号，已在跑的会话在下一条消息重新 selectModel
//   stateDirHardened      —— state/ ACL 收紧结果，null 表示还没试过
//
// 两条不能动的语义：
// 1) dsh/model 里「同一条失败原因只记一次」（modelCatalogErrorLogged）—— 控制台每次刷新
//    都会打这条接口，不记重日志会被刷爆。
// 2) security 的 manualCommand 必须取 state-acl 的**安全**版本：把 (OI)(CI) 授权和 /T
//    混在一句里会把子文件 DACL 清空，用户照抄就会把自己的 state/ 弄坏。
import path from 'node:path';

export const REQUIRED_DEPS = [
  "reloadConfigIntoMemory",
  "sendJson",
  "readBody",
  "withTimeout",
  "log",
  "normalizeReasoningEffort",
  "readConfigObject",
  "atomicWriteJson",
  "hardenStateDirAcl",
  "unwrap",
  "manualDirCommand",
  "cfg",
  "modelCatalogErrorLogged",
  "REASONING_EFFORT_OPTIONS",
  "REASONING_EFFORT_DEFAULT",
  "ROOT",
  "STATE_DIR",
  "fetchModelCatalog",
  "getModelCatalogInFlight",
  "setModelCatalogInFlight",
  "bumpModelSelectionEpoch",
  "getStateDirHardened",
  "setStateDirHardened"
];

/**
 * @param {object} deps 见 REQUIRED_DEPS
 * @returns {(ctx: {req: import('node:http').IncomingMessage, url: URL}) => Promise<boolean>} 命中返回 true
 */
export function createBridgeConfigRoutes(deps) {
  const { reloadConfigIntoMemory, sendJson, readBody, withTimeout, log, normalizeReasoningEffort, readConfigObject, atomicWriteJson, hardenStateDirAcl, unwrap, manualDirCommand, cfg, modelCatalogErrorLogged, REASONING_EFFORT_OPTIONS, REASONING_EFFORT_DEFAULT, ROOT, STATE_DIR, fetchModelCatalog, getModelCatalogInFlight, setModelCatalogInFlight, bumpModelSelectionEpoch, getStateDirHardened, setStateDirHardened } = deps;
  return async function handleBridgeConfig({ req, url }) {
    if (req.method === 'POST' && url.pathname === '/api/config/reload') {
      try {
        reloadConfigIntoMemory();
        sendJson({
          ok: true,
          allow: cfg.allow ?? { private: [], groups: [] },
          deny: cfg.deny ?? { private: [], groups: [] },
          ownerQQ: cfg.ownerQQ ?? null,
        });
      } catch (e) {
        sendJson({ ok: false, error: e?.message ?? String(e) }, 500);
      }
      return true;
    }

    // ── DSH 模型与思考强度 ───────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/dsh/model') {
      const provider = String(cfg.dsh?.provider || 'deepseek-account');
      const model = String(cfg.dsh?.model || 'deepseek-flash');
      // 档位优先取 DSH 实际公布的能力（DSH 换档位词汇或换 provider 时自动跟随），失败退回内置白名单。
      let options = REASONING_EFFORT_OPTIONS.slice();
      let labels = {};
      let providerDefault = null;
      let catalogSource = 'fallback';
      try {
        if (!getModelCatalogInFlight()) {
          setModelCatalogInFlight(withTimeout(fetchModelCatalog(), 3000, 'session/modelCatalog')
            .finally(() => { setModelCatalogInFlight(null); }));
        }
        const catalog = unwrap(await getModelCatalogInFlight(), 'session.modelCatalog');
        const group = (catalog?.groups ?? []).find((g) => g?.id === provider);
        const entry = (group?.models ?? []).find((m) => m?.id === model);
        const efforts = entry?.reasoning?.efforts ?? [];
        const advertised = efforts.map((e) => String(e?.id ?? '')).filter((id) => REASONING_EFFORT_OPTIONS.includes(id));
        if (advertised.length) {
          options = advertised;
          labels = Object.fromEntries(efforts.map((e) => [String(e.id), { name: e.name ?? '', description: e.description ?? '' }]));
          providerDefault = entry.reasoning.defaultEffort ?? null;
          catalogSource = 'dsh';
        }
      } catch (error) {
        // 同一条失败原因只记一次：控制台每次刷新都会打这条接口，否则日志会被刷爆。
        const reason = String(error?.message ?? error);
        if (!modelCatalogErrorLogged.has(reason)) {
          modelCatalogErrorLogged.add(reason);
          log(`读取 DSH 模型能力失败，思考强度暂用内置清单：${reason}`);
        }
      }
      sendJson({
        provider,
        model,
        reasoningEffort: String(cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT),
        options,
        labels,
        default: REASONING_EFFORT_DEFAULT,
        providerDefault,
        catalogSource,
        // selectModel 会同时写会话级与 DSH 全局默认（~/.dsh/settings.yaml 的 agent-default-model），
        // 控制台要把这点明确告诉管理员，避免「只想调 QQ 助手却改了 Web GUI 新会话默认」的意外。
        globalSideEffect: true,
      });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/dsh/effort') {
      const body = await readBody();
      let effort;
      try { effort = normalizeReasoningEffort(body.reasoningEffort); }
      catch (error) { sendJson({ ok: false, error: error?.message ?? '思考强度无效' }, 400); return true; }
      const configFile = path.join(ROOT, 'config.json');
      // fail-fast：配置损坏时直接 500，绝不回写（与白名单接口同语义）
      const file = readConfigObject(configFile);
      file.dsh = { ...(file.dsh ?? {}), reasoningEffort: effort };
      atomicWriteJson(configFile, file);
      cfg.dsh = { ...(cfg.dsh ?? {}), reasoningEffort: effort };
      // 递增代号：已在运行的会话在下一条消息会重新 selectModel（无需重启桥接或 DSH）
      bumpModelSelectionEpoch();
      log(`控制台：DSH 思考强度已设为 ${effort}（对已有会话于下一条消息生效）`);
      sendJson({ ok: true, reasoningEffort: effort });
      return true;
    }

    // ── 安全拦截通知设置 ─────────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/security') {
      sendJson({
        security: cfg.security ?? { interceptNotify: true },
        // state/ 的 ACL 收紧结果：Windows 上改 ACL 需要管理员权限，未提权时会失败。
        // 控制台据此显示警告与可复制的命令（而不是让用户以为已经安全）。
        // 命令必须取自 state-acl 的**安全**版本：把 (OI)(CI) 授权和 /T 混在一句里
        // 会把子文件 DACL 清空，用户照抄就会把自己的 state/ 弄坏。
        stateDir: {
          hardened: getStateDirHardened(),
          path: STATE_DIR,
          manualCommand: process.platform === 'win32'
            ? manualDirCommand(STATE_DIR)
            : `chmod 700 "${STATE_DIR}"`
        }
      });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/security') {
      const body = await readBody();
      // 支持从控制台**重试**收紧 state/ 权限（用户在管理员终端里配好了权限/换了启动方式后）。
      if (body.rehardenStateDir === true) {
        setStateDirHardened(null);
        hardenStateDirAcl();
        sendJson({ ok: getStateDirHardened() === true, hardened: getStateDirHardened(), path: STATE_DIR });
        return true;
      }
      const configFile = path.join(ROOT, 'config.json');
      const file = readConfigObject(configFile);
      const next = { ...(file.security ?? {}), ...body };
      if (typeof next.interceptNotify === 'boolean') next.interceptNotify = next.interceptNotify;
      else if (next.interceptNotify !== undefined) next.interceptNotify = Boolean(next.interceptNotify);
      file.security = next;
      atomicWriteJson(configFile, file);
      cfg.security = { ...(cfg.security ?? {}), ...next };
      log(`控制台：安全拦截通知已更新（interceptNotify=${cfg.security.interceptNotify}）`);
      sendJson({ ok: true, security: cfg.security });
      return true;
    }
    return false;
  };
}
