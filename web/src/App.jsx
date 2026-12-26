import { useEffect, useRef } from 'react';
import { Link, NavLink, useLocation, useRoutes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext.jsx';
import ThemeToggle from './components/ThemeToggle.jsx';
import routes from './routes.jsx';

const navClass = ({ isActive }) =>
  `inline-flex items-center justify-center whitespace-nowrap border-b-[3px] px-3 text-sm ${
    isActive ? 'border-header-ink font-bold' : 'border-transparent'
  }`;

function NavItem({ to, end, children }) {
  return (
    <li>
      <NavLink to={to} end={end} className={navClass}>
        {children}
      </NavLink>
    </li>
  );
}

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

  return (
    <div className="flex min-h-screen flex-col bg-bg text-ink">
      <a
        href="#main"
        onClick={skip}
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:p-2"
      >
        Skip to main content
      </a>
      <div className="on-header bg-header text-header-ink">
        <header className="mx-auto w-full max-w-3xl px-4 pt-2">
          <Link to="/" className="inline-flex items-center font-display text-2xl font-bold">
            Krikbuzz Live
          </Link>
        </header>
        <nav aria-label="Primary" className="mx-auto w-full max-w-3xl px-1">
          <ul className="flex items-stretch overflow-x-auto">
            <NavItem to="/" end>
              Matches
            </NavItem>
            {user ? (
              <>
                <NavItem to="/profile">Profile</NavItem>
                {isAdmin ? <NavItem to="/admin">Admin</NavItem> : null}
                <li className="ml-auto">
                  <button type="button" onClick={signOut} className="whitespace-nowrap px-3 text-sm">
                    Sign out
                  </button>
                </li>
              </>
            ) : (
              <>
                <NavItem to="/signin">Sign in</NavItem>
                <NavItem to="/signup">Sign up</NavItem>
              </>
            )}
          </ul>
        </nav>
      </div>
      <main id="main" tabIndex={-1} ref={mainRef} className="mx-auto w-full max-w-3xl flex-1 p-3 pb-24 sm:p-4 sm:pb-24">
        {element}
      </main>
     <footer className="border-t border-border bg-surface px-4 py-2 text-sm text-ink-muted">
        <div className="mx-auto max-w-3xl">
          <p>Krikbuzz Live. Simulated cricket, not real matches.</p>
          <Link to="/status" className="inline-flex items-center underline">
            Status
          </Link>
          {user ? null : (
            <div className="mt-2">
              <ThemeToggle name="theme-footer" />
            </div>
          )}
        </div>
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