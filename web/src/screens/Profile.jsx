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
        <Link to="/signin" className="inline-flex items-center text-accent underline">
          Go to sign in
        </Link>
      </StateView>
    );
  }

  return (
    <section aria-labelledby="pf-h" className="space-y-3">
      <h1 id="pf-h" className="font-display text-2xl font-bold">
        Profile
      </h1>
      <dl className="card grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2">
        <dt className="text-ink-muted">Name</dt>
        <dd className="font-semibold">{user.name}</dd>
        <dt className="text-ink-muted">Email</dt>
        <dd className="break-all">{user.email}</dd>
        <dt className="text-ink-muted">Role</dt>
        <dd>{user.role}</dd>
      </dl>
      <div className="card">
        <ThemeToggle name="theme-profile" />
      </div>
      <div className="card">
        <PushToggle role={user.role} />
      </div>
      <button
        type="button"
        onClick={() => {
          signOut();
          navigate('/');
        }}
        className="w-full rounded-lg border border-wicket bg-surface px-3 font-semibold text-wicket"
      >
        Sign out
      </button>
    </section>
  );
}