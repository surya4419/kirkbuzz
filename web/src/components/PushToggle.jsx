import { useEffect, useState } from 'react';
import { api } from '../api/client.js';

function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const supported = () =>
  typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;

// iPhone and iPad only allow web push for an app added to the Home Screen.
const isIos = () => typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent);
const standalone = () =>
  typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);

/** Wicket notifications on / off for this browser (signed-in fans and admins). */
export default function PushToggle({ role }) {
  // checking | off | busy | on | denied | failed | unavailable
  const [status, setStatus] = useState('checking');

  useEffect(() => {
    if (!supported()) return;
    let live = true;
    (async () => {
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (live) setStatus(sub && Notification.permission === 'granted' ? 'on' : Notification.permission === 'denied' ? 'denied' : 'off');
      } catch {
        if (live) setStatus('off');
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (role !== 'fan' && role !== 'admin') return null;
  if (!supported()) {
    return (
      <p className="text-ink-muted">
        {isIos() && !standalone()
          ? 'To get wicket alerts on iPhone, tap Share, then "Add to Home Screen", and open the app from there.'
          : 'This browser does not support notifications.'}
      </p>
    );
  }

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
    } catch (err) {
      setStatus(err?.code === 'PUSH_DISABLED' ? 'unavailable' : 'failed');
    }
  }

  async function disable() {
    setStatus('busy');
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api('/push/subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {});
        await sub.unsubscribe();
      }
      setStatus('off');
    } catch {
      setStatus('failed');
    }
  }

  const on = status === 'on';
  return (
    <div>
      <button
        type="button"
        onClick={on ? disable : enable}
        aria-pressed={on}
        disabled={status === 'busy' || status === 'checking' || status === 'denied'}
        className="rounded-lg border border-accent px-4 py-2 font-semibold text-accent disabled:opacity-60"
      >
        {on ? 'Wicket alerts on: turn off' : 'Notify me of wickets'}
      </button>
      <p role="status" className="mt-1 text-sm">
        {on && 'You will get a notification for every wicket, even with this tab closed.'}
        {status === 'denied' && 'Notifications are blocked. Allow them in your browser settings to get wicket alerts.'}
        {status === 'failed' && 'Could not change your notification setting. Please try again.'}
        {status === 'unavailable' && 'Wicket alerts are not switched on for this site yet.'}
      </p>
    </div>
  );
}