// Closed set of Ask intents (Req 13.3, 13.4). Gemini may only pick a label from
// this union; playerId is never taken from Gemini text (the matcher resolves it).
import { z } from 'zod';

const inningsParam = z.union([z.literal(1), z.literal(2)]).optional();

export const IntentSchema = z.discriminatedUnion('intent', [
  z.object({ intent: z.literal('CURRENT_SCORE') }).strict(),
  z.object({ intent: z.literal('RUN_RATE') }).strict(),
  z.object({ intent: z.literal('LAST_WICKET') }).strict(),
  z.object({ intent: z.literal('TOP_SCORER'), innings: inningsParam }).strict(),
  z.object({ intent: z.literal('PLAYER_RUNS'), playerId: z.string().min(1) }).strict(),
  z.object({ intent: z.literal('PLAYER_WICKETS'), playerId: z.string().min(1) }).strict(),
  z.object({ intent: z.literal('BEST_BOWLER'), innings: inningsParam }).strict(),
  z.object({ intent: z.literal('BOUNDARY_COUNT'), type: z.enum(['four', 'six', 'both']) }).strict(),
  z.object({ intent: z.literal('EXTRAS_TOTAL') }).strict(),
  z.object({ intent: z.literal('LAST_OVER') }).strict(),
]);

export const INTENT_NAMES = Object.freeze([
  'CURRENT_SCORE',
  'RUN_RATE',
  'LAST_WICKET',
  'TOP_SCORER',
  'PLAYER_RUNS',
  'PLAYER_WICKETS',
  'BEST_BOWLER',
  'BOUNDARY_COUNT',
  'EXTRAS_TOTAL',
  'LAST_OVER',
]);

/** Returns the validated Intent or null (caller then refuses without querying). */
export function parseIntent(value) {
  const r = IntentSchema.safeParse(value);
  return r.success ? r.data : null;
}
