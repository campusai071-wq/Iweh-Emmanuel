import fs from 'node:fs';

const firestore = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const storage = fs.readFileSync(new URL('../storage.rules', import.meta.url), 'utf8');
const server = fs.readFileSync(new URL('../api/server.ts', import.meta.url), 'utf8');
const userService = fs.readFileSync(new URL('../src/services/userService.ts', import.meta.url), 'utf8');

const failures = [];
const assert = (condition, message) => { if (!condition) failures.push(message); };

assert(/match\s*\/\{document=\*\*\}\s*\{\s*allow\s+read,\s*write:\s*if\s+false\s*;/.test(firestore),
  'Firestore must retain the default-deny catch-all.');
assert(!/allow\s+(?:read,\s*write|write|create,\s*update,\s*delete):\s*if\s*true\s*;/.test(firestore),
  'Unrestricted public Firestore write permission detected.');
assert(/function\s+isAdmin\(\)[\s\S]*?email_verified\s*==\s*true/.test(firestore),
  'Firestore admin access must require a verified email claim.');
assert(/match\s+\/users\/\{userId\}[\s\S]*?affectedKeys\(\)\.hasOnly\(/.test(firestore)
  && !/affectedKeys\(\)\.hasOnly\(\[[^\]]*(?:scholarCredits|is_premium|daily_requests|daily_chats|referral_count|meritUsageCount|lifetime_calculations|lifetime_cbt_tests|lifetime_cgpa_calculations)/.test(firestore),
  'User-owned profile updates must not include entitlement or usage-counter fields.');
assert(/match\s+\/users\/\{userId\}[\s\S]*?allow\s+list:\s*if\s+isAdmin\(\)/.test(firestore),
  'User profile listing must be admin-only.');
for (const collection of ['cgpa_history', 'cbt_history', 'predictions', 'admission_outcomes', 'exam_sessions', 'user_files']) {
  assert(new RegExp(`match\\s+\\/${collection}\\/\\{`).test(firestore), `Missing explicit rules for ${collection}.`);
}
assert(/match\s+\/aloc_questions_vault\/\{[^}]+\}\s*\{\s*[\s\S]*?allow\s+read,\s*write:\s*if\s+false/.test(firestore),
  'ALOC question vault must deny direct client access.');
assert(/match\s+\/uploads\/\{userId\}\/\{allPaths=\*\*\}[\s\S]*?request\.auth\.uid\s*==\s*userId/.test(storage),
  'Storage uploads must be scoped to the authenticated UID.');
assert(/allow\s+delete:\s*if\s+request\.auth\s*!=\s*null\s*&&\s*request\.auth\.uid\s*==\s*userId/.test(storage),
  'Personal Storage uploads must allow owner-only deletion.');
assert(/resolvePdfTarget\(/.test(server) && /lookup:\s*\(/.test(server) && /MAX_EXTERNAL_PDF_BYTES/.test(server),
  'External PDF fetching must validate targets, redirects and response size.');
assert(/app\.post\("\/api\/users\/usage\/increment",\s*requireAuthenticatedUser/.test(server),
  'Usage counters must be incremented through authenticated server endpoints.');
assert(/app\.post\("\/api\/users\/quota\/consume-ai",\s*requireAuthenticatedUser/.test(server) && /app\.post\("\/api\/users\/quota\/consume-chat",\s*requireAuthenticatedUser/.test(server) && /app\.post\("\/api\/users\/quota\/complete-ai",\s*requireAuthenticatedUser/.test(server) && /app\.post\("\/api\/users\/quota\/refund-ai",\s*requireAuthenticatedUser/.test(server),
  'AI and chat quotas must be server-authoritative.');
assert(/app\.post\("\/api\/referrals\/track",\s*requireAuthenticatedUser/.test(server),
  'Referral rewards must be processed behind Firebase authentication.');
assert(/app\.post\("\/api\/send-calculation-email",\s*requireAuthenticatedUser/.test(server),
  'Calculation email endpoint must require authentication.');
assert(/match\s+\/subscribers\/\{email\}[\s\S]*?allow\s+update,\s*delete:\s*if\s+isAdmin\(\)/.test(firestore),
  'Subscribers collection must not allow unauthenticated updates.');
assert((firestore.match(/match\s+\/historical_research_documents\/\{documentId\}/g) || []).length === 1,
  'Historical research vault rule block must not be duplicated.');
assert(/match\s+\/userData\/\{docId\}[\s\S]*?isOwner\(userId\)\s*\|\|\s*isAdmin\(\)/.test(firestore),
  'User CGPA userData subcollection rule must exist for owner/admin.');
assert(/match\s+\/partners\/\{partnerId\}[\s\S]*?allow\s+create:\s*if\s+isAdmin\(\)\s*\|\|\s*isValidPartnerApplication/.test(firestore),
  'Partners create rule must allow admin creation while keeping public intake validation.');
assert(!/\?\s*[^:\n]+\s*:/.test(firestore.replace(/\/\/.*$/gm, '')),
  'Firestore rules must not contain JS ternary operators (invalid in Rules CEL v2).');
assert(/app\.get\("\/api\/diag\/health",\s*requireAdminAuth/.test(server),
  'Diagnostic health endpoint must require admin auth.');
assert(/app\.post\("\/api\/stats\/track"/.test(server),
  'Traffic and daily calculation stats must be tracked via server endpoint.');
assert(/app\.post\("\/api\/calculations\/global"/.test(server),
  'Global calculation logs must be written via server endpoint.');
assert(/app\.post\("\/api\/ads\/activate",\s*requireAuthenticatedUser/.test(server),
  'Ad campaign activation must require authenticated server verification.');
assert(/trackReferral\s*=\s*async[\s\S]*?fetch\('\/api\/referrals\/track'/.test(userService),
  'Referral rewards must not be written directly by the browser.');
assert(!/updateDoc\(userRef,\s*\{\s*meritUsageCount/.test(userService),
  'Merit usage must not be updated directly from the client.');

if (failures.length) {
  console.error('CampusAI security invariant check FAILED:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('CampusAI security invariant check passed.');
