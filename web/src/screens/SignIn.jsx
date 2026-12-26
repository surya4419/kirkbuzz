import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, fieldErrors } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import Field from '../components/Field.jsx';
import StateView from '../components/StateView.jsx';
import { retrySeconds } from '../components/stateKind.js';

export default function SignIn() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [rateLimit, setRateLimit] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setFormError(null);
    setRateLimit(null);
    try {
      await signIn(email, password);
      navigate('/');
    } catch (err) {
      setErrors(fieldErrors(err));
      if (err instanceof ApiError && (err.status === 429 || err.code === 'RATE_LIMITED')) {
        setRateLimit(retrySeconds(err.retryAfter) ?? 0);
      } else if (err instanceof ApiError) setFormError(err.message);
      else setFormError('Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="si-h" className="card mx-auto max-w-md">
      <h1 id="si-h" className="mb-3 font-display text-2xl font-bold">
        Sign in
      </h1>
      <form onSubmit={submit} noValidate>
        {rateLimit !== null ? (
          <div className="mb-3">
            <StateView kind="rate-limited" retryAfter={rateLimit || undefined} />
          </div>
        ) : null}
        {formError ? (
          <p role="alert" className="mb-3 text-wicket">
            {formError}
          </p>
        ) : null}
        <Field id="email" label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.email} />
        <Field id="password" label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
        <button type="submit" disabled={busy} className="btn-primary w-full disabled:opacity-60">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="mt-3 text-center">
        No account? <Link to="/signup" className="inline-flex items-center text-accent underline">Sign up</Link>
      </p>
    </section>
  );
}