// 唤醒 / 回访族探针（11 条）：block 三道、wake 默认值遮蔽、followup 六条。
// 2026-12-17 从 src/live-check.mjs 的 behaviorProbes（原 508 行单函数）按探针族搬出。
// 只挪位置不改逻辑：每条探针的 what/expect/run 原文照搬，拆完用 probe-fingerprint 逐字节比对。

export function wakeProbes(ctx) {
  const { decideWakeFn, D, t9, t2, base, plan, deadTopic } = ctx;

  return [
    {
      id: 'block-conflict',
      what: 'block：吵架那条即使骰子中了也不开口',
      expect: (r) => r.trigger === false && (r.blockedBy || []).includes('conflict'),
      run: () => decideWakeFn({ ...base, text: '你有病吧', config: { mode: 'block' }, now: t9 }),
    },
    {
      id: 'block-night',
      what: 'block：深夜即使骰子中了也不开口',
      expect: (r) => r.trigger === false && (r.blockedBy || []).includes('night'),
      run: () => decideWakeFn({ ...base, text: '明天大概几点出门啊', config: { mode: 'block' }, now: t2 }),
    },
    {
      id: 'block-flood',
      what: 'block：同人刷屏时低分不开口',
      expect: (r) => r.trigger === false && (r.blockedBy || []).includes('flood'),
      run: () => decideWakeFn({ ...base, text: '你们刚才说的那个体检报告后来咋样了', config: { mode: 'block' }, now: t9, sameSenderRecent: 3 }),
    },
    {
      id: 'wake-defaults-shadow',
      what: '评分器默认仍是 shadow（没配模式就不许自己加戏）',
      expect: (r) => r.mode === 'shadow',
      run: () => decideWakeFn({ ...base, text: '在吗', config: {}, now: t9 }),
    },
    {
      id: 'followup-default-shadow',
      what: '回访默认只记账不开口（mode=shadow）',
      expect: (r) => r === 'shadow',
      run: () => D.mode,
    },
    {
      id: 'followup-mute-expired',
      what: '静音时间已过就不算静音（{until:0} 不能永远卡死回访）',
      expect: (r) => r.viable === true,
      run: () => plan({ wakeConfig: { mode: 'diving', infinite: true }, mute: { until: 0 }, proactiveUnanswered: 0, lastProactiveAt: 0 }),
    },
    {
      id: 'followup-mute-active',
      what: '真在静音里就不回访',
      expect: (r) => r.viable === false && String(r.reason || '').includes('静音'),
      run: () => plan({ wakeConfig: { mode: 'diving', infinite: true }, mute: { until: t9 + 3600_000 }, proactiveUnanswered: 0, lastProactiveAt: 0 }),
    },
    {
      id: 'followup-sleeping',
      what: '她在睡就不回访（sleeping + sleepUntil 未到，ISO 字符串与线上同格式）',
      expect: (r) => r.viable === false && String(r.reason || '').includes('睡'),
      run: () => plan({ wakeConfig: { mode: 'sleeping', sleepUntil: new Date(t9 + 3600_000).toISOString() }, mute: { until: 0 }, proactiveUnanswered: 0, lastProactiveAt: 0 }),
    },
    {
      id: 'followup-infinite-awake',
      what: '无限潜水（diving+infinite）不算在睡',
      expect: (r) => r.viable === true,
      run: () => plan({ wakeConfig: { mode: 'diving', infinite: true, sleepUntil: t9 + 3600_000 }, mute: { until: 0 }, proactiveUnanswered: 0, lastProactiveAt: 0 }),
    },
    {
      id: 'followup-unanswered-cap',
      what: '连续 3 次没人接就停',
      expect: (r) => r.viable === false && String(r.reason || '').includes('没人接'),
      run: () => plan({ wakeConfig: { mode: 'diving', infinite: true }, mute: { until: 0 }, proactiveUnanswered: 3, lastProactiveAt: 0 }),
    },
    {
      // 这一条是给探针自己上的闸：上面几条"能开口"必须靠 70 分话题过线，
      // 不能靠"字段名写错→默认 50 分"蒙过去。否则话题再轻也会被判能回访。
      id: 'followup-topic-shape',
      what: '探针话题用真实字段（weight/createdAt）：0 分话题不许过线',
      expect: (r) => r.viable === false && String(r.reason || '').includes('够格'),
      run: () => plan({ wakeConfig: { mode: 'diving', infinite: true }, mute: { until: 0 }, proactiveUnanswered: 0, lastProactiveAt: 0 }, [deadTopic]),
    },
  ];
}
