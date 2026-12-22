import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, configureClient } from '../api/client.js';

const KEY = 'krikbuzz.auth';
const AuthContext = createContext(null);

function load() {
  try {
    const raw = window.localStorage.getItem(KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v.token === 'string' ? v : { token: null, user: null };
  } catch {
    return { token: null, user: null };
  }
}

function save(value) {
  try {
    if (value.token) window.localStorage.setItem(KEY, JSON.stringify(value));
    else window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: keep the session in memory only */
  }
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(load);
  const tokenRef = useRef(session.token);
  tokenRef.current = session.token;

  const signOut = useCallback(() => {
    const empty = { token: null, user: null };
    save(empty);
    setSession(empty);
  }, []);

  useEffect(() => {
    configureClient({ getToken: () => tokenRef.current, unauthorized: signOut });
  }, [signOut]);
  configureClient({ getToken: () => tokenRef.current, unauthorized: signOut });

  const start = useCallback((data) => {
    const next = { token: data.token, user: data.user };
    save(next);
    setSession(next);
    return data.user;
  }, []);

  const signIn = useCallback(
    async (email, password) => start(await api('/auth/login', { method: 'POST', body: { email, password } })),
    [start],
  );
  const signUp = useCallback(
    async (email, password, displayName) => {
      const body = { email, password };
      if (displayName) body.displayName = displayName;
      return start(await api('/auth/signup', { method: 'POST', body }));
    },
    [start],
  );

  const value = useMemo(
    () => ({
      token: session.token,
      user: session.user,
      isAdmin: session.user?.role === 'admin',
      signIn,
      signUp,
      signOut,
    }),
    [session, signIn, signUp, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
