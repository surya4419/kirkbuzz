// Pure scoring helpers for over predictions (Requirement 9.7).

export const BUCKETS = Object.freeze(['0-5', '6-10', '11+']);
export const BUCKET_LOW = '0-5';
export const BUCKET_MID = '6-10';
export const BUCKET_HIGH = '11+';

export const POINTS_EXACT = 10;
export const POINTS_ADJACENT = 3;

export function bucketOf(runs) {
  if (runs <= 5) return BUCKET_LOW;
  if (runs <= 10) return BUCKET_MID;
  return BUCKET_HIGH;
}

// Sum of runs plus extras of every delivery in the over, wides and no-balls included.
export function overRuns(deliveries) {
  let sum = 0;
  for (const d of deliveries) {
    sum += typeof d.totalRuns === 'number' ? d.totalRuns : (d.runs || 0) + (d.extras || 0);
  }
  return sum;
}

export function scoreOver(predictedBucket, runs) {
  const actual = BUCKETS.indexOf(bucketOf(runs));
  const predicted = BUCKETS.indexOf(predictedBucket);
  if (predicted === -1) return 0;
  const dist = Math.abs(actual - predicted);
  if (dist === 0) return POINTS_EXACT;
  if (dist === 1) return POINTS_ADJACENT;
  return 0;
}
