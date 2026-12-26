// 2026-12-07：时间线「打开原文」的只读取件器。
// 边界：只允许读时间线产物白名单目录里的 md/txt/json/log 与图片；绝不接受任意路径。
// 读不到（如 DSH 私有目录 ACL 拒绝）就如实抛错，由上层翻译成用户能看懂的话，不猜内容。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 她自己的日记目录（worldDir('default')/diary）。主账号本来就能读，只是此前没开入口。
export const DIARY_DIR = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'diary');

// 与时间线 target 的来源保持一致：qq-bridge 自己的 playground + DSH 的 playground + 她的日记。
export const ARTIFACT_ROOTS = Object.freeze([
  '/srv/\qq-bridge\\playground',
  '/home/user\\DSH-Playground',
  DIARY_DIR
]);

const TEXT_EXT = new Set(['.md', '.txt', '.json', '.log']);
const IMAGE_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

// 2026-12-14：她唱的歌（mp3/wav）原来点「查看原文」直接被拒（只认图片和文本），
// 老大只能在磁盘上找文件。加音频白名单，控制台里直接能听。
const AUDIO_EXT = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
  ['.ogg', 'audio/ogg']
]);

function deny(message, code) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// 2026-12-11：失效旧路径报"不存在"时给出路，别让人以为桥接坏了。
// 单一常量两处复用，避免文案漂移（同一个东西存两份必改错）。
const GONE_HINT = '文件已不在了（旧路径可能已失效；她的日记在 ~/.dsh/worlds/default/diary/，用页面「她的日记」入口看）';

function inside(root, abs) {
  const r = path.resolve(root).replace(/[\\/]+$/, '').toLowerCase();
  const a = path.resolve(abs).toLowerCase();
  return a === r || a.startsWith(r + path.sep);
}

// 纯函数式入口：传 path 与可选 roots/上限，返回 {kind:'text'|'image', ...}。
export function readArtifact(rawPath, opts = {}) {
  const roots = opts.roots || ARTIFACT_ROOTS;
  const maxText = opts.maxText ?? 32768;
  const maxImage = opts.maxImage ?? 2 * 1024 * 1024;
  if (typeof rawPath !== 'string' || !rawPath.trim()) throw deny('缺少文件路径', 'EBADREQ');
  const abs = path.resolve(rawPath);
  if (!roots.some((root) => inside(root, abs))) {
    throw deny('只允许读时间线产物目录里的文件', 'EDENY');
  }
  const ext = path.extname(abs).toLowerCase();
  const isText = TEXT_EXT.has(ext);
  const mime = IMAGE_EXT.get(ext);
  const audioMime = AUDIO_EXT.get(ext);
  if (!isText && !mime && !audioMime) throw deny('不支持的文件类型（只支持 md/txt/json/log、图片和音频）', 'EDENY');

  // 真实路径再校验一次：防符号链接/目录联接把白名单内的路径指向外面。
  let real;
  try {
    real = fs.realpathSync(abs);
  } catch (e) {
    throw deny(e?.code === 'ENOENT' ? GONE_HINT : (e?.message || '读取失败'), e?.code || 'EFAIL');
  }
  // 白名单根目录本身也可能是目录联接（本机 /home/user\.dsh → /srv/agent-data\.dsh），
  // 真实路径必须跟「根的真实路径」比，否则日记永远被判越界。
  const realRoots = roots.map((root) => {
    try { return fs.realpathSync(root); } catch { return path.resolve(root); }
  });
  if (!realRoots.some((root) => inside(root, real))) throw deny('只允许读时间线产物目录里的文件', 'EDENY');

  let st;
  try {
    st = fs.statSync(real);
  } catch (e) {
    throw deny(e?.code === 'ENOENT' ? GONE_HINT : (e?.message || '读取失败'), e?.code || 'EFAIL');
  }
  if (!st.isFile()) throw deny('只能打开文件', 'EDENY');

  if (isText) {
    let buf;
    try {
      buf = fs.readFileSync(real);
    } catch (e) {
      throw deny(e?.message || '读取失败', e?.code || 'EFAIL');
    }
    return {
      kind: 'text',
      name: path.basename(real),
      size: st.size,
      mtime: st.mtime.toISOString(),
      truncated: buf.length > maxText,
      content: buf.subarray(0, maxText).toString('utf8')
    };
  }

  
  // 音频：她唱的歌单首通常 300KB~1.5MB，上限放到 8MB（一首完整歌够用）。
  if (audioMime) {
    const maxAudio = opts.maxAudio ?? 8 * 1024 * 1024;
    if (st.size > maxAudio) throw deny(`音频太大（${st.size} 字节，上限 ${maxAudio}）`, 'ETOOLARGE');
    let abuf;
    try {
      abuf = fs.readFileSync(real);
    } catch (e) {
      throw deny(e?.message || '读取失败', e?.code || 'EFAIL');
    }
    return {
      kind: 'audio',
      name: path.basename(real),
      size: st.size,
      mtime: st.mtime.toISOString(),
      mime: audioMime,
      dataUrl: `data:${audioMime};base64,${abuf.toString('base64')}`
    };
  }

if (st.size > maxImage) throw deny(`图片太大（${st.size} 字节，上限 ${maxImage}）`, 'ETOOLARGE');
  let buf;
  try {
    buf = fs.readFileSync(real);
  } catch (e) {
    throw deny(e?.message || '读取失败', e?.code || 'EFAIL');
  }
  return {
    kind: 'image',
    name: path.basename(real),
    size: st.size,
    mtime: st.mtime.toISOString(),
    mime,
    dataUrl: `data:${mime};base64,${buf.toString('base64')}`
  };
}

// 最近一篇日记：只看她按天写的 YYYY-MM-DD.md，按文件名倒序取第一篇。
// 没有就如实说「还没写过日记」，不猜、不拿便签冒充。
export function latestDiaryFile(dir = DIARY_DIR) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    throw deny(e?.code === 'ENOENT' ? '还没写过日记' : (e?.message || '读取失败'), e?.code || 'EFAIL');
  }
  const days = names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort().reverse();
  if (!days.length) throw deny('还没写过日记', 'ENOENT');
  const abs = path.join(dir, days[0]);
  const st = fs.statSync(abs);
  return { path: abs, name: days[0], size: st.size, mtime: st.mtime.toISOString() };
}
