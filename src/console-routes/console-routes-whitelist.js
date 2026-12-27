// 白名单可视化编辑：GET /api/whitelist（读）+ POST /api/whitelist（写）。
//
// 2026-12-15 第 64 刀从 startConsoleServer 整段搬出，逻辑零改动：
// 返回 true = 已处理，false = 未命中，交给下游端点。
//
// 这一对端点是「谁能跟小吉说话」的唯一入口，所以两条约束必须原样保住：
// 1) fail-fast：配置文件损坏时直接 500，**绝不回写**。否则一次读失败就会把
//    config.json 清成只剩 allow/deny/ownerQQ，其它配置全没了。
// 2) ownerQQ 空值 = 清除管理员（fail-closed），非法值 400 拒绝写入 —— 不做「猜一个合理的」。
//
// cfg 是同一个对象引用，POST 里改 cfg.allow / cfg.deny / cfg.ownerQQ 就是为了让
// 内存配置立刻跟上，不用重启；reconcileSessionPolicies() 负责把新白名单应用到已有会话。

export function createWhitelistRoutes({
  sendJson,
  readBody,
  cfg,
  ROOT,
  path,
  readConfigObject,
  normalizeOwnerQQ,
  atomicWriteJson,
  reconcileSessionPolicies,
  log
}) {
  return function handleWhitelist({ req, url }) {
    if (url.pathname !== '/api/whitelist') return false;

    if (req.method === 'GET') {
      sendJson({
        allow: cfg.allow ?? { private: [], groups: [] },
        deny: cfg.deny ?? { private: [], groups: [] },
        ownerQQ: cfg.ownerQQ ?? null
      });
      return true;
    }

    if (req.method !== 'POST') return false;

    return (async () => {
      const body = await readBody();
      const toNum = (arr) => Array.isArray(arr)
        ? [...new Set(arr.map((x) => Number(String(x).trim())).filter((n) => Number.isFinite(n)))]
        : undefined;
      const configFile = path.join(ROOT, 'config.json');
      // fail-fast：配置文件损坏时这里会直接抛，被外层 catch 收走，绝不会走到 atomicWriteJson ——
      // 这就是「配置损坏绝不回写」的实现方式，不额外加 try（加了就是行为变更）。
      const file = readConfigObject(configFile);
      const allow = {
        private: toNum(body.allow?.private) ?? (file.allow?.private ?? []),
        groups: toNum(body.allow?.groups) ?? (file.allow?.groups ?? [])
      };
      const deny = {
        private: toNum(body.deny?.private) ?? (file.deny?.private ?? []),
        groups: toNum(body.deny?.groups) ?? (file.deny?.groups ?? [])
      };
      // 管理员 QQ 可在控制台输入；空值=清除管理员（fail-closed），非法值拒绝写入。
      let ownerQQ = cfg.ownerQQ ?? null;
      if (body.ownerQQ !== undefined) {
        try {
          ownerQQ = normalizeOwnerQQ(body.ownerQQ);
        } catch (error) {
          sendJson({ ok: false, error: error?.message ?? 'ownerQQ 无效' }, 400);
          return true;
        }
      }
      file.allow = allow;
      file.deny = deny;
      file.ownerQQ = ownerQQ;
      atomicWriteJson(configFile, file);
      cfg.allow = { private: allow.private, groups: allow.groups };
      cfg.deny = { private: deny.private, groups: deny.groups };
      cfg.ownerQQ = ownerQQ;
      reconcileSessionPolicies();
      log(`控制台：白名单已更新（群: ${allow.groups.join(',') || '无'}，私聊: ${allow.private.join(',') || '无'}，管理员: ${ownerQQ ?? '未设置'}）`);
      sendJson({ ok: true, allow, deny, ownerQQ });
      return true;
    })();
  };
}