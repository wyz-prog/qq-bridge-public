// 整函数搬出：readRaccoonCredential（19 行，原 src/bridge.js L12926~L12944）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReadRaccoonCredential(deps) {
  const path = deps.path;
  const os = deps.os;
  const fs = deps.fs;
  const yaml = deps.yaml;

  function readRaccoonCredential() {
    try {
      const dshDir = path.join(os.homedir(), '.dsh');
      const st = JSON.parse(fs.readFileSync(path.join(dshDir, 'channel-pack', 'state.json'), 'utf8'));
      const acc = (st?.accounts || []).find((a) => a && a.provider === 'raccoon' && a.enabled !== false);
      if (!acc) return null;
      const doc = yaml.load(fs.readFileSync(path.join(dshDir, '.credentials.yaml'), 'utf8')) || {};
      // 2026-12-15：真实结构是 { version, refs: { 'RACCOON_ACCOUNT_xxxx': '<json串>' }, records }。
      // 直接 doc[ref] 取不到（第一次就是这么错的，probe 报 no-credential）。兼容两种布局：
      const refs = doc && typeof doc.refs === 'object' && doc.refs ? doc.refs : doc;
      let v = refs[String(acc.credentialRef || 'RACCOON_ACCESS_TOKEN')];
      if (v === undefined) {
        const hit = Object.keys(refs || {}).find((k) => /^RACCOON_ACCOUNT_/i.test(k));
        if (hit) v = refs[hit];
      }
      if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = { access_token: v }; } }
      return v && typeof v.access_token === 'string' && v.access_token.length > 0 ? v : null;
    } catch { return null; }
  }

  return readRaccoonCredential;
}
