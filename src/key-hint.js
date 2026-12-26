/**
 * 「拿错 key」的可执行报错。
 *
 * 2026-11-12 事故复盘：
 *   弱档模型（glm-4.7-flash / glm-4-flash-250414）把工具 schema 里那句
 *   「会话 key，格式 group:群号 或 private:QQ号」的**格式样例**当成了真 key，
 *   于是 `qq_send_message` / `qq_reply` / `qq_mark_read` 全部传 `key: "group:你的群号"`。
 *   桥接按 key 找不到会话 → 回它「agent token 无效」。
 *   模型据此判断「令牌过期了」，接着连开 6 步去 qq_get_prompt / qq_social_state /
 *   qq_status 换令牌、换工具，最后放弃发言，正文里留下「我收到群友的消息了，现在回复一下：」。
 *   那一轮零发送 → 走了保底转发，这句独白就进了群。
 *
 * 令牌一步都没错，错的是 key。报错说错方向，模型就永远修不好自己——
 * 所以这里把「key 不对」和「令牌不对」拆成两句话，并且把正确 key 直接写出来。
 */

const SHAPED = /^(group|private):\d+$/;

/**
 * @param {unknown} rawKey    工具调用里传上来的 key / groupId
 * @param {unknown} rawToken  工具调用里传上来的 token
 * @param {(token: string) => (string|null)} findKeyByToken  用令牌反查它所属会话 key
 * @returns {string|null}  null = key 形状与归属都没问题，交给原本的令牌判定
 */
export function keyHintFor(rawKey, rawToken, findKeyByToken) {
  const k = String(rawKey ?? '').trim();
  if (!k) return null;
  const token = String(rawToken ?? '').trim();
  const owner = typeof findKeyByToken === 'function' && token ? findKeyByToken(token) : null;

  if (!SHAPED.test(k)) {
    const shown = k.length > 40 ? `${k.slice(0, 40)}…` : k;
    if (owner) {
      return `key 参数填错了：「${shown}」是工具说明里的格式样例，不是真 key。`
        + `你当前所在会话是 ${owner}，请把 key（有些工具叫 groupId）原样填成 ${owner} 再调一次。`
        + `令牌没问题，不用换、也不用重新获取。`;
    }
    return `key 参数格式不对：「${shown}」不是合法会话 key，应形如 group:<qq-id> 或 private:<qq-id>。`
      + `你当前会话的 key 见本轮提示里的【会话 key】，原样填它即可。`;
  }

  if (owner && owner !== k) {
    return `key 与令牌不匹配：这个令牌属于 ${owner}，不是 ${k}。认 key 不通用——`
      + `要操作 ${k} 就得用 ${k} 自己的令牌；否则请把 key 改回 ${owner}。`;
  }

  return null;
}

export default keyHintFor;
