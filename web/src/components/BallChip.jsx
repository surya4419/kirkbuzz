import { chipAriaLabel, chipKind, chipLabel } from './ballChip.js';

// Shape cues besides colour: boundaries heavy border, wickets filled, extras dashed.
export const KIND_CLASS = {
  dot: 'border border-ink-muted text-ink-muted rounded-full',
  runs: 'border-2 border-ink-muted text-ink rounded-full',
  four: 'border-4 border-four text-four rounded-md',
  six: 'border-4 border-six text-six rounded-md',
  wicket: 'border-2 border-wicket bg-wicket text-surface rounded-sm',
  wide: 'border-2 border-dashed border-extra text-extra rounded-full',
  noball: 'border-2 border-dashed border-extra text-extra rounded-full',
  bye: 'border-2 border-dashed border-extra text-extra rounded-full',
};

export default function BallChip({ ball }) {
  const kind = chipKind(ball);
  return (
    <li
      aria-label={chipAriaLabel(ball)}
      data-chip={kind}
      className={`inline-flex h-10 min-w-[2.5rem] items-center justify-center bg-clip-padding px-2 font-score text-lg ${KIND_CLASS[kind]}`}
    >
      <span aria-hidden="true">{chipLabel(ball)}</span>
    </li>
  );
}