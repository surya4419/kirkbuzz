// Pure helpers for the offline indicator (Requirements 17.3, 17.4). No DOM access.

/** "HH:MM" (24 hour, zero padded, local time) for an epoch-ms value, or '' when invalid. */
export function formatHHMM(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Chooses the offline message.
 * @param {{offline:boolean, hasScorecard:boolean, lastUpdated:number|null}} s
 * @returns {string|null} null when online
 */
export function offlineMessage({ offline, hasScorecard, lastUpdated }) {
  if (!offline) return null;
  if (!hasScorecard) return 'No offline scorecard available';
  const t = formatHHMM(lastUpdated);
  return t ? `Offline, last updated ${t}` : 'Offline';
}

/** True when the browser reports offline, a fetch failed with a network error, or the SW served the cache. */
export function isOffline({ onLine, networkError, cachedAt }) {
  return onLine === false || Boolean(networkError) || (typeof cachedAt === 'number' && cachedAt > 0);
}
