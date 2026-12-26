// 带副作用的「社交动作」二级派发：拍一拍 / 撤回自己刚发的 / 给别人的消息点表情。
// 2026-12-24：主路由表（console-route-table.js）已经贴住 800 行硬上限，
// 每加一个动作只塞得下一行；而这三个动作的守卫顺序完全同构（模式 → token → 会话白名单 →
// 工具开关 → 暂停 → key 格式 → 进群白名单 → 静默 → 频率 → 真正动作），
// 放在一处才好一眼比对顺序有没有被改乱。表里只留一次派发调用。
//
// ⚠️ 调用方必须**每笔请求**新建一次，不许缓存这个 dispatcher：readBody / sendJson 是
// 那一笔 req/res 的闭包，缓存下来就等于把第一笔的 readBody（那个 req 早已结束 → 后来的请求
// 等 30 秒「请求体读取超时」才 reject）和 sendJson（那个 res 早已关闭 → 回包没人收）发给后面每一笔。
// 2026-12-24 线上「撤回/表情卡 20 秒不回包」就是这么来的：路由表原来写成 socialActionDispatch ??= …，
// 改成每次新建即通。
import { createRecallReactRoutes } from './console-routes-social-recall-react.js';

export function createSocialActionDispatcher(scope, { readBody, sendJson }) {
  const poke = scope.createSendPokeRoute({
    readBody, sendJson, currentMode: scope.currentMode, tokenCanSendTo: scope.tokenCanSendTo, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
    paused: () => scope.socialV2.paused, modeAllowed: scope.modeAllowed, cfg: scope.cfg, shouldBlockSilentReply: scope.shouldBlockSilentReply, assertGroupMember: scope.assertGroupMember,
    getSocialV2State: scope.getSocialV2State, captureSendGuard: scope.captureSendGuard, bot: scope.bot, resolveGroupMemberName: scope.resolveGroupMemberName, isOwnPrivateKey: scope.isOwnPrivateKey,
    saveSocialV2State: scope.saveSocialV2State, log: scope.log, appendActivity: scope.appendActivity,
  });
  const recallReact = createRecallReactRoutes({
    readBody, sendJson, currentMode: scope.currentMode, tokenCanSendTo: scope.tokenCanSendTo, v2SessionAllowed: scope.v2SessionAllowed,
    v2ToolEnabled: scope.v2ToolEnabled, paused: () => scope.socialV2.paused, modeAllowed: scope.modeAllowed, cfg: scope.cfg,
    shouldBlockSilentReply: scope.shouldBlockSilentReply, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State,
    captureSendGuard: scope.captureSendGuard, bot: scope.bot, log: scope.log, appendActivity: scope.appendActivity,
    onebotHttpAction: scope.onebotHttpAction,
  });
  const routes = { 'POST /api/socialV2/send-poke': (...args) => poke(...args), ...recallReact };
  return async ({ req, url }) => {
    const hit = routes[`${req.method} ${url.pathname}`];
    if (!hit) return false;
    await hit({ req, url });
    return true;
  };
}
