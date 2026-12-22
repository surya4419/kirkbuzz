import { useEffect, useState } from 'react';

/** Visually hidden polite live region fed by an announcer from createAnnouncer(). */
export default function Announcer({ announcer }) {
  const [text, setText] = useState('');
  useEffect(() => (announcer ? announcer.subscribe(setText) : undefined), [announcer]);
  return (
    <div
      aria-live="polite"
      aria-atomic="true"
      role="status"
      style={{
        position: 'absolute',
        width: 1,
        height: 1,
        overflow: 'hidden',
        clip: 'rect(0 0 0 0)',
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </div>
  );
}
