import BallChip from './BallChip.jsx';
import { currentOverBalls } from './ballChip.js';

/** One chip per delivery of the current over, in order. Renders nothing for an empty over. */
export default function OverTape({ balls }) {
  const over = currentOverBalls(balls);
  if (over.length === 0) return null;
  return (
    <ol
      aria-label="This over"
      data-testid="over-tape"
      className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-4 py-2"
    >
      {over.map((b) => (
        <BallChip key={b.seq} ball={b} />
      ))}
    </ol>
  );
}
