import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import StateView from './StateView.jsx';
import { MAX_CHAT, canSend, counterText, mergeChat } from './chatHelpers.js';

/**
 * Chat tab. `messages` is the merged list held by the parent (WS `chat` messages included);
 * `onMessages` merges history and own posts into it. Text is rendered as React text nodes only.
 */
export default function ChatTab({ matchId, messages, onMessages }) {
  const { user, token } = useAuth();
  const signedIn = Boolean(token && user);
  const [status, setStatus] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [rateLimit, setRateLimit] = useState(null);

  useEffect(() => {
    const ctl = new AbortController();
    setStatus('loading');
    api(`/matches/${encodeURIComponent(matchId)}/chat`, { signal: ctl.signal })
      .then((d) => {
        onMessages(Array.isArray(d?.messages) ? d.messages : []);
        setStatus('ready');
      })
      .catch((e) => {
        if (e?.name === 'AbortError') return;
        setStatus('error');
      });
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, attempt]);

  const submit = async (e) => {
    e.preventDefault();
    if (sending || !canSend(text)) return;
    setSending(true);
    setError(null);
    try {
      const d = await api(`/matches/${encodeURIComponent(matchId)}/chat`, { method: 'POST', body: { text: text.trim() } });
      if (d?.message) onMessages([d.message]);
      setText('');
      setRateLimit(null);
    } catch (err) {
      if (err?.code === 'RATE_LIMITED' || err?.status === 429) setRateLimit(Number(err.retryAfter));
      else if (err?.code === 'ABUSE' || err?.status === 422) setError('Your message was blocked by moderation.');
      else setError(err?.message ?? 'Could not send your message');
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <h2 className="card-title font-display font-bold">Chat</h2>
      {status === 'loading' && messages.length === 0 ? (
        <StateView kind="loading" heading="Loading chat…" />
      ) : status === 'error' && messages.length === 0 ? (
        <StateView kind="error" heading="Could not load chat" onRetry={() => setAttempt((n) => n + 1)} />
      ) : messages.length === 0 ? (
        <StateView kind="empty" heading="No messages yet" />
      ) : (
        <ul data-testid="chat-list" className="divide-y divide-border rounded-xl border border-border bg-surface">
          {messages.map((m) => (
            <li key={m.id} className="px-4 py-2">
              <span className="font-bold text-accent">{m.name}</span>: <span className="break-words">{m.text}</span>
            </li>
          ))}
        </ul>
      )}

      {!signedIn ? (
        <p className="mt-3">
          <Link to="/signin" className="inline-flex items-center text-accent underline">
            Sign in
          </Link>{' '}
          to chat.
        </p>
      ) : (
        <form onSubmit={submit} className="mt-3">
          {rateLimit !== null ? <StateView kind="rate-limited" retryAfter={rateLimit} /> : null}
          <label htmlFor="chat-input" className="block text-sm font-semibold">
            Message
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="chat-input"
              type="text"
              value={text}
              maxLength={MAX_CHAT}
              onChange={(e) => setText(e.target.value)}
              autoComplete="off"
              aria-describedby={error ? 'chat-count chat-error' : 'chat-count'}
              aria-invalid={error ? 'true' : undefined}
              className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-border bg-surface px-3"
            />
            <button type="submit" disabled={sending || !canSend(text)} className="btn-primary disabled:opacity-60">
              Send
            </button>
          </div>
          <p id="chat-count" data-testid="chat-count" className="text-sm text-ink-muted">
            {counterText(text)}
          </p>
          {error ? (
            <p id="chat-error" role="alert" className="mt-1 text-wicket">
              {error}
            </p>
          ) : null}
        </form>
      )}
    </div>
  );
}

export { mergeChat };