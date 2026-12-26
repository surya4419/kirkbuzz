import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <section aria-labelledby="nf-h" className="card">
      <h1 id="nf-h" className="font-display text-2xl font-bold">
        Page not found
      </h1>
      <p className="my-2 text-ink-muted">That page does not exist.</p>
      <Link to="/" className="btn-primary inline-flex items-center">
        Back to matches
      </Link>
    </section>
  );
}