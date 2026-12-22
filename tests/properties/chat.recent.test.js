import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import express from 'express';
import { createChatService, CHAT_HISTORY } from '../../server/src/services/chat.js';
import { chatRouter } from '../../server/src/routes/chat.js';
import { createDataAdapters } from '../../server/src/index.js';

const MATCHES = ['m1', 'm2', 'm3'];
const T0 = 1_700_000_000_000;

// Rows are inserted in creation order: createdAt is non-decreasing (ties allowed), _id increases.
const rowsArb = fc
  .array(
    fc.record({
      matchId: fc.constantFrom(...MATCHES),
      delta: fc.integer({ min: 0, max: 3 }),
      text: fc.string({ minLength: 1, maxLength: 10 }),
      displayName: fc.string({ minLength: 1, maxLength: 8 }),
    }),
    { maxLength: 160 },
  )
  .map((items) => {
    let t = T0;
    return items.map((it, i) => {
      t += it.delta * 1000;
      return {
        _id: `id${String(i).padStart(5, '0')}`,
        matchId: it.matchId,
        userId: `secret-user-${i}`,
        displayName: it.displayName,
        text: it.text,
        createdAt: new Date(t),
      };
    });
  });

/** Minimal Mongoose-like chat model: find(filter).sort({createdAt,_id: -1}).limit(n).lean(). */
function fakeChatModel(rows) {
  return {
    find(filter) {
      let out = rows.filter((r) => r.matchId === filter.matchId);
      const q = {
        sort(spec) {
          out = [...out].sort((a, b) => {
            for (const k of Object.keys(spec)) {
              const av = a[k] instanceof Date ? a[k].getTime() : a[k];
              const bv = b[k] instanceof Date ? b[k].getTime() : b[k];
              if (av !== bv) return (av < bv ? -1 : 1) * spec[k];
            }
            return 0;
          });
          return q;
        },
        limit(n) {
          out = out.slice(0, n);
          return q;
        },
        lean: async () => out.map((r) => ({ ...r })),
      };
      return q;
    },
  };
}

const makeService = (rows) => {
  const adapters = createDataAdapters({ ChatModel: fakeChatModel(rows) });
  return createChatService({ chats: adapters.chats, users: { findById: async () => null }, broadcastMessage: () => {} });
};

const expectedFor = (rows, matchId) => rows.filter((r) => r.matchId === matchId).slice(-CHAT_HISTORY);

describe('recent chat query properties', () => {
  // Feature: krikbuzz-live, Property 27: Recent chat query
  // **Validates: Requirements 11.13**
  it('Property 27: Recent chat query - last 50 of that match only, ascending, public fields only', async () => {
    await fc.assert(
      fc.asyncProperty(rowsArb, fc.constantFrom(...MATCHES), async (rows, matchId) => {
        const list = await makeService(rows).list(matchId);
        const expected = expectedFor(rows, matchId);

        expect(list.length).toBe(Math.min(CHAT_HISTORY, rows.filter((r) => r.matchId === matchId).length));
        expect(list.map((m) => m.id)).toEqual(expected.map((r) => r._id));
        // ascending creation order
        for (let i = 1; i < list.length; i++) expect(list[i - 1].createdAt <= list[i].createdAt).toBe(true);
        // other matches excluded
        const ownIds = new Set(rows.filter((r) => r.matchId === matchId).map((r) => r._id));
        for (const m of list) expect(ownIds.has(m.id)).toBe(true);
        // public fields only
        for (const m of list) expect(Object.keys(m).sort()).toEqual(['createdAt', 'displayName', 'id', 'text']);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: krikbuzz-live, Property 27: Recent chat query
  // **Validates: Requirements 11.13**
  it('Property 27: Recent chat query - GET /api/matches/:id/chat returns the same list', async () => {
    const results = [];
    await fc.assert(
      fc.asyncProperty(rowsArb, fc.constantFrom(...MATCHES), async (rows, matchId) => {
        const app = express();
        const api = express.Router();
        api.use(chatRouter({ chat: makeService(rows), users: { findById: async () => null }, secret: () => 's' }));
        app.use('/api', api);
        const server = await new Promise((resolve) => {
          const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
          const res = await fetch(`http://127.0.0.1:${server.address().port}/api/matches/${matchId}/chat`);
          const body = await res.json();
          results.push(res.status);
          expect(res.status).toBe(200);
          expect(body.messages.map((m) => m.id)).toEqual(expectedFor(rows, matchId).map((r) => r._id));
          for (const m of body.messages) expect(Object.keys(m).sort()).toEqual(['createdAt', 'displayName', 'id', 'text']);
        } finally {
          await new Promise((r) => server.close(r));
        }
      }),
      { numRuns: 25 },
    );
    expect(results.length).toBeGreaterThan(0);
  });
});
