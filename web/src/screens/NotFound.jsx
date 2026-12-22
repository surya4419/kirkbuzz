import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <section aria-labelledby="nf-h">
      <h1 id="nf-h" className="font-display text-2xl font-bold">
        Page not found
      </h1>
      <p className="my-2 text-ink-muted">That page does not exist.</p>
      <Link to="/" className="inline-block rounded border border-accent px-3 py-2 font-medium underline">
        Back to matches
      </Link>
    </section>
  );
}
