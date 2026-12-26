// 整函数搬出：withSlangContext（25 行，原 src/bridge.js L6225~L6249）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createWithSlangContext(deps) {
  const buildSlangContext = deps.buildSlangContext;
  const log = deps.log;
  const scopeCfg = deps.scopeCfg;
  const cfg = deps.cfg;
  const slangEntries = deps.slangEntries;

  function withSlangContext(promptText, key) {
    const now = new Date();
    // 2026-11-01（缓存 P1）：时间行原来精确到秒（toLocaleString），每轮都变。
    // 它位于每轮 prompt 的开头，虽然按「新消息追加」的投递方式不至于作废历史前缀，
    // 但精确到秒没有任何决策价值（模型不需要知道现在几点几秒），只让每轮 prompt
    // 首行无意义地不同。降到「日期 + 时段」：同一小时内完全一致，消除噪声；
    // 模型对「早上/深夜/下午」的语感判断不受影响。
    const hour = now.getHours();
    const slot = hour < 5 ? '凌晨' : hour < 9 ? '清早' : hour < 12 ? '上午' : hour < 14 ? '中午' : hour < 18 ? '下午' : hour < 23 ? '晚上' : '深夜';
    const timeLine = `【当前时间】${now.toLocaleDateString('zh-CN')}（周${'日一二三四五六'[now.getDay()]}）${slot} ${String(hour).padStart(2, '0')} 点前后（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`;
    const parts = [timeLine];
    // 黑话表是**群聊产物**（从群聊记录里学来的词），私聊里没有这套语境。
    // 私聊默认不注入（scope.slang: false），群聊照旧。
    if (cfg.slang?.enabled !== false && scopeCfg(key).on('slang', true)) {
      const injectMax = scopeCfg(key).num('slangInjectMax', cfg.slang?.injectMax ?? 8, 0, 30);
      const block = injectMax > 0 ? buildSlangContext(slangEntries, injectMax) : '';
      if (block) parts.push(block);
      // 分档是可观测的：私聊不注入时也要看得见「这一轮省了多少」，
      // 否则调 scope 参数只能靠猜（黑话表本身不打日志）。
      if (key) log(`[分档] ${key} 黑话表：${block ? `注入 ${block.length} 字` : '未注入'}（scope.slang=${scopeCfg(key).on('slang', true)}）`);
    } else if (key) {
      log(`[分档] ${key} 黑话表：未注入（scope.slang=false，群聊产物不用于私聊）`);
    }
    return parts.join('\n\n') + '\n\n' + promptText;
  }

  return withSlangContext;
}
