// Shared secret-detection rules, used by scan-secrets.mjs and tests/docs.test.js.

// Test fixtures use obviously fake credentials, so generic-assignment style rules
// are not applied under these paths. Google keys, Mongo credentials, PEM keys and
// AWS keys are still checked everywhere.
const TEST_PATH = /(^|\/)(tests?|__tests__)\//i;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/i;
export const isTestPath = (p) => TEST_PATH.test(p) || TEST_FILE.test(p);

const PLACEHOLDER = /your[-_ ]|example|changeme|change-me|replace|placeholder|<[^>]*>|x{3,}|\*{3,}|\$\{|process\.env|dummy|sample|todo|fake|test[-_]?(secret|token|password|key)|^(password|secret|token)$/i;
export const isPlaceholder = (v) => PLACEHOLDER.test(v);

// strict: true => applied even in allow-listed test paths.
export const RULES = [
  { name: 'google-api-key', re: /AIza[0-9A-Za-z_-]{35}/g, strict: true },
  {
    name: 'mongodb-uri-with-credentials',
    re: /mongodb(?:\+srv)?:\/\/([^\s:@/'"`]+):([^\s@/'"`]+)@/g,
    strict: true,
    check: (m) => !isPlaceholder(m[1]) && !isPlaceholder(m[2]),
  },
  { name: 'pem-private-key', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g, strict: true },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, strict: true },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g },
  {
    name: 'redis-url-with-password',
    re: /rediss?:\/\/[^\s:@/'"`]*:([^\s@/'"`]+)@/g,
    check: (m) => !isPlaceholder(m[1]),
  },
  {
    name: 'vapid-private-key',
    re: /VAPID_PRIVATE_KEY\s*[:=]\s*["']?([A-Za-z0-9_-]{30,})["']?/g,
    check: (m) => !isPlaceholder(m[1]),
  },
  {
    name: 'generic-secret-assignment',
    re: /\b[\w.-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key)[\w-]*["']?\s*[:=]\s*(["'`])([^"'`\s]{8,})\1/gi,
    check: (m) => !isPlaceholder(m[2]),
  },
  {
    name: 'generic-secret-env-assignment',
    re: /^\s*[A-Z][A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*([^\s#'"`]{8,})\s*$/g,
    check: (m) => !isPlaceholder(m[1]),
  },
];

export function scanLine(line, path) {
  const hits = [];
  if (line.length > 5000) return hits;
  const test = isTestPath(path);
  for (const rule of RULES) {
    if (test && !rule.strict) continue;
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(line)) !== null) {
      if (!rule.check || rule.check(m)) hits.push(rule.name);
      if (m[0].length === 0) rule.re.lastIndex++;
    }
  }
  return [...new Set(hits)];
}
