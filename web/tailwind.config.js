/** @type {import('tailwindcss').Config} */
export default {
  content: ['./web/index.html', './web/src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'var(--bg)',
        surface: 'var(--surface)',
        ink: 'var(--ink)',
        'ink-muted': 'var(--ink-muted)',
        accent: 'var(--accent)',
        header: 'var(--header)',
        'header-ink': 'var(--header-ink)',
        four: 'var(--four)',
        six: 'var(--six)',
        wicket: 'var(--wicket)',
        extra: 'var(--extra)',
        border: 'var(--border)',
      },
      fontFamily: {
        display: ['"Barlow Condensed"', '"Arial Narrow"', 'sans-serif'],
        sans: ['Figtree', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgb(16 28 52 / 0.08)',
      },
    },
  },
  plugins: [],
};