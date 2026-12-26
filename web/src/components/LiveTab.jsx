import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chipAriaLabel, chipKind, chipLabel, chipPosition } from './ballChip.js';
import { KIND_CLASS } from './BallChip.jsx';
import StateView from './StateView.jsx';
import { catchUpInfo, catchUpText, newBallsCount, newBallsLabel, shouldAutoScroll } from '../screens/matchCentreHelpers.js';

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
    <li data-seq={b.seq} className="flex items-start gap-3 border-b border-border px-3 py-3">
      <span
        role="img"
        aria-label={chipAriaLabel(b)}
        data-chip={kind}
        className={`inline-flex h-10 min-w-[2.5rem] items-center justify-center bg-clip-padding px-2 font-score text-lg ${KIND_CLASS[kind]}`}
      >
        <span aria-hidden="true">{chipLabel(b)}</span>
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-ink-muted">
          {chipPosition(b)} · {b.bowler} to {b.batter}
        </p>
        {/* The instant line comes from the AI-generated library on almost every ball, so it carries
            no badge; the badge marks only the fresh AI line written for this ball. */}
        <p>{b.commentary}</p>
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

/**
 * Live tab: ball list (newest ball first), "N new balls" control and "Catch me up" banner.
 * While the fan is at the top, new balls appear in view; once they scroll down to read older
 * balls, the list keeps their place (a new ball does not push the text they are reading).
 */
/** `details`: seq -> detailed AI line that arrived after the ball (commentary messages). */
export default function LiveTab({ balls, details = NO_DETAILS }) {
  const listRef = useRef(null);
  const following = useRef(true);
  const anchor = useRef(null); // { seq, top } of the newest row after the last render
  const [seenSeq, setSeenSeq] = useState(0);
  const [catchUp, setCatchUp] = useState(null);
  const ballsRef = useRef(balls);
  ballsRef.current = balls;
  const last = balls[balls.length - 1];
  const lastSeq = last?.seq ?? 0;

  // Newest ball is at the top. Follow it while the fan is at the top; otherwise keep the rows
  // they are reading where they are by shifting the scroll by the height added above them.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (following.current) {
      el.scrollTop = 0;
      setSeenSeq(lastSeq);
    } else if (anchor.current) {
      const row = el.querySelector(`[data-seq="${anchor.current.seq}"]`);
      if (row) el.scrollTop += row.offsetTop - anchor.current.top;
    }
    const newest = el.querySelector('li[data-seq]');
    anchor.current = newest ? { seq: Number(newest.dataset.seq), top: newest.offsetTop } : null;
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
    el.scrollTo ? el.scrollTo({ top: 0, behavior: 'auto' }) : (el.scrollTop = 0);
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

  // Newest first: the latest ball is the first row.
  const visible = useMemo(() => (balls.length > MAX_RENDERED_BALLS ? balls.slice(-MAX_RENDERED_BALLS) : balls).slice().reverse(), [balls]);
  const totals = useMemo(() => overTotals(balls), [balls]);

  const unseen = newBallsCount(lastSeq, seenSeq);

  if (balls.length === 0) {
    return (
      <div>
        <StateView kind="empty" heading="No balls yet">
          The next ball will appear here.
        </StateView>
      </div>
    );
  }

  return (
    <div className="relative">
      {catchUp ? (
        <div role="status" data-testid="catch-up" className="card mb-2 flex items-start justify-between gap-2">
          <div>
            <p className="font-bold text-accent">Catch me up</p>
            <p>{catchUpText(catchUp)}</p>
          </div>
          <button type="button" onClick={() => setCatchUp(null)} className="rounded-lg border border-accent px-3 font-bold text-accent">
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
        className="max-h-[60vh] overflow-y-auto rounded-xl border border-border bg-surface [overflow-anchor:none]"
      >
        {visible.map((b) => (
          <Fragment key={b.seq}>
            {/* Newest first, so an over's summary sits above its last ball, below the next over. */}
            {b.legal && b.ball === 6 ? (
              <li data-testid="over-end" className="border-b border-border bg-bg px-3 py-2 text-sm font-bold text-ink-muted">
                End of over {b.over}: {totals.get(`${b.innings}:${b.over}`) ?? 0} runs, {b.score?.runs}/{b.score?.wickets}
              </li>
            ) : null}
            <BallRow ball={b} detail={details.get(b.seq) ?? b.aiCommentary ?? null} />
          </Fragment>
        ))}
      </ol>
      {unseen > 0 ? (
        <button
          type="button"
          data-testid="new-balls"
          onClick={jumpToNewest}
          className="btn-primary absolute left-1/2 top-2 z-10 -translate-x-1/2 shadow-lg"
        >
          {newBallsLabel(unseen)}
        </button>
      ) : null}
    </div>
  );
}