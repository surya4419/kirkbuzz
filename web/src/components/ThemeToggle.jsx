import { useState } from 'react';
import { getStoredTheme, setTheme } from '../lib/theme.js';

const LABELS = { system: 'System', light: 'Light', dark: 'Dark' };

/** System / Light / Dark radio group. `name` must be unique per instance. */
export default function ThemeToggle({ name = 'theme' }) {
  const [theme, setCurrent] = useState(() => getStoredTheme());
  return (
    <fieldset className="flex flex-wrap items-center gap-2">
      <legend className="mb-1 text-sm font-semibold">Theme</legend>
      {Object.entries(LABELS).map(([value, label]) => {
        const id = `${name}-${value}`;
        return (
          <span key={value} className="inline-flex items-center rounded-full border border-border bg-surface pr-3">
            <input
              type="radio"
              id={id}
              name={name}
              value={value}
              checked={theme === value}
              onChange={() => setCurrent(setTheme(value))}
              className="accent-[var(--accent)]"
            />
            <label htmlFor={id}>{label}</label>
          </span>
        );
      })}
    </fieldset>
  );
}