import { useRef, useState } from 'react';

// "Ask the match" is the floating assistant button (AskAssistant), not a tab.
export const TAB_IDS = ['live', 'scorecard', 'predict', 'chat', 'summary'];
export const TAB_LABELS = {
  live: 'Live',
  scorecard: 'Scorecard',
  predict: 'Predict',
  chat: 'Chat',
  summary: 'Summary',
};

/** Pure keyboard navigation: returns the new index (or current for other keys). */
export function nextTabIndex(current, key, count) {
  if (count <= 0) return 0;
  switch (key) {
    case 'ArrowRight':
    case 'Right':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'Left':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return current;
  }
}

/**
 * Tabs: panels is an object keyed by tab id. Optional controlled props:
 * `active` (id) and `onChange(id)`. Only the active panel is rendered visible.
 */
export default function Tabs({
  panels = {},
  active,
  onChange,
  idPrefix = 'tabs',
  ids = TAB_IDS,
  labels = TAB_LABELS,
  label = 'Match sections',
}) {
  const TAB_IDS = ids;
  const TAB_LABELS = labels;
  const [inner, setInner] = useState(TAB_IDS[0]);
  const refs = useRef([]);
  const current = active ?? inner;
  const currentIndex = Math.max(0, TAB_IDS.indexOf(current));

  const select = (i, focus) => {
    const id = TAB_IDS[i];
    if (active === undefined) setInner(id);
    if (onChange) onChange(id);
    if (focus) refs.current[i]?.focus();
  };

  const onKeyDown = (e) => {
    const next = nextTabIndex(currentIndex, e.key, TAB_IDS.length);
    if (next !== currentIndex || ['Home', 'End'].includes(e.key)) {
      e.preventDefault();
      select(next, true);
    }
  };

  return (
    <div className="tabs">
      <div role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {TAB_IDS.map((id, i) => (
          <button
            key={id}
            ref={(el) => (refs.current[i] = el)}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${id}`}
            aria-selected={i === currentIndex}
            aria-controls={`${idPrefix}-panel-${id}`}
            tabIndex={i === currentIndex ? 0 : -1}
            onClick={() => select(i, false)}
          >
            {TAB_LABELS[id]}
          </button>
        ))}
      </div>
      {TAB_IDS.map((id, i) => (
        <div
          key={id}
          role="tabpanel"
          id={`${idPrefix}-panel-${id}`}
          aria-labelledby={`${idPrefix}-tab-${id}`}
          hidden={i !== currentIndex}
          tabIndex={0}
          className="pt-3"
        >
          {i === currentIndex ? panels[id] ?? null : null}
        </div>
      ))}
    </div>
  );
}