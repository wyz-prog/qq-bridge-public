// 前台桌面采集与分类（2026-12-14「不添堵」口径）。
// 他在用电脑时也允许她做事：重动作只排队不停工，轻动作永远照跑。
// 本模块只采集 + 纯函数分类，不写审计、不触发动作、不截图。
// 失败一律 fail-soft 返回 {ok:false, reason}，绝不抛错（采集器卡住不能拖死心跳）。
import { execFileSync } from 'node:child_process';

export const FOREGROUND_DEFAULTS = Object.freeze({
  pythonTimeoutMs: 4000,      // ctypes 采集超时（与 presence-input 对齐，卡住就降级）
  idleAwayMs: 15 * 60 * 1000, // 空闲 >15 分 → away
  idleLightMs: 5 * 60 * 1000  // 空闲 5~15 分 → idle
});

// 解释器候选：python3 常被 Windows 商店存根占位（9009 失败），真能跑 ctypes 的是 python / py -3。
// 与 autonomous-presence-input-lib.js 保持同一套候选。
export const PY_CANDIDATES = Object.freeze([
  { cmd: 'python3', args: [] },
  { cmd: 'python', args: [] },
  { cmd: 'py', args: ['-3'] }
]);

// ── 进程名 → 分类表（键统一小写、去 .exe、去路径；未命中归 active-light）──
// 每类为什么算重，注释写在旁边，后来人改表时不要只看名字猜。

// active-heavy：他在跑吃满 CPU/GPU 的东西。她的重动作（生图/渲染/联网/起应用）
// 这时凑上去会抢帧、抢编译时间，排队到空档再做；轻动作（写便签/翻纸条）不受影响。
// - 游戏客户端：单核/多核吃满 GPU 与 CPU，切出去会掉帧/掉线
// - 渲染器：Blender/Maya 出图吃满 GPU，中途插入会拖长渲染
// - 编译链：msbuild/devenv/cl/clang/gcc/rustc 长任务，并发抢 CPU 会双倍变慢
// - 虚拟机：VMware/VirtualBox/QEMU 整机占内存与 CPU，她再起实例互相挤
const HEAVY_PROCESSES = new Set([
  // 游戏
  'leagueclient', 'leagueoflegends', 'valorant', 'cs2', 'csgo', 'dota2',
  'gta5', 'rdr2', 'wow', 'worldofwarcraft', 'minecraft', 'bg3',
  'pathofexile', 'zzz', 'starrail', 'yuanshen', 'genshinimpact',
  'honkaiimpact3', 'wutheringwaves', 'naraka', 'jx3',
  // 渲染
  'blender', 'maya', 'unrealeditor', 'substancedesigner',
  // 编译
  'msbuild', 'devenv', 'cl', 'clang', 'gcc', 'g++', 'rustc',
  // 虚拟机
  'vmware', 'vmware-vmx', 'virtualbox', 'qemu-system-x86_64'
]);

// meeting：在线会议。麦克风/摄像头/共享屏都在占着，她的重动作不该出声、不该抢带宽；
// 截图也会带到会议画面，交由 privacyNoCapture 之外的会议礼仪处理。
const MEETING_PROCESSES = new Set([
  'wemeetapp',     // 腾讯会议
  'zoom', 'zoomus',
  'teams', 'msteams',
  'feishu', 'lark' // 飞书/ Lark 桌面端（会议窗口在此进程内）
]);

// media：全屏播放/剪辑回放。他在看片，按新口径允许她继续做轻活；
// 这类只标 heavy（他自己在吃解码资源），但 allowHeavy 不拦——不让她停工。
const MEDIA_PROCESSES = new Set([
  'mpv', 'potplayermini', 'potplayer', 'vlc', 'mpc-hc64', 'mpc-be64',
  'mpc-hc', 'qqlive', 'iqiyi', 'youku', 'bilibili'
]);

// privacyNoCapture：她在这些前台绝不截图（像人一样的礼貌）。
// - 密码管理器：屏幕上是口令/钥匙库
// - 银行/支付窗口：账号、余额、付款码
// - IM 私聊：他和别人的对话不是她的素材
const PRIVACY_PROCESSES = new Set([
  'keepass', 'keepassxc', '1password', 'bitwarden', 'enpass',
  'wechat', 'weixin', 'qq', 'tim', 'dingtalk'
]);

const PRIVACY_TITLE_RE = /(网银|网上银行|建设银行|工商银行|招商银行|支付宝|微信支付|密码管理器|1Password|KeePass|登录密码)/i;

// 全屏 + 标题命中也算 media（浏览器里看片没有专属播放器进程）。
const MEDIA_TITLE_RE = /(bilibili|哔哩|youtube|爱奇艺|腾讯视频|优酷|netflix|追剧|在线观看|电影|movie)/i;

/**
 * 一次真实采集：GetForegroundWindow → 进程名/标题/全屏 → GetLastInputInfo 空闲 → 锁屏。
 * python ctypes 直调 user32/kernel32/psapi，零依赖；4s 超时；全失败 fail-soft。
 * @param {{execFileSync?:Function, timeoutMs?:number, now?:Function}} deps
 * @returns {{ok:boolean, process?:string, title?:string, idleMs?:number|null,
 *   locked?:boolean|null, fullscreen?:boolean, at:number, reason?:string}}
 */
export function sampleForeground(deps = {}) {
  const exec = deps.execFileSync || execFileSync;
  const timeout = Number(deps.timeoutMs) || FOREGROUND_DEFAULTS.pythonTimeoutMs;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const at = now();
  const py = [
    'import ctypes,json',
    'from ctypes import wintypes',
    'u=ctypes.windll.user32; k=ctypes.windll.kernel32',
    'try: p=ctypes.windll.psapi',
    'except OSError: p=None',
    'hwnd=u.GetForegroundWindow()',
    'buf=ctypes.create_unicode_buffer(512); u.GetWindowTextW(hwnd,buf,512); title=buf.value',
    'pid=wintypes.DWORD(); u.GetWindowThreadProcessId(hwnd,ctypes.byref(pid))',
    'proc=""',
    'h=k.OpenProcess(0x1000,False,pid.value)',
    'if h:',
    '    n=ctypes.create_unicode_buffer(520); sz=wintypes.DWORD(520)',
    // 2026-12-14 实测：ctypes.windll.psapi 上取不到 QueryFullProcessImageNameW
    //（AttributeError: function not found，这台机器上它只从 kernel32 导出）。
    // 所以三个来源依次试，任何一个失败都只是拿不到进程名，绝不能让整次采样塌掉——
    // 采样塌了就等于她又"看不见老大在干什么"。
    '    fn=None',
    '    for m in (k,p):',
    '        if m is None: continue',
    '        try: fn=m.QueryFullProcessImageNameW; break',
    '        except Exception: fn=None',
    '    try:',
    '        if fn and fn(h,0,n,ctypes.byref(sz)): proc=n.value',
    '    except Exception: proc=""',
    '    if not proc and p is not None:',
    '        try:',
    '            b=ctypes.create_unicode_buffer(260); p.GetModuleBaseNameW(h,b,260); proc=b.value',
    '        except Exception: proc=""',
    '    k.CloseHandle(h)',
    'class LI(ctypes.Structure):',
    '    _fields_=[("cbSize",wintypes.UINT),("dwTime",wintypes.DWORD)]',
    'li=LI(); li.cbSize=ctypes.sizeof(LI)',
    'ok=u.GetLastInputInfo(ctypes.byref(li))',
    'idle=(k.GetTickCount()-li.dwTime)&0xffffffff if ok else None',
    'hd=u.OpenInputDesktop(0,False,0x0001); locked=(hd==0)',
    'if hd: u.CloseDesktop(hd)',
    'class RECT(ctypes.Structure):',
    '    _fields_=[("left",wintypes.LONG),("top",wintypes.LONG),("right",wintypes.LONG),("bottom",wintypes.LONG)]',
    'r=RECT(); fs=False',
    'if hwnd and u.GetWindowRect(hwnd,ctypes.byref(r)):',
    '    sw=u.GetSystemMetrics(0); sh=u.GetSystemMetrics(1)',
    '    area=(r.right-r.left)*(r.bottom-r.top)',
    '    fs=sw>0 and sh>0 and area/(sw*sh)>=0.95 and r.left<=8 and r.top<=8',
    'print(json.dumps({"ok":True,"process":proc,"title":title,"idleMs":idle,"locked":locked,"fullscreen":fs}))'
  ].join('\n');

  let lastErr = null;
  for (const cand of PY_CANDIDATES) {
    try {
      const raw = exec(cand.cmd, [...cand.args, '-c', py], { encoding: 'utf8', timeout, windowsHide: true });
      const j = JSON.parse(String(raw).trim().split('\n').pop());
      if (!j || j.ok !== true || typeof j.idleMs !== 'number' || j.idleMs < 0) {
        lastErr = new Error('前台采样无效');
        continue;
      }
      return {
        ok: true,
        process: String(j.process || ''),
        title: String(j.title || ''),
        idleMs: j.idleMs,
        locked: j.locked === true,
        fullscreen: j.fullscreen === true,
        at
      };
    } catch (e) {
      lastErr = e;
    }
  }
  return {
    ok: false, process: '', title: '', idleMs: null, locked: null,
    fullscreen: false, at,
    reason: String(lastErr?.message || lastErr || '无可用解释器')
  };
}

/**
 * 纯函数：把一次采集信号判成桌面状态。零 I/O，可在测试里直接打桩。
 * @param {{process?:string, title?:string, idleMs?:number|null, locked?:boolean,
 *   at?:number, fullscreen?:boolean}} sig
 * @returns {{class:string, heavy:boolean, allowHeavy:boolean, privacyNoCapture:boolean, reason:string}}
 * class: 'away' | 'idle' | 'active-light' | 'active-heavy' | 'meeting' | 'media'
 */
export function classifyDesktop({ process = '', title = '', idleMs = null, locked = false, at = Date.now(), fullscreen = false } = {}) {
  const idle = Number.isFinite(Number(idleMs)) ? Number(idleMs) : null;
  const proc = String(process || '').toLowerCase();
  const base = proc.split(/[\\/]/).pop().replace(/\.exe$/, '');
  const t = String(title || '');
  const privacy = PRIVACY_PROCESSES.has(base) || PRIVACY_TITLE_RE.test(t);

  const idleMin = idle === null ? null : Math.round(idle / 60000);

  // 锁屏或空闲 >15 分：他不在，她可以放开做（含重动作）。
  if (locked === true) {
    return { class: 'away', heavy: false, allowHeavy: true, privacyNoCapture: false, reason: '锁屏' };
  }
  if (idle !== null && idle >= FOREGROUND_DEFAULTS.idleAwayMs) {
    return { class: 'away', heavy: false, allowHeavy: true, privacyNoCapture: privacy, reason: `空闲 ${idleMin} 分钟（>15 分）` };
  }
  // 空闲 5~15 分：人还在桌边但没操作，轻动作照做，重动作可缓。
  if (idle !== null && idle >= FOREGROUND_DEFAULTS.idleLightMs) {
    return { class: 'idle', heavy: false, allowHeavy: true, privacyNoCapture: privacy, reason: `空闲 ${idleMin} 分钟（5~15 分）` };
  }
  // 会议：重动作排队。
  if (MEETING_PROCESSES.has(base)) {
    return { class: 'meeting', heavy: true, allowHeavy: false, privacyNoCapture: privacy, reason: `会议进程 ${base}` };
  }
  // 游戏/渲染/编译/虚拟机：重动作排队，不抢帧抢编译。
  if (HEAVY_PROCESSES.has(base)) {
    return { class: 'active-heavy', heavy: true, allowHeavy: false, privacyNoCapture: privacy, reason: `重负载进程 ${base}` };
  }
  // 全屏播放/剪辑回放：他在看，不拦她的重动作（新口径：看视频不算添堵）。
  if (MEDIA_PROCESSES.has(base) || (fullscreen === true && MEDIA_TITLE_RE.test(t))) {
    return { class: 'media', heavy: true, allowHeavy: true, privacyNoCapture: privacy, reason: '全屏播放/回放' };
  }
  // 未知进程一律归 active-light：不因为认不出就把他的窗口当敌人。
  return { class: 'active-light', heavy: false, allowHeavy: true, privacyNoCapture: privacy, reason: `前台 ${base || '(未知进程)'}，常规使用` };
}
