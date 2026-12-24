export const MAX_CHAT = 200;
export const MAX_KEPT = 200;

/** Reduce a server/WS message to the fields we render. Returns null when unusable. */
export function toChatMessage(m) {
  if (!m || typeof m !== 'object' || m.id == null || typeof m.text !== 'string') return null;
  return {
    id: String(m.id),
    userId: m.userId == null ? null : String(m.userId),
    name: typeof m.name === 'string' && m.name ? m.name : 'Fan',
    text: m.text,
    createdAt: typeof m.createdAt === 'string' ? m.createdAt : '',
  };
}

/** Merge message lists, dedupe by id (first seen wins), order by createdAt then id, cap length. */
export function mergeChat(current, incoming) {
  const seen = new Map();
  for (const raw of [...(current ?? []), ...(incoming ?? [])]) {
    const m = toChatMessage(raw);
    if (m && !seen.has(m.id)) seen.set(m.id, m);
  }
  const all = [...seen.values()].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  return all.length > MAX_KEPT ? all.slice(all.length - MAX_KEPT) : all;
}

/** Counter text such as "42/200". */
export function counterText(text) {
  return `${[...(text ?? '')].length}/${MAX_CHAT}`;
}

/** True when the trimmed text is 1..200 characters. */
export function canSend(text) {
  const n = [...(text ?? '').trim()].length;
  return n >= 1 && n <= MAX_CHAT;
}
