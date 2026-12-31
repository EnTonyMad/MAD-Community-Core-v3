import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const RECOVERY_SOURCE_FILES = Object.freeze([
  '.github/workflows/historical-archive-once.yml',
  'apps/api/src/ops/d1-historical-archive-runner.ts',
  'apps/api/src/ops/legacy-snapshot-source-normalizer.ts',
  'apps/api/src/ops/legacy-target-crosswalk.ts',
  'apps/api/src/ops/owner-label-historical-admission.ts',
  'modules/community/src/persistence/d1-steam-readers.ts',
  'modules/matches/src/persistence/d1-historical-import-transaction.ts',
  'modules/matches/src/persistence/historical-import-repository.ts',
  'modules/matches/src/persistence/d1-match-statistics-contributions.ts',
  'modules/matches/src/persistence/statistics-contribution-repository.ts',
  'tools/d1-apply-0023-and-backfill-projections.mjs',
  'tools/approved-historical-alias-crosswalk.mjs',
  'tools/historical-identity-recovery-plan.mjs',
  'tools/mad22-historical-archive-once.mjs',
]);

export const TRUSTED_RUNNER_FILES = Object.freeze([
  'apps/api/src/ops/d1-historical-archive-runner.ts',
  'apps/api/src/ops/legacy-snapshot-source-normalizer.ts',
  'apps/api/src/ops/legacy-target-crosswalk.ts',
  'apps/api/src/ops/owner-label-historical-admission.ts',
  'modules/community/src/domain.ts',
  'modules/community/src/nickname-confirmation.ts',
  'modules/community/src/nickname-history.ts',
  'modules/community/src/persistence/d1-steam-readers.ts',
  'modules/community/src/persistence/d1-nickname-history.ts',
  'modules/community/src/roster-application.ts',
  'modules/integrations/src/collector.ts',
  'modules/matches/src/application.ts',
  'modules/matches/src/domain.ts',
  'modules/matches/src/persistence/d1-historical-import-position-reader.ts',
  'modules/matches/src/persistence/d1-historical-import-transaction.ts',
  'modules/matches/src/persistence/historical-import-repository.ts',
  'packages/contracts/src/matches-http.ts',
  'packages/contracts/src/roster-http.ts',
  'migrations/0002_matches_d1_core.sql',
  'migrations/0016_community_admin_controls.sql',
  'migrations/0017_community_lobby_invitations.sql',
  'migrations/0019_community_remediation_guards.sql',
  'migrations/0020_community_ag05_security_remediation.sql',
]);
export const TRUSTED_RUNNER_MANIFEST_BLOB = '370756c288d5f1c75df231d64aec90a345ca4a1e';

function gitBlobSha(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export async function verifyTrustedRunnerBundle(root) {
  try {
    const bundleRoot = join(root, 'tools/trusted-historical-runner');
    const manifestBytes = await readFile(join(bundleRoot, 'manifest.json'));
    if (gitBlobSha(manifestBytes) !== TRUSTED_RUNNER_MANIFEST_BLOB) return false;
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    if (manifest?.sourceCommit !== OPERATOR_PIN.headSha || !manifest.files || typeof manifest.files !== 'object') return false;
    const actualPaths = Object.keys(manifest.files).sort();
    if (actualPaths.length !== TRUSTED_RUNNER_FILES.length
      || actualPaths.some((path, index) => path !== [...TRUSTED_RUNNER_FILES].sort()[index])) return false;
    for (const path of TRUSTED_RUNNER_FILES) {
      const bytes = await readFile(join(bundleRoot, 'bundle', path));
      if (gitBlobSha(bytes) !== manifest.files[path]) return false;
    }
    const entry = await import(`${pathToFileURL(join(bundleRoot, 'entry.mjs')).href}?preflight=${Date.now()}`);
    return typeof entry.createD1HistoricalArchiveRunner === 'function'
      && typeof entry.D1HistoricalImportPositionReader === 'function'
      && typeof entry.createD1SteamCommunityReaders === 'function'
      && typeof entry.deriveTargetConfirmedCrosswalk === 'function'
      && typeof entry.projectPinnedLegacySnapshot === 'function'
      && typeof entry.createOwnerLabelHistoricalAdmissionPort === 'function';
  } catch { return false; }
}

const sha256 = value => createHash('sha256').update(value).digest('hex');
const GITHUB_API_ORIGIN = 'https://api.github.com';
const githubReadDiagnostics = [];

function pinnedEndpoint(urlText, pin = OPERATOR_PIN) {
  let url;
  try { url = new URL(urlText); } catch { return null; }
  if (url.origin !== GITHUB_API_ORIGIN || url.username || url.password || url.hash) return null;
  const pullPath = `/repos/${pin.repository}/pulls/${pin.pullRequest}`;
  if (url.pathname === pullPath && url.search === '') return 'pull_request';
  if (url.pathname !== `/repos/${pin.repository}/actions/runs`) return null;
  const entries = [...url.searchParams.entries()];
  if (entries.length !== 3 || url.searchParams.getAll('head_sha').length !== 1
    || url.searchParams.getAll('event').length !== 1 || url.searchParams.getAll('per_page').length !== 1
    || url.searchParams.get('head_sha') !== pin.headSha
    || url.searchParams.get('event') !== 'pull_request' || url.searchParams.get('per_page') !== '100') return null;
  return 'actions_runs';
}

function recordGitHubRead(endpoint, outcome, status) {
  const row = { endpoint, outcome };
  if (Number.isInteger(status) && status >= 100 && status <= 599) row.status = status;
  const previous = githubReadDiagnostics.findIndex(item => item.endpoint === endpoint);
  if (previous >= 0) githubReadDiagnostics[previous] = row;
  else githubReadDiagnostics.push(row);
}

function recordGitHubShape(endpoint, valid) {
  const previous = githubReadDiagnostics.findIndex(item => item.endpoint === endpoint);
  if (previous >= 0) {
    const status = githubReadDiagnostics[previous].status;
    githubReadDiagnostics[previous] = { endpoint, outcome: valid ? 'shape_valid' : 'shape_invalid',
      ...(Number.isInteger(status) ? { status } : {}) };
  }
}

export function getGitHubReadDiagnostics() {
  return Object.freeze(githubReadDiagnostics.map(row => Object.freeze({ ...row })));
}

/** Read only two pinned GitHub REST resources; never forward the ephemeral token elsewhere. */
export async function fetchPinnedGitHubJson(urlText, token = process.env.MAD22_GITHUB_READ_TOKEN, fetchImpl = globalThis.fetch, pin = OPERATOR_PIN) {
  const endpoint = pinnedEndpoint(urlText, pin);
  if (!endpoint) {
    recordGitHubRead('request', 'blocked_endpoint');
    return null;
  }
  if (typeof token !== 'string' || token.length === 0) {
    recordGitHubRead(endpoint, 'missing_token');
    return null;
  }
  try {
    const response = await fetchImpl(urlText, {
      redirect: 'error',
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response?.ok) {
      recordGitHubRead(endpoint, 'http_error', response?.status);
      return null;
    }
    let body;
    try { body = await response.json(); } catch {
      recordGitHubRead(endpoint, 'invalid_json', response.status);
      return null;
    }
    recordGitHubRead(endpoint, 'json_received', response.status);
    return body;
  } catch (error) {
    recordGitHubRead(endpoint, error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network_error');
    return null;
  }
}

/** Apply privacy suppression before linkage; participant Steam is only a consistency check. */
export function filterHistoricalParticipants(participants, roster, suppressions) {
  const suppressedKeys = new Set(suppressions.map(row => `${row.digestKind}:${row.subjectDigest}`));
  const isSuppressed = (kind, value) => typeof value === 'string' && value.length > 0
    && suppressedKeys.has(`${kind}:${sha256(value)}`);
  const rosterByMember = new Map(roster.filter(row => typeof row.member_id === 'string' && row.member_id.length > 0)
    .map(row => [row.member_id, row]));
  const safeParticipants = [];
  let suppressedCount = 0;
  let conflicts = 0;
  for (const participant of participants) {
    const memberId = typeof participant.member_id === 'string' ? participant.member_id : '';
    const rosterRow = memberId ? rosterByMember.get(memberId) : undefined;
    if (isSuppressed('legacy-source-id', memberId) || isSuppressed('steam-id64', participant.steam_id64)
      || isSuppressed('steam-id64', rosterRow?.steam_id64)) {
      suppressedCount += 1;
      continue;
    }
    if (participant.steam_id64 && rosterRow?.steam_id64 && participant.steam_id64 !== rosterRow.steam_id64) {
      conflicts += 1;
      continue;
    }
    safeParticipants.push(participant);
  }
  return Object.freeze({ safeParticipants, suppressedCount, conflicts });
}

export const OPERATOR_PIN = Object.freeze({
  repositoryId: 1484819914,
  repository: 'EnTonyMad/MAD-Community-Core-v3',
  ownerId: 171423972,
  ownerLogin: 'EnTonyMad',
  pullRequest: 44,
  baseRef: 'feat/mad-03-3-connected-matches',
  headRef: 'feat/mad-unified-application-a',
  headSha: '7804ec3430c6fa70a692e3a6bbe5bd9f72d4fbf9',
  sourceRepository: 'EnTonyMad/MAD-Community-Core',
  sourceCommit: '11fa8732999ce740c31ab9695f6e232713368242',
  sourcePath: 'snapshots/dev-d1/20261130T035922Z-46350353773/snapshot.json',
  sourceBlob: '9ca1b3f9a77a372cdb177a51ed4ce51be77ae3a5',
  sourceSize: 2170247,
  sourceSha256: '282763eb15429e99c5f8ffd5639515580b1ebe1c20c426dda54023f7dd7a512e',
  targetName: 'mad-30-data-isolated',
  targetId: '50d2ebda-2d58-4552-96c6-2dd7442fca1d',
});

// Dot fills this exact writer SHA after the recovery candidate is reviewed and CI-tested.
// Until then recovery dispatches fail closed; the legacy #44 pin above is not changed.
export const RECOVERY_OPERATOR_PIN = Object.freeze({
  repositoryId: OPERATOR_PIN.repositoryId,
  repository: OPERATOR_PIN.repository,
  ownerId: OPERATOR_PIN.ownerId,
  ownerLogin: OPERATOR_PIN.ownerLogin,
  pullRequest: 113,
  baseRef: 'main',
  headRef: 'fix/home-explicit-scope-and-private-refresh',
  headSha: '3c80a31e0abe148aac02303f6a065c7f250d9d82',
  // Dot fills this file-set commitment after the reviewed writer is integrated on main.
  // It is intentionally separate from the PR CI SHA so the main workflow never runs PR code.
  recoverySourceCommitment: '5a8799593c79aaf8d8383be3f6e2880017b60df963553003bd1508bb5c69db77',
  scopeCommitment: 'b6587e44af3b06e77709b18b587253972e693a886c7cc40bb3038a51bfe16a8c',
  targetId: OPERATOR_PIN.targetId,
});

export function isRecoveryPinReady(pin = RECOVERY_OPERATOR_PIN) {
  return typeof pin?.headSha === 'string' && /^[a-f0-9]{40}$/.test(pin.headSha)
    && typeof pin?.recoverySourceCommitment === 'string' && /^[a-f0-9]{64}$/.test(pin.recoverySourceCommitment)
    && Number.isSafeInteger(pin.pullRequest) && pin.pullRequest > 0;
}

export async function recoverySourceCommitment(root) {
  const entries = [];
  for (const path of RECOVERY_SOURCE_FILES) {
    const bytes = await readFile(join(root, path));
    entries.push([path, createHash('sha256').update(bytes).digest('hex')]);
  }
  return createHash('sha256').update(JSON.stringify(entries), 'utf8').digest('hex');
}

export async function verifyPinnedRecoverySources(root, pin = RECOVERY_OPERATOR_PIN) {
  try {
    return isRecoveryPinReady(pin) && await recoverySourceCommitment(root) === pin.recoverySourceCommitment;
  } catch { return false; }
}

export function hasValidPinnedSnapshotIntegrity(snapshot) {
  return snapshot?.format === 'mad-dev-d1-sanitized-match-snapshot-v1'
    && snapshot?.integrity?.table_allowlist_exact === true
    && snapshot.integrity.sqlite_integrity_check === 'ok'
    && snapshot.integrity.foreign_key_violations === 0;
}

export function isAuthorizedDispatchContext(context) {
  return context?.actorId === String(OPERATOR_PIN.ownerId)
    && context?.actor === OPERATOR_PIN.ownerLogin
    && context?.triggeringActor === OPERATOR_PIN.ownerLogin
    && context?.repositoryId === String(OPERATOR_PIN.repositoryId)
    && context?.repository === OPERATOR_PIN.repository
    && context?.ref === 'refs/heads/main';
}

export function isPinnedOpenDraftPullRequest(pr) {
  return pr?.number === OPERATOR_PIN.pullRequest && pr?.state === 'open' && pr?.draft === true
    && pr.base?.ref === OPERATOR_PIN.baseRef && pr.base?.repo?.id === OPERATOR_PIN.repositoryId
    && pr.base?.repo?.full_name === OPERATOR_PIN.repository
    && pr.head?.ref === OPERATOR_PIN.headRef && pr.head?.repo?.id === OPERATOR_PIN.repositoryId
    && pr.head?.repo?.full_name === OPERATOR_PIN.repository && pr.head?.sha === OPERATOR_PIN.headSha
    && Array.isArray(pr.labels) && pr.labels.some(label => label?.name === 'mad-historical-import-once');
}

export function isPinnedOpenDraftRecoveryPullRequest(pr, pin = RECOVERY_OPERATOR_PIN) {
  return isRecoveryPinReady(pin) && pr?.number === pin.pullRequest && pr?.state === 'open' && pr?.draft === true
    && pr.base?.ref === pin.baseRef && pr.base?.repo?.id === pin.repositoryId
    && pr.base?.repo?.full_name === pin.repository
    && pr.head?.ref === pin.headRef && pr.head?.repo?.id === pin.repositoryId
    && pr.head?.repo?.full_name === pin.repository && pr.head?.sha === pin.headSha
    && Array.isArray(pr.labels) && pr.labels.some(label => label?.name === 'mad-historical-import-once');
}

export async function fetchPinnedPullRequest(fetchJson = fetchPinnedGitHubJson) {
  try {
    const pr = await fetchJson(`https://api.github.com/repos/${OPERATOR_PIN.repository}/pulls/${OPERATOR_PIN.pullRequest}`);
    if (!pr) return null;
    const valid = isPinnedOpenDraftPullRequest(pr);
    recordGitHubShape('pull_request', valid);
    return valid ? pr : null;
  } catch { return null; }
}

export async function fetchPinnedRecoveryPullRequest(fetchJson = fetchPinnedGitHubJson, pin = RECOVERY_OPERATOR_PIN) {
  if (!isRecoveryPinReady(pin)) return null;
  try {
    const pr = await fetchJson(`https://api.github.com/repos/${pin.repository}/pulls/${pin.pullRequest}`,
      process.env.MAD22_GITHUB_READ_TOKEN, globalThis.fetch, pin);
    if (!pr) return null;
    const valid = isPinnedOpenDraftRecoveryPullRequest(pr, pin);
    recordGitHubShape('pull_request', valid);
    return valid ? pr : null;
  } catch { return null; }
}

export function createOwnerLabelEventFromVerifiedDispatch(context, pr) {
  if (!isAuthorizedDispatchContext(context) || !isPinnedOpenDraftPullRequest(pr)) return null;
  return Object.freeze({
    action: 'labeled',
    label: Object.freeze({ name: 'mad-historical-import-once' }),
    sender: Object.freeze({ id: OPERATOR_PIN.ownerId, login: OPERATOR_PIN.ownerLogin }),
    repository: Object.freeze({ id: OPERATOR_PIN.repositoryId, full_name: OPERATOR_PIN.repository }),
    pull_request: pr,
  });
}

export function createOwnerLabelRecoveryEventFromVerifiedDispatch(context, pr, pin = RECOVERY_OPERATOR_PIN) {
  if (!isAuthorizedRecoveryDispatchContext(context, pin) || !isPinnedOpenDraftRecoveryPullRequest(pr, pin)) return null;
  return Object.freeze({
    action: 'labeled', mode: 'historical-identity-recovery',
    label: Object.freeze({ name: 'mad-historical-import-once' }),
    sender: Object.freeze({ id: pin.ownerId, login: pin.ownerLogin }),
    repository: Object.freeze({ id: pin.repositoryId, full_name: pin.repository }),
    pull_request: pr,
  });
}

export async function hasSuccessfulPinnedCi(headSha = OPERATOR_PIN.headSha, fetchJson = fetchPinnedGitHubJson) {
  if (headSha !== OPERATOR_PIN.headSha) return false;
  try {
    const body = await fetchJson(`https://api.github.com/repos/${OPERATOR_PIN.repository}/actions/runs?head_sha=${headSha}&event=pull_request&per_page=100`);
    if (!body) return false;
    const valid = Array.isArray(body.workflow_runs) && body.workflow_runs.every(run => !!run && typeof run === 'object'
      && typeof run.name === 'string' && typeof run.head_sha === 'string'
      && typeof run.status === 'string' && typeof run.conclusion === 'string');
    recordGitHubShape('actions_runs', valid);
    if (!valid) return false;
    return body.workflow_runs.some(run => run.name === 'CI'
      && run.head_sha === headSha && run.status === 'completed' && run.conclusion === 'success');
  } catch { return false; }
}

export async function hasSuccessfulPinnedRecoveryCi(headSha = RECOVERY_OPERATOR_PIN.headSha,
  fetchJson = fetchPinnedGitHubJson, pin = RECOVERY_OPERATOR_PIN) {
  if (!isRecoveryPinReady(pin) || headSha !== pin.headSha) return false;
  try {
    const body = await fetchJson(`https://api.github.com/repos/${pin.repository}/actions/runs?head_sha=${headSha}&event=pull_request&per_page=100`,
      process.env.MAD22_GITHUB_READ_TOKEN, globalThis.fetch, pin);
    if (!body) return false;
    const valid = Array.isArray(body.workflow_runs) && body.workflow_runs.every(run => !!run && typeof run === 'object'
      && typeof run.name === 'string' && typeof run.head_sha === 'string'
      && typeof run.status === 'string' && typeof run.conclusion === 'string');
    recordGitHubShape('actions_runs', valid);
    if (!valid) return false;
    return body.workflow_runs.some(run => run.name === 'CI'
      && run.head_sha === headSha && run.status === 'completed' && run.conclusion === 'success');
  } catch { return false; }
}

export function isAuthorizedRecoveryDispatchContext(context, pin = RECOVERY_OPERATOR_PIN) {
  return isRecoveryPinReady(pin) && isAuthorizedDispatchContext(context)
    && typeof context?.workflowSha === 'string' && /^[a-f0-9]{40}$/.test(context.workflowSha);
}

export async function verifyRecoveryDispatchAndCi(context, readPullRequest = fetchPinnedRecoveryPullRequest,
  checkCi = hasSuccessfulPinnedRecoveryCi, pin = RECOVERY_OPERATOR_PIN) {
  if (!isAuthorizedRecoveryDispatchContext(context, pin)) return false;
  const pr = await readPullRequest(undefined, pin);
  return isPinnedOpenDraftRecoveryPullRequest(pr, pin) && await checkCi(pr.head.sha, undefined, pin);
}

export async function verifyPinnedSourceBytes(bytes, pin = OPERATOR_PIN) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const gitBlob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return bytes.length === pin.sourceSize && sha256 === pin.sourceSha256 && gitBlob === pin.sourceBlob;
}

/** Verifies trusted workflow context and independently re-reads the PR from GitHub's public API. */
export async function verifyDispatchAndCi(context, readPullRequest = fetchPinnedPullRequest, checkCi = hasSuccessfulPinnedCi) {
  if (!isAuthorizedDispatchContext(context)) return false;
  const pr = await readPullRequest();
  return isPinnedOpenDraftPullRequest(pr) && await checkCi(pr.head.sha);
}

const PREFLIGHT_CHECK_NAMES = Object.freeze([
  'dispatch_context', 'pinned_pr', 'exact_head_ci', 'trusted_bundle', 'recovery_source_commitment',
]);

export function formatPreflightChecks(checks) {
  return JSON.stringify(Object.fromEntries(PREFLIGHT_CHECK_NAMES.map(name => [name, checks[name] === true])));
}

const OPERATOR_STAGE_CODES = Object.freeze([
  'trusted_bundle', 'dispatch_context', 'public_pr_ci', 'snapshot_structure', 'cloudflare_target',
  'remote_binding', 'recovery_gate', 'suppression', 'canonical_crosswalk', 'receipts_preflight', 'admission',
  'import', 'receipt_readback', 'position_readback',
]);
const OPERATOR_CHECK_NAMES = Object.freeze([
  'dispatch_context_verified', 'pinned_pr_verified', 'exact_ci_verified', 'trusted_bundle_verified',
  'recovery_source_commitment_verified',
  'pinned_snapshot_verified', 'snapshot_structure_valid', 'cloudflare_target_verified',
  'remote_binding_initialized', 'recovery_gate_open', 'suppression_valid', 'canonical_crosswalk_valid',
  'receipts_preflight_valid', 'admission_verified', 'import_complete', 'receipt_readback_valid', 'position_readback_valid',
]);

export function formatHistoricalOperatorFailure(stage, checks) {
  const safeStage = OPERATOR_STAGE_CODES.includes(stage) ? stage : 'unknown';
  const safeChecks = Object.fromEntries(OPERATOR_CHECK_NAMES.map(name => [name, checks[name] === true]));
  return `historical_archive_operator=blocked stage=${safeStage} checks=${JSON.stringify(safeChecks)}`;
}

export function formatGitHubReadDiagnostics() {
  const allowedEndpoints = new Set(['pull_request', 'actions_runs', 'request']);
  const allowedOutcomes = new Set(['blocked_endpoint', 'missing_token', 'http_error', 'invalid_json', 'json_received',
    'timeout', 'network_error', 'shape_valid', 'shape_invalid']);
  return JSON.stringify(githubReadDiagnostics.filter(row => allowedEndpoints.has(row.endpoint)
    && allowedOutcomes.has(row.outcome)).map(row => ({ endpoint: row.endpoint, outcome: row.outcome,
      ...(Number.isInteger(row.status) ? { status: row.status } : {}) })));
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const context = {
    actorId: process.env.MAD22_CONTEXT_ACTOR_ID,
    actor: process.env.MAD22_CONTEXT_ACTOR,
    repositoryId: process.env.MAD22_CONTEXT_REPOSITORY_ID,
    repository: process.env.MAD22_CONTEXT_REPOSITORY,
    ref: process.env.MAD22_CONTEXT_REF,
    triggeringActor: process.env.MAD22_CONTEXT_TRIGGERING_ACTOR,
    workflowSha: process.env.MAD22_WORKFLOW_SHA,
  };
  const mode = process.env.MAD22_MODE ?? 'legacy-import';
  const recoveryMode = mode === 'recovery-dry-run' || mode === 'recovery-apply';
  const scopeOk = !recoveryMode || process.env.MAD22_RECOVERY_SCOPE_COMMITMENT === RECOVERY_OPERATOR_PIN.scopeCommitment;
  const planText = process.env.MAD22_RECOVERY_PLAN_DIGEST ?? '';
  const planOk = mode === 'recovery-apply' ? /^[a-f0-9]{64}$/.test(planText)
    : planText === '';
  const pr = recoveryMode ? await fetchPinnedRecoveryPullRequest() : await fetchPinnedPullRequest();
  const checks = {
    dispatch_context: recoveryMode ? isAuthorizedRecoveryDispatchContext(context) : isAuthorizedDispatchContext(context),
    pinned_pr: recoveryMode ? isPinnedOpenDraftRecoveryPullRequest(pr) : isPinnedOpenDraftPullRequest(pr),
    exact_head_ci: false,
    trusted_bundle: await verifyTrustedRunnerBundle(process.cwd()),
    recovery_source_commitment: !recoveryMode || await verifyPinnedRecoverySources(process.cwd()),
  };
  checks.exact_head_ci = recoveryMode
    ? await hasSuccessfulPinnedRecoveryCi(pr?.head?.sha)
    : await hasSuccessfulPinnedCi(OPERATOR_PIN.headSha);
  delete process.env.MAD22_GITHUB_READ_TOKEN;
  if (!['legacy-import', 'recovery-dry-run', 'recovery-apply'].includes(mode) || !scopeOk || !planOk
    || Object.values(checks).some(value => value !== true)) {
    process.stderr.write(`historical_archive_preflight_checks=${formatPreflightChecks(checks)} github_reads=${formatGitHubReadDiagnostics()}\n`);
    throw new Error('historical archive dispatch preflight failed');
  }
  if (process.env.GITHUB_OUTPUT) await (await import('node:fs/promises')).appendFile(process.env.GITHUB_OUTPUT, 'ready=true\n');
  process.stdout.write('owner_dispatch_pr_ci_source_bundle=verified\n');
}
