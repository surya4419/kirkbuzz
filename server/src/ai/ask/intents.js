// Closed set of Ask intents (spec section 10b). Gemini may only pick a label from
// this union; playerId is never taken from Gemini text (a squad lookup resolves it).
import { z } from 'zod';

const inningsParam = z.union([z.literal(1), z.literal(2)]).optional();
const boundaryType = z.enum(['four', 'six', 'both']);
const player = z.string().min(1);

export const IntentSchema = z.discriminatedUnion('intent', [
  z.object({ intent: z.literal('CURRENT_SCORE') }).strict(),
  z.object({ intent: z.literal('RUN_RATE') }).strict(),
  z.object({ intent: z.literal('REQUIRED_RATE') }).strict(),
  z.object({ intent: z.literal('LAST_WICKET') }).strict(),
  z.object({ intent: z.literal('TOP_SCORER'), innings: inningsParam }).strict(),
  z.object({ intent: z.literal('PLAYER_RUNS'), playerId: player }).strict(),
  z.object({ intent: z.literal('PLAYER_BOUNDARIES'), playerId: player, type: boundaryType }).strict(),
  z.object({ intent: z.literal('PLAYER_WICKETS'), playerId: player }).strict(),
  z.object({ intent: z.literal('BOWLER_FIGURES'), playerId: player }).strict(),
  z.object({ intent: z.literal('BEST_BOWLER'), innings: inningsParam }).strict(),
  z.object({ intent: z.literal('BOUNDARY_COUNT'), type: boundaryType }).strict(),
  z.object({ intent: z.literal('EXTRAS_TOTAL') }).strict(),
  z.object({ intent: z.literal('LAST_OVER') }).strict(),
  z.object({ intent: z.literal('PARTNERSHIP') }).strict(),
]);

export const INTENT_NAMES = Object.freeze([
  'CURRENT_SCORE',
  'RUN_RATE',
  'REQUIRED_RATE',
  'LAST_WICKET',
  'TOP_SCORER',
  'PLAYER_RUNS',
  'PLAYER_BOUNDARIES',
  'PLAYER_WICKETS',
  'BOWLER_FIGURES',
  'BEST_BOWLER',
  'BOUNDARY_COUNT',
  'EXTRAS_TOTAL',
  'LAST_OVER',
  'PARTNERSHIP',
]);

/** Intents that need a player; the question must name one from the squads. */
export const PLAYER_INTENTS = Object.freeze(['PLAYER_RUNS', 'PLAYER_BOUNDARIES', 'PLAYER_WICKETS', 'BOWLER_FIGURES']);

/** Returns the validated Intent or null (caller then refuses without querying). */
export function parseIntent(value) {
  const r = IntentSchema.safeParse(value);
  return r.success ? r.data : null;
}
