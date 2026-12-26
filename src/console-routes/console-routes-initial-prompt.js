// createInitialPromptRoutes：会话初始提示词（GET 列表/单条 · POST 写入/删除）
// 从 bridge.js 整族搬出（2026-12-14，第四十一刀）。
// 依赖按引用注入；initialPromptsWritable 是 let，运行时会变（只读盘/写失败时置 false），
// 所以必须走 getInitialPromptWritable() 读当下值，值拷贝会一直报 writable:true。
export function createInitialPromptRoutes(d) {
  return {
    'GET /api/socialV2/initial-prompt': (ctx) => H0(d, ctx),
    'POST /api/socialV2/initial-prompt': (ctx) => H1(d, ctx),
  };
}

const H0 = async (d, ctx) => {
  const { url } = ctx;
  const key = String(url.searchParams.get('key') ?? '').trim();
  if (!key) {
    const entries = [...d.initialPrompts.entries()]
      .map(([entryKey, entry]) => ({
        key: entryKey,
        chars: entry.text.length,
        createdAt: entry.createdAt || 0,
        updatedAt: entry.updatedAt || 0,
        preview: entry.text.replace(/\s+/g, ' ').slice(0, 80),
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    d.sendJson({ ok: true, entries, maxChars: d.initialPromptMaxChars(), writable: d.getInitialPromptWritable() });
    return;
  }
  const canonical = d.canonicalV2Key(key);
  if (!canonical) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  const entry = d.initialPrompts.get(canonical) ?? null;
  d.sendJson({
    ok: true,
    key: canonical,
    exists: !!entry,
    text: entry?.text ?? '',
    createdAt: entry?.createdAt || 0,
    updatedAt: entry?.updatedAt || 0,
    maxChars: d.initialPromptMaxChars(),
    writable: d.getInitialPromptWritable(),
  });
};

const H1 = async (d) => {
  const body = await d.readBody();
  const key = String(body.key ?? '').trim();
  const explicitDelete = body.delete === true;
  // 只接受 { key, text: string } 或 { key, delete: true }：
  // 缺 text 时不当作「清空」（否则一次漏字段的调用就把操作者写的内容删了）。
  if (!explicitDelete && typeof body.text !== 'string') {
    d.sendJson({ ok: false, error: 'text 必须是字符串（留空表示删除），或用 delete:true 显式删除' }, 400);
    return;
  }
  const result = d.setInitialPrompt(key, explicitDelete ? '' : body.text);
  if (!result.ok) { d.sendJson({ ok: false, error: result.error }, result.statusCode ?? 400); return; }
  d.log(`控制台：${result.deleted ? '已删除' : '已保存'}会话初始提示词 ${result.key}${result.deleted ? '' : `（${result.chars} 字符，仅首次唤醒注入）`}`);
  d.sendJson({
    ok: true,
    key: result.key,
    deleted: result.deleted,
    chars: result.chars,
    exists: !!result.entry,
    updatedAt: result.entry?.updatedAt || 0,
    maxChars: d.initialPromptMaxChars(),
  });
};