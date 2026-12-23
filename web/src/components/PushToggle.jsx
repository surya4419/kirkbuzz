import { useState } from 'react';
import { api } from '../api/client.js';

function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const supported = () =>
  typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;

/** Wicket notification toggle (Req 17.5-17.8). Fans only; admins see a note. */
export default function PushToggle({ role }) {
  const [status, setStatus] = useState('idle'); // idle | busy | on | denied | failed | unavailable
  if (role === 'admin') return <p className="text-ink-muted">Wicket notifications are available to fan accounts only.</p>;
  if (role !== 'fan') return null;
  if (!supported()) return <p className="text-ink-muted">This browser does not support notifications.</p>;

  async function enable() {
    setStatus('busy');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setStatus('denied');
        return;
      }
      const { publicKey } = await api('/push/public-key');
      const reg = await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
      const json = sub.toJSON();
      await api('/push/subscribe', { method: 'POST', body: { endpoint: json.endpoint, keys: json.keys } });
      setStatus('on');
    } catch {
      setStatus('failed');
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={enable}
        disabled={status === 'busy' || status === 'on'}
        className="rounded border border-accent px-3 py-2 font-medium"
      >
        {status === 'on' ? 'Wicket notifications on' : 'Notify me of wickets'}
      </button>
      <p role="status" className="mt-1 text-sm">
        {status === 'denied' && 'Notifications are blocked. Allow them in your browser settings to get wicket alerts.'}
        {status === 'failed' && 'Could not save your notification subscription. Please try again.'}
      </p>
    </div>
  );
}
