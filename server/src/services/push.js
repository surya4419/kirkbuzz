import * as webpushLib from 'web-push';
import { PushSub } from '../models/index.js';

export const SEND_TIMEOUT_MS = 4000;

const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('push send timed out'), { code: 'TIMEOUT' })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const DISMISSAL = { bowled: 'b', caught: 'c', lbw: 'lbw b', stumped: 'st b', hitwicket: 'hit wkt b', runout: 'run out' };

/**
 * Notification for a wicket ball: who is out, how, and the score after the ball. Every
 * figure comes from the stored ball. `tag` makes a new wicket alert replace the last one.
 */
export function wicketPayload(ball) {
  const s = ball?.score ?? {};
  const type = ball?.dismissal?.type ?? (typeof ball?.dismissal === 'string' ? ball.dismissal : null);
  const who = ball?.dismissal?.player ?? ball?.batter ?? 'A batter';
  const how = type === 'runout' ? 'run out' : type && ball?.bowler ? `${DISMISSAL[type] ?? type} ${ball.bowler}` : 'out';
  const score = s.runs != null ? `${s.runs}/${s.wickets} (${s.overs} ov)` : '';
  return {
    title: `Wicket! ${who} ${how}`,
    body: [score, ball?.commentary].filter(Boolean).join(' · ') || 'A wicket has fallen.',
    matchId: ball?.matchId ?? null,
    tag: `wicket-${ball?.matchId ?? 'match'}`,
  };
}

/** Mongoose-backed subscription store. */
export function createPushStore(Model = PushSub) {
  return {
    upsert: async ({ endpoint, keys, userId }) => {
      await Model.updateOne({ endpoint }, { $set: { keys, userId } }, { upsert: true });
    },
    list: async () => Model.find({}).lean(),
    removeFor: async (endpoint, userId) => {
      await Model.deleteOne({ endpoint, userId });
    },
    remove: async (endpoint) => {
      await Model.deleteOne({ endpoint });
    },
  };
}

/**
 * Push service. Disabled (enabled === false) unless all VAPID values are set.
 * `webpush` is injectable: { setVapidDetails, sendNotification }.
 */
export function createPushService({ config = {}, store = createPushStore(), webpush = webpushLib, timeoutMs = SEND_TIMEOUT_MS, log = console } = {}) {
  const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: subject } = config;
  const enabled = Boolean(pub && priv && subject);
  if (enabled) {
    try {
      webpush.setVapidDetails(subject, pub, priv);
    } catch (err) {
      log.warn?.('[push] disabled: invalid VAPID configuration');
      return disabledService();
    }
    log.log?.('[push] enabled');
  } else {
    log.log?.('[push] disabled: VAPID keys not configured');
  }
  if (!enabled) return disabledService();

  async function saveSubscription({ endpoint, keys, userId = null }) {
    await store.upsert({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, userId });
  }

  async function notifyWicket(ball) {
    const subs = await store.list();
    if (subs.length === 0) return;
    const payload = JSON.stringify(wicketPayload(ball));
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await withTimeout(
            Promise.resolve(webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload, { TTL: 60 })),
            timeoutMs,
          );
        } catch (err) {
          const status = err?.statusCode;
          if (status === 404 || status === 410) {
            try {
              await store.remove(sub.endpoint);
            } catch (e) {
              log.error?.('[push] remove failed:', e?.message ?? e);
            }
          } else {
            log.warn?.('[push] send failed:', status ?? err?.message ?? err);
          }
        }
      }),
    );
  }

  return {
    enabled: true,
    publicKey: pub,
    saveSubscription,
    removeSubscription: ({ endpoint, userId }) => store.removeFor?.(endpoint, String(userId)),
    notifyWicket,
    hooks: {
      afterBall({ matchId, record }) {
        if (!record?.wicket) return;
        notifyWicket({ ...record, matchId }).catch((err) => log.error?.('[push]', err?.message ?? err));
      },
    },
  };
}

function disabledService() {
  return {
    enabled: false,
    publicKey: null,
    saveSubscription: async () => {},
    removeSubscription: async () => {},
    notifyWicket: async () => {},
    hooks: {},
  };
}
