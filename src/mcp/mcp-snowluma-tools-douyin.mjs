// 抖音窗口只读工具（2026-12-15 从 src/mcp-snowluma-safe.js 第 402-490 行整段搬出，第三刀）。
// 为什么单独一刀：这段自带一套「子进程 + 60s 超时 + JSON 解析」，跟 QQ 工具零耦合，
// 唯一依赖是 spawn/os/path/z，搬出去主文件少 89 行，主文件只留一行 registerDouyinTools(server)。
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

// ── 抖音：读用户已经登录的浏览器窗口（只读）────────────────────────────────
//
// 为什么不扫码、不走官方 API：用户手机上/浏览器里已经登录好了，再去要一次授权是多余的。
// 为什么不用截图 + 视觉模型：本机 python 侧用 UIA 无障碍树直接读文本控件，
//   不抢焦点、不要求用户空闲、零 API 费用；只有调用方要"看画面"时才截图（shot=true）。
// 脚本与解释器路径可用环境变量覆盖，方便换机器。
const DOUYIN_PY = process.env.DOUYIN_PYTHON
  || 'D:/agent-data/.dsh/worlds/default/room/.venv/Scripts/python.exe';
const DOUYIN_SCRIPT = process.env.DOUYIN_LOOK_SCRIPT
  || 'D:/agent-data/.dsh/worlds/default/room/douyin/look.py';

function runDouyinLook({ limit, scroll, shot, shotPath }) {
  return new Promise((resolve) => {
    const args = [DOUYIN_SCRIPT, '--json', '--limit', String(limit)];
    if (scroll > 0) args.push('--scroll', String(scroll));
    if (shot && shotPath) args.push('--shot', shotPath);
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(DOUYIN_PY, args, { windowsHide: true });
    } catch (e) {
      resolve({ ok: false, error: `启动失败：${e?.message ?? e}` });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve({ ok: false, error: '超时（60 秒）' });
    }, 60000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `启动失败：${e?.message ?? e}` });
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve({ ok: false, error: (err || out || '无输出').slice(0, 400) });
      }
    });
  });
}

export function registerDouyinTools(server) {
  server.tool(
    'qq_douyin_look',
    '看用户电脑上已经登录的抖音网页（只读，不扫码）。\n'
    + '返回当前屏幕已加载的视频卡片：标题、作者、时长、点赞、发布日期。\n'
    + '什么时候用：用户说「我在刷抖音」「你猜我在看什么」「抖音上有什么好玩的」时，'
    + '直接读他现在这一屏，而不是让他复述。\n'
    + 'scroll>0 会向下翻页，代价是把抖音窗口切到前台（会打断用户手上的事），'
    + '只有用户明确要「多看几条」才用。\n'
    + 'shot=true 会存一张窗口截图并给出路径；画面内容要看懂需要视觉模型，'
    + '纯文本模型拿标题就够了。',
    {
      limit: z.number().int().min(1).max(50).optional().describe('最多几条，默认 15'),
      scroll: z.number().int().min(0).max(10).optional().describe('向下翻几页，默认 0 不翻'),
      shot: z.boolean().optional().describe('是否截图（返回本地图片路径）')
    },
    async ({ limit = 15, scroll = 0, shot = false }) => {
      const shotPath = shot
        ? path.join(os.tmpdir(), `qq-douyin-${Date.now()}.png`)
        : '';
      const r = await runDouyinLook({ limit, scroll, shot, shotPath });
      if (!r?.ok) {
        return {
          content: [{ type: 'text', text: `读抖音失败：${r?.error ?? '未知错误'}` }],
          isError: true
        };
      }
      const cards = Array.isArray(r.cards) ? r.cards : [];
      const lines = cards.map((c, i) => {
        const meta = [c.duration, c.like ? `${c.like}赞` : '', c.date].filter(Boolean).join(' · ');
        const author = c.author ? `（@${c.author}）` : '';
        return `${i + 1}. ${c.title}${author}${meta ? ` ｜ ${meta}` : ''}`;
      });
      const head = `抖音窗口：${r.window}\n读到 ${r.count} 条`
        + (r.scrolled ? `（翻页 ${r.scrolled} 次成功）` : '');
      const tail = shot && shotPath ? `\n\n截图：${shotPath}` : '';
      return {
        content: [{
          type: 'text',
          text: `${head}\n\n${lines.join('\n') || '（没有读到卡片）'}${tail}`
        }]
      };
    }
  );
}
