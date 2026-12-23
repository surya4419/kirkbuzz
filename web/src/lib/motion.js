/** Scroll behavior that respects the reduced-motion preference. `mm` is injectable for tests. */
export function scrollBehavior(mm = typeof window !== 'undefined' ? window.matchMedia?.bind(window) : undefined) {
  try {
    return mm && mm('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
  } catch {
    return 'auto';
  }
}
