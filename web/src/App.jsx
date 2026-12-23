import { useEffect, useRef } from 'react';
import { Link, NavLink, useLocation, useRoutes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext.jsx';
import ThemeToggle from './components/ThemeToggle.jsx';
import routes from './routes.jsx';

function Shell() {
  const element = useRoutes(routes);
  const { user, isAdmin, signOut } = useAuth();
  const mainRef = useRef(null);
  const { pathname } = useLocation();
  const first = useRef(true);

  // Move focus to main on route change (not on first load) so keyboard users land on new content.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    mainRef.current?.focus();
  }, [pathname]);

  const skip = (e) => {
    e.preventDefault();
    mainRef.current?.focus();
  };
  const link = ({ isActive }) => `px-2 py-1 underline-offset-4 ${isActive ? 'font-bold underline' : ''}`;

  return (
    <div className="flex min-h-screen flex-col bg-bg text-ink">
      <a
        href="#main"
        onClick={skip}
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:p-2"
      >
        Skip to main content
      </a>
      <header className="border-b border-border bg-surface p-3">
        <Link to="/" className="font-display text-2xl font-bold">
          Krikbuzz Live
        </Link>
      </header>
      <nav aria-label="Primary" className="border-b border-border p-2">
        <ul className="flex flex-wrap items-center gap-2">
          <li>
            <NavLink to="/" end className={link}>
              Matches
            </NavLink>
          </li>
          {user ? (
            <>
              <li>
                <NavLink to="/profile" className={link}>
                  Profile
                </NavLink>
              </li>
              {isAdmin ? (
                <li>
                  <NavLink to="/admin" className={link}>
                    Admin
                  </NavLink>
                </li>
              ) : null}
              <li>
                <button type="button" onClick={signOut} className="px-2 py-1 underline">
                  Sign out
                </button>
              </li>
            </>
          ) : (
            <>
              <li>
                <NavLink to="/signin" className={link}>
                  Sign in
                </NavLink>
              </li>
              <li>
                <NavLink to="/signup" className={link}>
                  Sign up
                </NavLink>
              </li>
            </>
          )}
        </ul>
      </nav>
      <main id="main" tabIndex={-1} ref={mainRef} className="mx-auto w-full max-w-3xl flex-1 p-4">
        {element}
      </main>
      <footer className="border-t border-border p-3 text-ink-muted">
        <p>Krikbuzz Live. Simulated cricket, not real matches.</p>
        <p className="mt-2">
          <Link to="/status" className="inline-block min-h-[44px] min-w-[44px] py-2 underline">
            Status
          </Link>
        </p>
        {user ? null : (
          <div className="mt-2">
            <ThemeToggle name="theme-footer" />
          </div>
        )}
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Shell />
    </AuthProvider>
  );
}
