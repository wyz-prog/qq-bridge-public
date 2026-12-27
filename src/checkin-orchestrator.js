// 精简批次 A-2（2026-12-10）：灵犀签到域编排壳外移。
// 绞杀者模式 Asset Capture——编排逻辑搬到这里，bridge.js 只留薄包装入口（调用点零改动）。
// 共享底层能力（pluginAction / readLingxiAuto / writeLingxiAuto）留在 bridge.js 并注入：
// 面板读取与手动签到（14154/14163/14186/14845/14859）也在用，不能随编排一起搬走。
// 依赖全部显式注入：dirname / readJsonSafe / log / logThrottled / pluginAction /
// readLingxiAuto / writeLingxiAuto / execFileSync。
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync as realExecFileSync } from 'node:child_process';

export function createLingxiCheckin(deps) {
  const {
    dirname, readJsonSafe, log, logThrottled,
    pluginAction, readLingxiAuto, writeLingxiAuto,
    execFileSync = realExecFileSync,
  } = deps;

  async function run(why = '定时') {
    try {
      const st = readJsonSafe('/home/user/.dsh/dsh-connect-lingxi-state.json', {}) || {};
      if (st.autoCheckin !== true) return null;
      // 2026-12-04：插件 12-01 已卸载，原 claim-pool-checkin 走 DSH 插件 API 永远无响应。
      // 优先走直接签到脚本（纯 HTTP /api/public/v1/tasks，三号各自独立 cookie+指纹，幂等），
      // 脚本成功即收工；脚本失败/不存在才回落到下方插件路径（万一哪天重装了插件）。
      try {
        const script = path.join(dirname, 'scripts', 'lingxi-checkin-direct.mjs');
        if (fs.existsSync(script)) {
          const out = execFileSync(process.execPath, [script, '--claim'], { encoding: 'utf8', timeout: 120000, env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' } });
          const lines = String(out || '').split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('state updated:'));
          const ok = lines.some((x) => /领取成功|今日已签|claimed/.test(x)) && !lines.some((x) => /失败\(/.test(x));
          if (ok && lines.length) {
            const today0 = new Date().toLocaleDateString('sv-SE');
            const rec = { date: today0, at: Date.now(), ok: true, pluginOk: false, message: lines.join('；'), why, lines: lines.map((x) => x.replace(/^\S+\s*/, '')) };
            writeLingxiAuto(rec);
            log(`[lingxi] 自动签到（${why}，直签）：${rec.message}`);
            return rec;
          }
        }
      } catch (e) { /* 直签失败 → 继续走插件路径 */ }
      const today = new Date().toLocaleDateString('sv-SE');
      const prev = readLingxiAuto();
      // 2026-11-22：多账号池下不能只凭「今天成功过一次」就收工——那一次可能只签了当前账号。
      // 要求成功记录**覆盖了池里每个勾选的号**才算完；否则继续跑池级动作，
      // 池级动作对已签的号是幂等跳过，不会有额外代价。
      const poolCount = Array.isArray(st.enabledAccounts) ? st.enabledAccounts.length : 0;
      const poolOn = st.accountPoolEnabled === true && poolCount > 1;
      const prevComplete = prev && prev.date === today && prev.ok
        && (!poolOn || (Array.isArray(prev.lines) && prev.lines.length >= poolCount));
      if (prevComplete) return prev; // 今天已全部成功，不重复打插件
      const r = await pluginAction('refresh', 8000);
      const lxs = r?.ok ? r.status : null;
      if (!lxs) {
        const rec = { date: today, at: Date.now(), ok: false, message: '灵犀插件无响应（DSH 没起或插件没装）', why };
        writeLingxiAuto(rec);
        logThrottled('lingxi-auto-noresp', 6 * 3600_000, `[lingxi] 自动签到：${rec.message}`);
        return rec;
      }
      if (lxs?.login?.state !== 'signed-in') {
        const rec = { date: today, at: Date.now(), ok: false, message: '灵犀登录态已过期，自动签到跳过（需在 DSH 面板重新登录）', why };
        writeLingxiAuto(rec);
        logThrottled('lingxi-auto-login', 6 * 3600_000, `[lingxi] 自动签到：${rec.message}`);
        return rec;
      }
      const daily = lxs?.tasks?.daily || {};
      // 2026-11-22：这里原来「当前账号已签就直接 return」，在多账号池下是个致命短路——
      // 当前号早上签过了，池里第二个号就永远轮不到。改成只在**单账号**时短路；
      // 多账号一律交给池级动作，它自己会跳过「今日已签」的号，不会重复写上游。
      const poolMode = poolOn;
      if (daily?.status === 'claimed' && !poolMode) {
        const rec = { date: today, at: Date.now(), ok: true, already: true, message: `今日已签${daily?.streak ? `（连续 ${daily.streak} 天）` : ''}`, why };
        writeLingxiAuto(rec);
        return rec;
      }
      // 2026-11-22：改用池级 claim-pool-checkin。
      // 起因：用户昨天加了第二个灵犀号、也勾进池了，但签到一直只落在「当前账号」上——
      // 单账号 claim-checkin 走的是 options.credential()，也就是 selected.json 指向的那一个，
      // 另一个号等于只被勾选、从来没被签过（控制台也只有一行）。
      // 池级动作逐账号调用 claimFor，一个失败不影响其它，并返回 details 逐行说明。
      const c = await pluginAction('claim-pool-checkin', 60000);
      const lines = Array.isArray(c?.details) ? c.details.map((x) => String(x ?? '')) : undefined;
      // 2026-11-22 二次修正：不能只看插件的 ok。
      // 插件把「当前不可领取」记成失败（它只认 message 里含「已签到」的算 already），
      // 但上游 daily_check_in 的 status 不是二值——实测第二个号返回 incomplete，
      // 既不是 claimed 也不是 claimable，claimFor 于是报「当前不可领取」。
      // 对「今天到底签没签」这个问题，incomplete / 不可领取 与「已签到」等价：
      // 再打一次也是同样的结果，不该每 30 分钟重试、更不该在控制台标红。
      const alreadyText = /已签到|不可领取|已领取|已完成/;
      const allSettledLines = Array.isArray(lines) && lines.length > 0
        && lines.every((x) => alreadyText.test(x) || /签到成功|领取成功/.test(x));
      const anyClaimed = Array.isArray(lines) && lines.some((x) => /签到成功|领取成功/.test(x));
      const rec = {
        date: today, at: Date.now(),
        ok: !!c?.ok || allSettledLines || anyClaimed,
        pluginOk: !!c?.ok,
        message: String(c?.message || c?.error || '签到失败（插件无返回）'), why,
        lines,
      };
      writeLingxiAuto(rec);
      if (rec.ok) log(`[lingxi] 自动签到（${why}）：${rec.message}${lines && lines.length > 1 ? ` ｜${lines.join('；')}` : ''}`);
      else logThrottled('lingxi-auto-fail', 3600_000, `[lingxi] 自动签到（${why}）失败：${rec.message}`);
      return rec;
    } catch (e) {
      logThrottled('lingxi-auto-err', 3600_000, `[lingxi] 自动签到异常：${e?.message ?? e}`);
      return null;
    }
  }

  let timer = null;
  function schedule() {
    if (timer) { clearInterval(timer); timer = null; }
    const boot = setTimeout(() => { void run('启动'); }, 45_000);
    boot.unref?.();
    timer = setInterval(() => { void run('定时'); }, 30 * 60_000);
    timer.unref?.();
  }

  return { run, schedule };
}
