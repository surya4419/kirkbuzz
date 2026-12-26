/** "2026-12-24" -> "Thu 24 Dec 2026". Parsed as a calendar date, so the time zone can't shift the day. */
export function formatMatchDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y || !m || !d) return String(iso ?? '');
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const ROLE_LABELS = { batter: 'Batter', bowler: 'Bowler', wicketkeeper: 'Wicketkeeper' };
export const roleLabel = (role) => ROLE_LABELS[role] ?? role;

const FORM_LABELS = { W: 'won', L: 'lost', T: 'tied' };
/** Screen-reader text for a form guide, e.g. "won, lost" or "no matches yet". */
export const formText = (form = []) => (form.length ? form.map((f) => FORM_LABELS[f] ?? f).join(', ') : 'no matches yet');
