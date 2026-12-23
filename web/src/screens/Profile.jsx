import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext.jsx';
import StateView from '../components/StateView.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import PushToggle from '../components/PushToggle.jsx';

export default function Profile() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();

  if (!user) {
    return (
      <StateView kind="blocked" heading="Sign in to see your profile">
        <Link to="/signin" className="underline">
          Go to sign in
        </Link>
      </StateView>
    );
  }

  return (
    <section aria-labelledby="pf-h">
      <h1 id="pf-h" className="mb-3 font-display text-2xl font-bold">
        Profile
      </h1>
      <dl className="mb-4 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt className="text-ink-muted">Display name</dt>
        <dd>{user.displayName}</dd>
        <dt className="text-ink-muted">Email</dt>
        <dd>{user.email}</dd>
        <dt className="text-ink-muted">Role</dt>
        <dd>{user.role}</dd>
        <dt className="text-ink-muted">Points</dt>
        <dd>{user.points ?? 0}</dd>
      </dl>
      <div className="mb-4">
        <ThemeToggle name="theme-profile" />
      </div>
      <div className="mb-4">
        <PushToggle role={user.role} />
      </div>
      <button
        type="button"
        onClick={() => {
          signOut();
          navigate('/');
        }}
        className="rounded border border-accent px-3 py-2 font-medium"
      >
        Sign out
      </button>
    </section>
  );
}
