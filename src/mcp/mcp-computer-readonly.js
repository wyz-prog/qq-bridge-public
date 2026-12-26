#!/usr/bin/env node
// mcp-computer-readonly.js — 只读版「看屏幕」（2026-11-02）＋ 键鼠受控五件（2026-11-18 老大拍板加回）
//
// 由来：原来挂的是 computer-use-mcp，它只有一个 computer 工具，但 action 里含
// 左/右/中键点击、拖拽、打字、按键、滚轮——等于把整个桌面交出去，且没有任何护栏。
// 实测它一次也没被调用过（她跑在后台服务里，没有前台上下文，prompt 也没教她何时用）。
//
// 老大 2026-11-02 的决定：「B 就按你说的先只开那俩功能」——截图 + 读窗口。
// 所以本文件不包装原包，而是从零实现**纯只读**三个工具，物理上不含键鼠能力：
//   · screenshot      全屏（含多显示器）截图，返回 PNG
//   · list_windows    当前有可见标题的窗口（标题 + 进程名 + PID）
//   · get_cursor      光标坐标（纯读）
//
// 安全边界（2026-11-18 更新）：键鼠能力已按老大指示加回（11-02 移除、11-18 恢复，带四道护栏）。
// 护栏：武装开关（删 state/computer-control-enabled 即失能）+ 审计日志 + reason 必填 + 越界拒绝 + 200ms 限速。扩展仍需用户确认。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

// 2026-12-20 修：本文件在 src/mcp/ 子目录，ROOT 须上跳两级到仓库根（原先单跳落到 src/，state/ 拼成 src/state 不存在）。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOT_DIR = path.join(ROOT, 'state', 'screenshots');
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

fs.mkdirSync(SHOT_DIR, { recursive: true });

function runPs(script, timeoutMs = 20000) {
  // 中文窗口标题必须走 UTF-8：Windows PowerShell 5.1 往管道写时默认用控制台代码页（936/GBK），
  // Node 侧按 utf8 解码就成了「����ǰʱ��」。先把三个编码口都钉死再执行正文。
  const prelude = [
    '$ProgressPreference = "SilentlyContinue"',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
  ].join('; ');
  return new Promise((resolve, reject) => {
    execFile(
      PS,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `${prelude}; ${script}`],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr || error.message).trim().slice(0, 400)));
        else resolve(String(stdout || '').trim());
      },
    );
  });
}

const server = new McpServer({ name: 'computer-readonly', version: '1.1.0' });

server.tool(
  'screenshot',
  '看一眼当前屏幕（只读，不能点击或打字）。返回整块虚拟桌面（含多显示器）的 PNG。',
  {
    maxWidth: z.number().int().min(320).max(3840).optional().describe('缩放宽度上限，默认 1600，越小越省 token'),
  },
  async ({ maxWidth }) => {
    const width = maxWidth ?? 1600;
    const out = path.join(SHOT_DIR, `shot-${Date.now()}.png`);
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$v = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $v.Width, $v.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($v.Left, $v.Top, 0, 0, $bmp.Size)
$scale = [Math]::Min(1.0, ${width} / $v.Width)
if ($scale -lt 1.0) {
  $w = [int]($v.Width * $scale); $h = [int]($v.Height * $scale)
  $small = New-Object System.Drawing.Bitmap $w, $h
  $g2 = [System.Drawing.Graphics]::FromImage($small)
  $g2.InterpolationMode = 'HighQualityBicubic'
  $g2.DrawImage($bmp, 0, 0, $w, $h)
  $small.Save('${out.replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png)
  $g2.Dispose(); $small.Dispose()
} else {
  $bmp.Save('${out.replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png)
}
$g.Dispose(); $bmp.Dispose()
Write-Output "$($v.Width)x$($v.Height)"
`.trim();
    try {
      const size = await runPs(script);
      const data = fs.readFileSync(out).toString('base64');
      // 只留最近 5 张，避免长期跑把盘塞满
      const files = fs
        .readdirSync(SHOT_DIR)
        .filter((f) => f.startsWith('shot-'))
        .sort()
        .slice(0, -5);
      for (const f of files) {
        try {
          fs.unlinkSync(path.join(SHOT_DIR, f));
        } catch (error) {
          // 单张旧截图删不掉（被看图工具占用/ACL）不该挡住这次截图，留痕即可。
          console.error(`[computer-readonly] 清理旧截图失败 ${f}:`, error?.message ?? error);
        }
      }
      return {
        content: [
          { type: 'text', text: `屏幕尺寸 ${size}（缩放后宽 ${width}）` },
          { type: 'image', data, mimeType: 'image/png' },
        ],
      };
    } catch (error) {
      return { content: [{ type: 'text', text: `截图失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'list_windows',
  '列出当前开着窗口的程序（窗口标题 + 进程名 + PID）。只读，不切换、不激活。',
  {},
  async () => {
    const script = `
$rows = Get-Process | Where-Object { $_.MainWindowTitle -ne '' } |
  Select-Object @{n='title';e={$_.MainWindowTitle}}, @{n='proc';e={$_.ProcessName}}, @{n='pid';e={$_.Id}} |
  Sort-Object proc
$rows | ConvertTo-Json -Compress
`.trim();
    try {
      const raw = await runPs(script);
      let list = [];
      if (raw) {
        const parsed = JSON.parse(raw);
        list = Array.isArray(parsed) ? parsed : [parsed];
      }
      if (!list.length) return { content: [{ type: 'text', text: '当前没有可见窗口。' }] };
      const text = list
        .map((w) => `· ${w.title}  [${w.proc} #${w.pid}]`)
        .join('\n');
      return {
        content: [
          { type: 'text', text: `当前可见窗口 ${list.length} 个：\n${text}` },
          { type: 'text', text: JSON.stringify(list) },
        ],
      };
    } catch (error) {
      return { content: [{ type: 'text', text: `读窗口失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'get_cursor',
  '读鼠标当前位置（纯读取，不移动鼠标）。',
  {},
  async () => {
    const script = `
Add-Type -AssemblyName System.Windows.Forms
$p = [System.Windows.Forms.Cursor]::Position
Write-Output "$($p.X),$($p.Y)"
`.trim();
    try {
      const out = await runPs(script, 10000);
      const [x, y] = out.split(',');
      return { content: [{ type: 'text', text: `鼠标在 (${x}, ${y})` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读坐标失败：${error.message}` }], isError: true };
    }
  },
);

// ————— 键鼠受控五件（2026-11-18 加回，老大拍板「加回来呗，我信你」）—————
// 11-02 拆掉是因为原版无护栏、零调用。这次加回带四道护栏：
//   ① 武装开关：state/computer-control-enabled 存在才放行；删掉即物理失能，无需重启
//   ② 审计：每个动作必须带 reason，落 state/computer-control-audit.jsonl（append-only）
//   ③ 坐标越界（虚拟屏幕之外）直接拒绝；type_text 上限 2000 字
//   ④ 限速：两次动作至少隔 200ms，防失控循环
// 原则：点击/打字/按键都落在「当前聚焦窗口」，调用前先 screenshot 确认焦点在哪。
const CONTROL_FLAG = path.join(ROOT, 'state', 'computer-control-enabled');
const CONTROL_AUDIT = path.join(ROOT, 'state', 'computer-control-audit.jsonl');
let lastControlAt = 0;

const KEY_MAP = {
  enter: '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}', backspace: '{BACKSPACE}',
  delete: '{DELETE}', home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
  up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}', space: ' ',
};
for (let i = 1; i <= 12; i++) KEY_MAP['f' + i] = '{F' + i + '}';

async function guardControl(tool, params) {
  if (!fs.existsSync(CONTROL_FLAG)) {
    throw new Error('键鼠能力未武装：缺少 state/computer-control-enabled 开关文件（创建=启用，删除=失能）');
  }
  const gap = Date.now() - lastControlAt;
  if (gap < 200) await new Promise((r) => setTimeout(r, 200 - gap));
  lastControlAt = Date.now();
  try {
    fs.appendFileSync(CONTROL_AUDIT, JSON.stringify({ ts: new Date().toISOString(), tool, ...params }) + '\n');
  } catch (error) {
    // 审计写不进去不能让这次键鼠操作变成「无痕执行」，但也不该拦住用户的操作：
    // 打到 stderr，桥日志里能捞到。
    console.error('[computer-readonly] 写键鼠审计失败:', error?.message ?? error);
  }
}

async function getVirtualScreen() {
  const out = await runPs(
    'Add-Type -AssemblyName System.Windows.Forms; $v = [System.Windows.Forms.SystemInformation]::VirtualScreen; Write-Output "$($v.Left),$($v.Top),$($v.Width),$($v.Height)"',
    10000,
  );
  const [l, t, w, h] = out.split(',').map((n) => parseInt(n, 10));
  return { left: l, top: t, width: w, height: h };
}

function assertInBounds(x, y, vs) {
  if (x < vs.left || x >= vs.left + vs.width || y < vs.top || y >= vs.top + vs.height) {
    throw new Error(`坐标 (${x}, ${y}) 超出虚拟屏幕 ${vs.width}x${vs.height}（左上 ${vs.left},${vs.top}），拒绝执行`);
  }
}

const MOUSE_PS_HELPERS = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MouseBridge {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int cButtons, UIntPtr dwExtraInfo);
  public const uint LEFTDOWN = 0x0002; public const uint LEFTUP = 0x0004;
  public const uint RIGHTDOWN = 0x0008; public const uint RIGHTUP = 0x0010;
  public const uint MIDDLEDOWN = 0x0020; public const uint MIDDLEUP = 0x0040;
  public const uint WHEEL = 0x0800;
}
"@
`.trim();

server.tool(
  'move_mouse',
  '把鼠标移动到指定坐标（不点击）。坐标基于整块虚拟屏幕。动作记入审计日志。',
  {
    x: z.number().int().describe('目标 X 坐标'),
    y: z.number().int().describe('目标 Y 坐标'),
    reason: z.string().min(1).max(200).describe('为什么动这一下（写进审计日志）'),
  },
  async ({ x, y, reason }) => {
    try {
      await guardControl('move_mouse', { x, y, reason });
      const vs = await getVirtualScreen();
      assertInBounds(x, y, vs);
      await runPs(MOUSE_PS_HELPERS + `\n[MouseBridge]::SetCursorPos(${x}, ${y}) | Out-Null\nWrite-Output "ok"`, 10000);
      return { content: [{ type: 'text', text: `鼠标已移到 (${x}, ${y})` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `移动失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'click',
  '在指定坐标点击（先把光标移过去再点）。左/右/中键可选，可双击。点击落在该坐标下方的窗口上——点之前先用 screenshot 确认那里是什么。',
  {
    x: z.number().int(),
    y: z.number().int(),
    button: z.enum(['left', 'right', 'middle']).optional().describe('默认 left'),
    double: z.boolean().optional().describe('双击，默认 false'),
    reason: z.string().min(1).max(200),
  },
  async ({ x, y, button = 'left', double = false, reason }) => {
    try {
      await guardControl('click', { x, y, button, double, reason });
      const vs = await getVirtualScreen();
      assertInBounds(x, y, vs);
      const downFlag = { left: 'LEFTDOWN', right: 'RIGHTDOWN', middle: 'MIDDLEDOWN' }[button];
      const upFlag = { left: 'LEFTUP', right: 'RIGHTUP', middle: 'MIDDLEUP' }[button];
      const oneClick = `
[MouseBridge]::SetCursorPos(${x}, ${y}) | Out-Null
Start-Sleep -Milliseconds 60
[MouseBridge]::mouse_event([MouseBridge]::${downFlag}, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 40
[MouseBridge]::mouse_event([MouseBridge]::${upFlag}, 0, 0, 0, [UIntPtr]::Zero)`;
      const times = double ? 2 : 1;
      const seq = Array.from({ length: times }, () => oneClick).join('\nStart-Sleep -Milliseconds 90\n');
      await runPs(MOUSE_PS_HELPERS + '\n' + seq + '\nWrite-Output "ok"', 15000);
      return { content: [{ type: 'text', text: `${double ? '双击' : '单击'}（${button}）已在 (${x}, ${y}) 执行` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `点击失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'type_text',
  '向当前聚焦的窗口打字。实现：文字写进剪贴板 → 发 Ctrl+V → 恢复原剪贴板。支持中文。打之前务必确认焦点在目标输入框。',
  {
    text: z.string().min(1).max(2000).describe('要打的文字（含中文），上限 2000 字'),
    reason: z.string().min(1).max(200),
  },
  async ({ text, reason }) => {
    try {
      if (text.length > 2000) throw new Error('文字超过 2000 字，请分几次打');
      await guardControl('type_text', { chars: text.length, reason });
      const psText = text.replace(/'/g, "''");
      const script = `
Add-Type -AssemblyName System.Windows.Forms
$prev = $null
try { $prev = Get-Clipboard -Raw } catch {}
Set-Clipboard -Value '${psText}'
Start-Sleep -Milliseconds 120
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 400
if ($null -ne $prev) { Set-Clipboard -Value $prev } else { Set-Clipboard -Value '' }
Write-Output "typed ${text.length} chars"
`.trim();
      const out = await runPs(script, 20000);
      return { content: [{ type: 'text', text: `已向当前聚焦窗口粘贴 ${text.length} 字（原剪贴板已恢复）：${out}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `打字失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'press_key',
  '向当前聚焦的窗口发送一个按键。白名单：enter/esc/tab/backspace/delete/home/end/pageup/pagedown/上下左右/space/F1~F12。',
  {
    key: z.enum(['enter', 'esc', 'escape', 'tab', 'backspace', 'delete', 'home', 'end', 'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'space', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12']),
    reason: z.string().min(1).max(200),
  },
  async ({ key, reason }) => {
    try {
      await guardControl('press_key', { key, reason });
      const seq = KEY_MAP[key];
      const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('${seq}')
Write-Output "ok"
`.trim();
      await runPs(script, 10000);
      return { content: [{ type: 'text', text: `已发送按键 ${key}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `按键失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'scroll',
  '在当前鼠标位置滚动滚轮。delta 正数向上、负数向下，单位是格（1 格约 3 行）。',
  {
    delta: z.number().int().min(-20).max(20).describe('滚动格数，正上负下'),
    reason: z.string().min(1).max(200),
  },
  async ({ delta, reason }) => {
    try {
      await guardControl('scroll', { delta, reason });
      const script = MOUSE_PS_HELPERS + `\n[MouseBridge]::mouse_event([MouseBridge]::WHEEL, 0, 0, ${delta * 120}, [UIntPtr]::Zero)\nWrite-Output "ok"`;
      await runPs(script, 10000);
      return { content: [{ type: 'text', text: `已滚动 ${delta} 格` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `滚动失败：${error.message}` }], isError: true };
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[computer-readonly] ready (screenshot / list_windows / get_cursor / move_mouse / click / type_text / press_key / scroll)');
