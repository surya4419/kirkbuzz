import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chipAriaLabel, chipKind, chipLabel, chipPosition } from './ballChip.js';
import StateView from './StateView.jsx';
import SummaryCard from './SummaryCard.jsx';
import { catchUpInfo, catchUpText, newBallsCount, newBallsLabel, shouldAutoScroll, showAiLabel } from '../screens/matchCentreHelpers.js';

/** Most recent balls rendered in the Live tab. The store keeps every ball. */
export const MAX_RENDERED_BALLS = 200;

const NO_DETAILS = new Map();

/** Runs per over (all runs, extras included), keyed by "innings:over". */
function overTotals(balls) {
  const m = new Map();
  for (const b of balls) {
    const k = `${b.innings}:${b.over}`;
    m.set(k, (m.get(k) ?? 0) + (b.totalRuns ?? 0));
  }
  return m;
}

/** One ball row. Memoised: a row re-renders only when its ball object changes. */
const BallRow = memo(function BallRow({ ball: b, detail }) {
  const kind = chipKind(b);
  return (
    <li data-seq={b.seq} className="flex items-start gap-3 rounded border border-border bg-surface p-2">
      <span
        role="img"
        aria-label={chipAriaLabel(b)}
        data-chip={kind}
        className="inline-flex h-10 min-w-[2.5rem] items-center justify-center rounded-full border-2 border-ink px-2 font-score text-lg"
      >
        <span aria-hidden="true">{chipLabel(b)}</span>
      </span>
      <div className="flex-1">
        <p className="text-sm text-ink-muted">
          {chipPosition(b)} · {b.bowler} to {b.batter}
        </p>
        <p>
          {b.commentary}
          {showAiLabel(b) ? (
            <span className="ml-2 rounded border border-accent px-1 text-xs font-bold text-accent">AI</span>
          ) : null}
        </p>
        {detail ? (
          <p data-testid="ai-commentary" className="mt-1 border-l-2 border-accent pl-2 text-sm">
            <span className="mr-2 rounded border border-accent px-1 text-xs font-bold text-accent">AI</span>
            {detail}
          </p>
        ) : null}
      </div>
    </li>
  );
});

/** Live tab: ball list, "N new balls" control and "Catch me up" banner. */
/** `details`: seq -> detailed AI line that arrived after the ball (commentary messages). */
export default function LiveTab({ balls, summary = null, details = NO_DETAILS }) {
  const listRef = useRef(null);
  const following = useRef(true);
  const [seenSeq, setSeenSeq] = useState(0);
  const [catchUp, setCatchUp] = useState(null);
  const ballsRef = useRef(balls);
  ballsRef.current = balls;
  const last = balls[balls.length - 1];
  const lastSeq = last?.seq ?? 0;

  // Keep following the newest ball unless the user scrolled up.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (following.current) {
      el.scrollTop = el.scrollHeight;
      setSeenSeq(lastSeq);
    }
  }, [lastSeq]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    following.current = shouldAutoScroll(el);
    if (following.current) setSeenSeq(ballsRef.current[ballsRef.current.length - 1]?.seq ?? 0);
  };

  const jumpToNewest = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    following.current = true;
    el.scrollTo ? el.scrollTo({ top: el.scrollHeight, behavior: 'auto' }) : (el.scrollTop = el.scrollHeight);
    setSeenSeq(ballsRef.current[ballsRef.current.length - 1]?.seq ?? 0);
  }, []);

  // "Catch me up": measure time away while the page is hidden.
  useEffect(() => {
    let hiddenAt = null;
    let seqAtHide = 0;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        seqAtHide = ballsRef.current[ballsRef.current.length - 1]?.seq ?? 0;
        return;
      }
      if (hiddenAt == null) return;
      const awayMs = Date.now() - hiddenAt;
      hiddenAt = null;
      // Balls may arrive just after the tab is visible again, so re-check shortly.
      const check = () => {
        const b = ballsRef.current[ballsRef.current.length - 1];
        setCatchUp(catchUpInfo({ awayMs, seqAtHide, lastSeq: b?.seq ?? 0, score: b?.score }));
      };
      check();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const visible = useMemo(() => (balls.length > MAX_RENDERED_BALLS ? balls.slice(-MAX_RENDERED_BALLS) : balls), [balls]);
  const totals = useMemo(() => overTotals(balls), [balls]);

  const unseen = newBallsCount(lastSeq, seenSeq);

  if (balls.length === 0) {
    return (
      <div>
        <SummaryCard summary={summary} />
        <StateView kind="empty" heading="No balls yet">
          The next ball will appear here.
        </StateView>
      </div>
    );
  }

  return (
    <div className="relative">
      <SummaryCard summary={summary} />
      {catchUp ? (
        <div role="status" data-testid="catch-up" className="mb-2 flex items-start justify-between gap-2 rounded border-2 border-accent bg-surface p-3">
          <div>
            <p className="font-bold">Catch me up</p>
            <p>{catchUpText(catchUp)}</p>
          </div>
          <button type="button" onClick={() => setCatchUp(null)} className="rounded border-2 border-accent px-3 font-bold text-accent">
            Dismiss
          </button>
        </div>
      ) : null}
      <ol
        ref={listRef}
        onScroll={onScroll}
        aria-label="Ball by ball"
        tabIndex={0}
        data-testid="ball-list"
        className="max-h-[60vh] space-y-2 overflow-y-auto"
      >
        {visible.map((b) => (
          <Fragment key={b.seq}>
            <BallRow ball={b} detail={details.get(b.seq) ?? b.aiCommentary ?? null} />
            {b.legal && b.ball === 6 ? (
              <li data-testid="over-end" className="py-1 text-center text-sm font-bold text-ink-muted">
                End of over {b.over}: {totals.get(`${b.innings}:${b.over}`) ?? 0} runs, {b.score?.runs}/{b.score?.wickets}
              </li>
            ) : null}
          </Fragment>
        ))}
      </ol>
      {unseen > 0 ? (
        <button
          type="button"
          data-testid="new-balls"
          onClick={jumpToNewest}
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full border-2 border-accent bg-surface px-4 font-bold text-accent"
        >
          {newBallsLabel(unseen)}
        </button>
      ) : null}
    </div>
  );
}
