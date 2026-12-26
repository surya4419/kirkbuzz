import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, fieldErrors } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import Field from '../components/Field.jsx';

export default function SignUp() {
  const { signUp } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      await signUp(email, password, name.trim());
      navigate('/');
    } catch (err) {
      const fields = fieldErrors(err);
      setErrors(fields);
      if (err instanceof ApiError) {
        if (err.code === 'EMAIL_TAKEN') setErrors({ email: err.message });
        else if (Object.keys(fields).length === 0) setFormError(err.message);
      } else setFormError('Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="su-h" className="card mx-auto max-w-md">
      <h1 id="su-h" className="mb-3 font-display text-2xl font-bold">
        Sign up
      </h1>
      <form onSubmit={submit} noValidate>
        {formError ? (
          <p role="alert" className="mb-3 text-wicket">
            {formError}
          </p>
        ) : null}
        <Field id="email" label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.email} />
        <Field id="password" label="Password (8 to 72 characters)" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
        <Field id="name" label="Name (shown in chat and on the leaderboard)" type="text" autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} />
        <button type="submit" disabled={busy} className="btn-primary w-full disabled:opacity-60">
          {busy ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="mt-3 text-center">
        Already registered? <Link to="/signin" className="inline-flex items-center text-accent underline">Sign in</Link>
      </p>
    </section>
  );
}