// Pure helpers for the status page (Requirement 17.12). No DOM access.

/** Id of the match the status page connects to: the first live match, else the first match, else null. */
export function pickStatusMatch(matches) {
  if (!Array.isArray(matches) || matches.length === 0) return null;
  const m = matches.find((x) => x?.status === 'live') ?? matches[0];
  return m?.id ?? m?._id ?? null;
}

/** StateView kind and heading for a ws client state (connected, reconnecting, disconnected). */
export function statusView(conn) {
  if (conn === 'connected') return { kind: 'caught-up', heading: 'Connected' };
  if (conn === 'reconnecting') return { kind: 'reconnecting', heading: 'Reconnecting…' };
  return { kind: 'empty', heading: 'Disconnected' };
}
