// 机器人自身资料 / QQ 空间 / 表情查询 —— 13 个工具（2026-12-15 第六刀从 mcp-snowluma-safe.js 整段搬出）。
//
// 为什么是这一族：这 13 个工具体量都不大（10~15 行），但都在改「机器人账号自己的对外形象」或
// 读空间动态，走的是 OneBot 的 set_qq_* / *_qzone / send_like 直连接口，不碰会话令牌与社交 V2 逻辑，
// 与收发消息主链路零耦合，是最干净的整块。
//
// 唯一的辅助函数 resolveAvatarFile 只为 qq_set_avatar 服务，跟着一起搬，不留两份。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import { onebot, agentApi } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';

// 头像图片来源解析（2026-10-29 新增）
// 背景：OneBot 的 set_qq_avatar 本就支持三种 file 形态 http(s) 直链 / 本地绝对路径 /
// base64://，但工具的 schema 只写了「url 为图片直链」，导致模型以为本地图片无从下手，
// 只能跑去自己起本地 HTTP 服务（在 QQ 沙箱里被白名单拦下，转头就说「没权限」）。
// 这里统一在进入 OneBot 之前把来源归一化：
//   · 直链 / base64:// / file:// -> 原样透传
//   · 本机路径（支持 ~ 家目录）-> 读取后转 base64://
// 转 base64 而非直接传路径，是为了避开中文路径、空格路径在 OneBot 侧的编码问题。
const AVATAR_IMG_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'];
const AVATAR_MAX_BYTES = 10 * 1024 * 1024;

export async function resolveAvatarFile(src) {
  const s = String(src ?? '').trim();
  if (!s) throw new Error('图片来源为空');
  if (/^(https?|file|base64):\/\//i.test(s)) return s;

  let p = s;
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
  const abs = path.resolve(p);

  const ext = path.extname(abs).toLowerCase();
  if (!AVATAR_IMG_EXT.includes(ext)) {
    throw new Error(`不是支持的图片格式（${ext || '无扩展名'}），仅支持 ${AVATAR_IMG_EXT.join(' / ')}`);
  }
  const st = await fs.promises.stat(abs).catch(() => null);
  if (!st || !st.isFile()) throw new Error(`图片文件不存在：${abs}`);
  if (st.size > AVATAR_MAX_BYTES) throw new Error(`图片过大（${(st.size / 1024 / 1024).toFixed(1)}MB），上限 10MB`);

  const buf = await fs.promises.readFile(abs);
  return `base64://${buf.toString('base64')}`;
}

export function registerProfileTools(server) {
  server.tool(
    'qq_set_avatar',
    '修改机器人自己的 QQ 头像。三种给图方式都可以：① 图片直链（http/https）；② 本机图片的绝对路径（最省事，房间里的图直接用，支持用 ~ 表示家目录）；③ base64:// 内联数据。',
    { url: z.string().describe('图片来源：http/https 直链、本机图片绝对路径（推荐，如 ~/.dsh/worlds/default/room/头像-小吉.png）、或 base64:// 数据') },
    async ({ url }) => {
      try {
        const file = await resolveAvatarFile(url);
        await onebot('set_qq_avatar', { file });
        return { content: [{ type: 'text', text: '头像已更新。' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `修改头像失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_set_signature',
    '修改机器人自己的 QQ 个性签名（资料卡上的签名）。',
    { text: z.string().max(500).describe('签名内容') },
    async ({ text }) => {
      try {
        await onebot('set_self_longnick', { longNick: text });
        return { content: [{ type: 'text', text: '签名已更新。' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `修改签名失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_set_nickname',
    '修改机器人自己的 QQ 昵称。',
    { nickname: z.string().min(1).max(30).describe('新昵称') },
    async ({ nickname }) => {
      try {
        await onebot('set_qq_profile', { nickname });

        return { content: [{ type: 'text', text: '昵称已更新。' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `修改昵称失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_set_gender',
    '修改机器人自己的 QQ 性别（资料卡性别字段）。注意：QQ 资料卡的年龄由生日推导，桥接链路没有改生日的接口，所以年龄改不了。',
    { sex: z.number().int().min(0).max(2).describe('0 未知，1 男，2 女') },
    async ({ sex }) => {
      try {
        await onebot('set_qq_profile', { sex });
        const name = { 0: '未知', 1: '男', 2: '女' }[sex] ?? sex;
        return { content: [{ type: 'text', text: `性别已更新为：${name}` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `修改性别失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_post_qzone',
    '发表一条 QQ 空间说说（可带图）。images 为图片地址数组，可不传，最多 9 张。三种写法都收：https 图片直链、base64://...、本机绝对路径（写成 file:///D:/x.png，反斜杠换成正斜杠）。要配自己画的图：先 qq_generate_image 画一张，把返回的 file 本机路径转成 file:/// 开头（如 /srv/\qq-bridge\\state\\img-x.png → file:///D:/qq-bridge/state/img-x.png）再放进 images。imageId 只给 qq_send_image 用，别当图片地址传进 images。',
    {
      text: z.string().max(2000).describe('说说文字内容'),
      images: z.array(z.string().url()).max(9).optional().describe('配图地址数组（可选，最多 9 张）：https 直链 / base64:// / file:///本机绝对路径')
    },
    async ({ text, images }) => {
      try {
        const params = { content: text }; // SnowLuma 要求字段名 content（原 text 导致 retcode=1400 content is required）
        if (images?.length) params.images = images;
        const data = await onebot('send_qzone_msg', params);
        return { content: [{ type: 'text', text: `说说已发表：tid=${data?.tid ?? '未知'}` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `发表说说失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_qzone_feeds',
    '浏览 QQ 空间好友动态（只读）。返回最近的说说列表。',
    { page: z.number().int().min(1).max(10).optional().describe('页码，从 1 开始（默认 1）') },
    async ({ page }) => {
      try {
        const data = await onebot('get_qzone_feeds', { page_num: page ?? 1 });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取空间动态失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_my_qzone',
    '查看机器人自己空间的说说列表（只读）。',
    { count: z.number().int().min(1).max(50).optional().describe('条数（默认 10）') },
    async ({ count }) => {
      try {
        const data = await onebot('get_qzone_msg_list', { count: count ?? 10 });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取自己的说说失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_like_qzone',
    '给一条说说点赞（QQ 空间）。',
    { tid: z.string().describe('说说 tid（从 qq_get_qzone_feeds / qq_get_my_qzone 里拿到）') },
    async ({ tid }) => {
      try {
        await onebot('like_qzone', { tid });
        return { content: [{ type: 'text', text: '已点赞。' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `点赞失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_comment_qzone',
    '评论一条说说（QQ 空间）。',
    {
      tid: z.string().describe('说说 tid'),
      text: z.string().max(500).describe('评论内容')
    },
    async ({ tid, text }) => {
      try {
        await onebot('comment_qzone', { tid, text });
        return { content: [{ type: 'text', text: '评论已发表。' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `评论失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_delete_qzone',
    '删除机器人自己空间的一条说说。',
    { tid: z.string().describe('要删除的说说 tid') },
    async ({ tid }) => {
      try {
        await onebot('delete_qzone_msg', { tid });
        return { content: [{ type: 'text', text: '说说已删除。' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `删除说说失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_send_profile_like',
    '给某个 QQ 号的资料卡点赞（赞十连）。',
    {
      user_id: z.coerce.string().describe('目标 QQ 号'),
      times: z.number().int().min(1).max(10).optional().describe('点赞次数（1~10，默认 10）')
    },
    async ({ user_id, times }) => {
      try {
        await onebot('send_like', { user_id, times: times ?? 10 });
        return { content: [{ type: 'text', text: `已给 ${user_id} 点赞 ${times ?? 10} 次。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `点赞失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_handle_friend_request',
    '处理好友添加申请（同意或拒绝）。flag 来自好友申请事件；无法凭空造出 flag——没人加好友时这个工具用不上。',
    {
      flag: z.string().describe('申请 flag（来自好友申请事件）'),
      approve: z.boolean().describe('true 同意 / false 拒绝'),
      remark: z.string().max(20).optional().describe('同意后的好友备注（可选）')
    },
    async ({ flag, approve, remark }) => {
      try {
        const params = { flag, approve };
        if (remark) params.remark = remark;
        await onebot('set_friend_add_request', params);
        return { content: [{ type: 'text', text: approve ? '已同意好友申请。' : '已拒绝好友申请。' }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `处理好友申请失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_search_face',
    '查 QQ 自带表情（小黄脸 / 超级表情等）的名字。想发某个表情但不确定它叫什么、或不知道有没有这个表情时用；拿到名字后再写 [[face:名字]] 发出去。名字必须一字不差，写错只会变成普通文字。查询是只读的、不消耗额度。',
    {
      query: z.string().max(40).optional().describe('关键词，如「哭」「笑」「赞」「打call」；留空则列出全部表情的开头部分'),
      count: z.number().optional().describe('最多返回几条（默认 24，上限 60）'),
      key: z.string().optional().describe('会话 key（group:xxx / private:xxx），带上可校验会话令牌'),
      token: z.string().optional().describe('二代会话令牌（reserved2 模式下与 key 一起带上）')
    },
    async ({ query, count, key, token }) => {
      try {
        const data = await agentApi('/api/socialV2/face-search', {
          method: 'POST',
          ...(token ? { headers: { 'x-agent-token': token } } : {}),
          body: JSON.stringify({ query: query || '', count, key: key || '', token: token || undefined })
        });
        const faces = Array.isArray(data?.faces) ? data.faces : [];
        const text = faces.length
          ? [`共 ${data?.total ?? faces.length} 个可用表情，命中 ${faces.length} 个：`, ...faces.map((f) => `${f.name}（${f.pack}${f.id ? ` / id ${f.id}` : ''}）`), '', String(data?.hint ?? '')].join('\n')
          : String(data?.hint ?? '没找到匹配的表情。');
        return { content: [{ type: 'text', text }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}
