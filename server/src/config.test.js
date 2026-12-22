import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { validateConfig, parseBallInterval, REQUIRED_VARS } from './config.js';

const presentValue = fc.stringMatching(/^[A-Za-z0-9:/@._-]{1,30}$/);

// For each required variable: 'present', 'absent' or 'empty'.
const stateMap = fc.record(
  Object.fromEntries(REQUIRED_VARS.map((n) => [n, fc.constantFrom('present', 'absent', 'empty')])),
);

describe('config', () => {
  it('Property 35: Startup configuration validation - reports exactly the missing or empty required names', () => {
    // Feature: krikbuzz-live, Property 35: Startup configuration validation
    // **Validates: Requirements 1.6**
    fc.assert(
      fc.property(stateMap, fc.array(presentValue, { minLength: 4, maxLength: 4 }), (states, values) => {
        const env = {};
        const expectedMissing = [];
        REQUIRED_VARS.forEach((name, i) => {
          if (states[name] === 'present') env[name] = values[i];
          else if (states[name] === 'empty') {
            env[name] = '';
            expectedMissing.push(name);
          } else expectedMissing.push(name);
        });

        const result = validateConfig(env);
        if (expectedMissing.length === 0) {
          expect(result.ok).toBe(true);
          for (const name of REQUIRED_VARS) expect(result.config[name]).toBe(env[name]);
        } else {
          expect(result.ok).toBe(false);
          expect([...result.missing].sort()).toEqual([...expectedMissing].sort());
        }
      }),
      { numRuns: 100 },
    );
  });

  it('Property 35: parseBallInterval keeps integers 500..3000 and otherwise gives 2500 with a warning', () => {
    // Feature: krikbuzz-live, Property 35: Startup configuration validation
    // **Validates: Requirements 1.6**
    fc.assert(
      fc.property(fc.integer({ min: 500, max: 3000 }), (n) => {
        expect(parseBallInterval(String(n))).toEqual({ value: n });
      }),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: -100000, max: 499 }), fc.integer({ min: 3001, max: 1000000 })),
        (n) => {
          const r = parseBallInterval(String(n));
          expect(r.value).toBe(2500);
          expect(r.warning).toBeTypeOf('string');
        },
      ),
      { numRuns: 100 },
    );
  });
});
