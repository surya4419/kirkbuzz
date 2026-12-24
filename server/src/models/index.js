import mongoose from 'mongoose';

const { Schema } = mongoose;

/** Register once so repeated imports (tests, watch mode) do not throw. */
function define(name, collection, definition, options = {}) {
  if (mongoose.models[name]) return mongoose.models[name];
  const schema = new Schema(definition, {
    collection,
    versionKey: false,
    autoIndex: false, // indexes are created explicitly by models/indexes.js
    ...options,
  });
  return mongoose.model(name, schema);
}

export const User = define('User', 'users', {
  email: { type: String, required: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  name: { type: String, required: true },
  role: { type: String, enum: ['fan', 'admin'], default: 'fan' },
  createdAt: { type: Date, default: Date.now },
});

export const Match = define('Match', 'matches', {
  _id: { type: String },
  teamA: { type: String, required: true },
  teamB: { type: String, required: true },
  status: { type: String, default: 'live' },
  currentCycle: { type: Number, default: 1 },
  lastSeq: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
});

export const Player = define('Player', 'players', {
  _id: { type: String },
  matchId: { type: String, required: true },
  team: { type: String, required: true },
  name: { type: String, required: true },
  kind: { type: String, enum: ['batter', 'wicketkeeper', 'bowler'], required: true },
  order: { type: Number, required: true },
});

export const Ball = define('Ball', 'balls', {
  matchId: { type: String, required: true },
  seq: { type: Number, required: true },
  cycle: Number,
  innings: Number,
  over: Number,
  ball: Number,
  delivery: Number,
  legal: Boolean,
  batterId: String,
  nonStrikerId: String,
  bowlerId: String,
  batter: String, // display name
  nonStriker: String,
  bowler: String,
  runs: Number,
  extras: Number,
  extraType: { type: String, default: null },
  totalRuns: Number,
  wicket: Boolean,
  dismissal: { type: Schema.Types.Mixed, default: null },
  score: {
    _id: false,
    runs: Number,
    wickets: Number,
    overs: String,
    runRate: Number,
    target: { type: Number, default: null },
  },
  commentary: String,
  commentarySource: String, // 'ai' | 'template'
  commentaryOrigin: String, // 'library' | 'gemini' | 'template'
  aiCommentary: { type: String, default: null }, // optional detailed line from Groq, added after the ball
  timestamp: String, // ISO 8601 UTC
  createdAt: { type: Date, default: Date.now },
});

export const Prediction = define('Prediction', 'predictions', {
  userId: { type: Schema.Types.Mixed, required: true },
  matchId: { type: String, required: true },
  cycle: { type: Number, required: true, default: 1 },
  innings: { type: Number, required: true },
  over: { type: Number, required: true },
  bucket: { type: String, required: true },
  points: { type: Number, default: null }, // null until the over is scored
  actualRuns: { type: Number, default: null },
  void: { type: Boolean, default: false }, // the over was never bowled
  createdAt: { type: Date, default: Date.now },
});

export const Chat = define('Chat', 'chats', {
  matchId: { type: String, required: true },
  userId: { type: Schema.Types.Mixed, required: true },
  name: { type: String, required: true },
  text: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});

export const Commentary = define('Commentary', 'commentary', {
  key: { type: String, required: true },
  lines: [String],
  source: { type: String, default: 'library' },
});

export const AiUsage = define('AiUsage', 'aiUsage', {
  _id: { type: String },
  count: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now },
});

export const PushSub = define('PushSub', 'pushSubs', {
  endpoint: { type: String, required: true },
  keys: { _id: false, p256dh: String, auth: String },
  userId: { type: Schema.Types.Mixed, default: null },
  createdAt: { type: Date, default: Date.now },
});

/** The nine collection names, in the order used for seeding checks. */
export const COLLECTION_NAMES = [
  'users',
  'matches',
  'players',
  'balls',
  'predictions',
  'chats',
  'commentary',
  'aiUsage',
  'pushSubs',
];
