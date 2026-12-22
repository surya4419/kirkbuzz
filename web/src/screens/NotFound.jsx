import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <main className="p-4">
      <h1 className="text-xl font-bold">Page not found</h1>
      <Link to="/" className="underline">Back to matches</Link>
    </main>
  );
}
