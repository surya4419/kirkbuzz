import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import StateView from './StateView.jsx';

const AskTab = lazy(() => import('./AskTab.jsx'));

// Sit just right of the match column (main is max-w-3xl = 48rem, centred) instead of the
// window edge, so on wide screens the button is beside the commentary; on narrow screens
// there is no margin, so it falls back to 1rem from the edge.
const BESIDE_COLUMN = { right: 'max(1rem, calc((100vw - 48rem) / 2 - 5rem))' };

/** Simple robot-head icon (decorative; the button carries the label). */
function BotIcon() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v3" />
      <circle cx="12" cy="2.5" r="1" fill="currentColor" stroke="none" />
      <rect x="4" y="6" width="16" height="12" rx="4" />
      <circle cx="9" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <path d="M9.5 15.5h5" />
      <path d="M2 11v3M22 11v3" />
    </svg>
  );
}

/**
 * Match assistant: a floating button in the bottom-right corner that opens "Ask the match".
 * Type a question, tap a suggestion, or use the mic. The panel stays mounted once opened, so
 * the last answer is still there when it is reopened. Escape or the close button closes it
 * and returns focus to the button.
 */
export default function AskAssistant({ matchId, balls = [] }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const buttonRef = useRef(null);
  const panelRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    setOpened(true);
    // Focus the question box (or the first control) once the panel has rendered.
    const t = setTimeout(() => {
      const el = panelRef.current?.querySelector('#ask-input') ?? panelRef.current?.querySelector('a, button');
      el?.focus();
    }, 50);
    return () => clearTimeout(t);
  }, [open]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  // Escape closes the panel from anywhere on the page while it is open.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <div
        ref={panelRef}
        id="ask-assistant"
        role="dialog"
        aria-modal="false"
        aria-labelledby="ask-assistant-title"
        hidden={!open}
        data-testid="ask-assistant"
        style={BESIDE_COLUMN}
        className="fixed bottom-24 z-40 max-h-[70vh] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-border bg-surface shadow-2xl"
      >
        <div className="on-header sticky top-0 z-10 flex items-center justify-between gap-2 bg-header py-1 pl-4 pr-1 text-header-ink">
          <h2 id="ask-assistant-title" className="font-display text-xl font-bold">
            Ask the match
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label="Close the match assistant"
            className="min-h-[44px] min-w-[44px] rounded text-2xl leading-none"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <div className="p-4">
          <p className="mb-3 text-sm text-ink-muted">Type, tap a question or use the mic. Answers come from this match's ball-by-ball data.</p>
          {opened ? (
            <Suspense fallback={<StateView kind="loading" heading="Loading…" />}>
              <AskTab matchId={matchId} balls={balls} embedded />
            </Suspense>
          ) : null}
        </div>
      </div>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open}
        aria-controls="ask-assistant"
        aria-label="Ask the match"
        title="Ask the match"
        data-testid="ask-assistant-button"
        style={BESIDE_COLUMN}
        className="fixed bottom-4 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-surface shadow-lg"
      >
        <BotIcon />
      </button>
    </>
  );
}