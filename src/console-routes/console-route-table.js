// 路由派发链入口。2026-12-27 起，原 785 行的 handleConsoleRouteChainInner 正按语义段
// 逐步搬到 console-route-dispatch-*.js（每段一个 async function，命中 return true / 未命中 return false）。
// 协议不变：scope = 外层闭包活视图，ctx = 每请求闭包。
import { withRouteTiming } from './route-timing.js';
import { staticDispatchers } from './console-route-dispatch-static.js';
import { adminDispatchers } from './console-route-dispatch-admin.js';
import { socialDispatchers } from './console-route-dispatch-social.js';
import { tailDispatchers } from './console-route-dispatch-tail.js';

export const handleConsoleRouteChain = (scope, ctx) => withRouteTiming(scope, ctx, () => handleConsoleRouteChainInner(scope, ctx));

async function handleConsoleRouteChainInner(scope, ctx) {
  // 已搬出：守卫、静态页与 hall 资源段
  for (const dispatch of staticDispatchers) {
    if (await dispatch(scope, ctx)) return true;
  }
  // 已搬出：trae / 账号 / 管家 / 控制台管理 / 俚语 / 会话与白名单段
  for (const dispatch of adminDispatchers) {
    if (await dispatch(scope, ctx)) return true;
  }
  // 已搬出：桥接配置与测试发送 / 社交收发 / 媒体 / 贴纸 / 等待与诊断段
  for (const dispatch of socialDispatchers) {
    if (await dispatch(scope, ctx)) return true;
  }
  // 已搬出：自身账本 / 学习 / 生命自主 / 记忆 / 授权与收尾段
  for (const dispatch of tailDispatchers) {
    if (await dispatch(scope, ctx)) return true;
  }
  return false;
}
