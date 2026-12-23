export const THEME_KEY = 'krikbuzz-theme';
export const THEMES = ['system', 'light', 'dark'];

function store() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function getStoredTheme(storage = store()) {
  try {
    const v = storage?.getItem(THEME_KEY);
    return THEMES.includes(v) ? v : 'system';
  } catch {
    return 'system';
  }
}

/** Sets or removes data-theme on <html>. System removes the attribute. */
export function applyTheme(theme, root = document.documentElement) {
  if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
  else root.removeAttribute('data-theme');
}

export function setTheme(theme, storage = store(), root) {
  const t = THEMES.includes(theme) ? theme : 'system';
  try {
    if (t === 'system') storage?.removeItem(THEME_KEY);
    else storage?.setItem(THEME_KEY, t);
  } catch {
    /* storage unavailable: still apply for this session */
  }
  applyTheme(t, root);
  return t;
}
