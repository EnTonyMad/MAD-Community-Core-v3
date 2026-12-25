import type { RosterImportAuthorizationPort, RosterImportTarget } from './d1-roster-import-writer.ts';

const repository = 'EnTonyMad/MAD-Community-Core-v3';
const ownerUserId = 171423972;
const databaseName = 'mad-30-data-isolated';
const databaseId = '50d2ebda-2d58-4552-96c6-2dd7442fca1d';
const expectedRef = 'feat/mad-unified-application-a';
const expectedWorkflowPath = '.github/workflows/roster-bootstrap-operator.yml';
const expectedEnvironmentName = 'mad-30-preview';
const grantLifetimeMs = 5 * 60_000;

type BootstrapContext = Readonly<{
  planDigest: string;
  ownerDocumentDigest: string;
  sourceSnapshotDigest: string;
  targetObservationDigest: string;
}>;

export type TrustedRosterBootstrapGrantPolicy = Readonly<{
  grantId: string;
  scope: 'current-roster-write';
  runId: number;
  ref: string;
  sha: string;
  workflowPath: string;
  environmentName: string;
  sourceRef: string;
  candidateCount: number;
  accessRevision: string;
  target: RosterImportTarget;
  bootstrapContext: BootstrapContext;
  expiresAt: string;
}>;

/**
 * This source must be backed by a private, trusted operator grant store. Its
 * contents are not request input, GitHub actor identity, or a caller boolean.
 * consume() must atomically make the grant unusable for a second authorization.
 */
export type TrustedRosterBootstrapGrantSource = Readonly<{
  find(input: Readonly<{
    target: RosterImportTarget;
    sourceRef: string;
    candidateCount: number;
    bootstrapContext: BootstrapContext;
    runId: number;
    ref: string;
    sha: string;
    environmentName: string;
  }>): Promise<TrustedRosterBootstrapGrantPolicy | null>;
  consume(grantId: string): Promise<boolean>;
}>;

export type GitHubApprovalApi = Readonly<{
  getRun(runId: number): Promise<unknown>;
  getApprovals(runId: number): Promise<unknown>;
}>;

/** Read-only GitHub API reader. The supplied token stays in the closure and is never logged. */
export function createGitHubActionsApprovalApi(
  token: string,
  fetcher: typeof fetch = fetch,
): GitHubApprovalApi {
  const get = async (path: string): Promise<unknown> => {
    if (!token.trim()) throw new Error('GitHub read authorization is unavailable.');
    const response = await fetcher(`https://api.github.com/repos/${repository}${path}`, {
      method: 'GET', cache: 'no-store',
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
    });
    if (!response.ok) throw new Error('GitHub approval evidence unavailable.');
    return response.json() as Promise<unknown>;
  };
  return Object.freeze({
    getRun: runId => Number.isSafeInteger(runId) && runId > 0
      ? get(`/actions/runs/${runId}`) : Promise.reject(new Error('GitHub run identifier is invalid.')),
    getApprovals: runId => Number.isSafeInteger(runId) && runId > 0
      ? get(`/actions/runs/${runId}/approvals`) : Promise.reject(new Error('GitHub run identifier is invalid.')),
  });
}

export type GitHubRosterBootstrapAuthorizationConfig = Readonly<{
  runId: number;
  ref: string;
  sha: string;
  workflowPath: string;
  environmentName: string;
  grants: TrustedRosterBootstrapGrantSource;
  github: GitHubApprovalApi;
  now?: () => number;
}>;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function validInstant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(Date.parse(value)).toISOString() === value;
}

function exactTarget(target: RosterImportTarget): boolean {
  return target.bindingName === 'DB' && target.databaseName === databaseName
    && target.databaseId === databaseId && target.isolated === true;
}

function exactPolicy(policy: TrustedRosterBootstrapGrantPolicy, request: Parameters<RosterImportAuthorizationPort['authorize']>[0], config: GitHubRosterBootstrapAuthorizationConfig, now: number): boolean {
  const context = request.bootstrapContext;
  return !!context && policy.grantId.trim().length > 0
    && policy.scope === 'current-roster-write'
    && policy.runId === config.runId && policy.ref === config.ref && policy.sha === config.sha
    && policy.workflowPath === config.workflowPath && policy.environmentName === config.environmentName
    && policy.sourceRef === request.sourceRef && policy.candidateCount === request.candidateCount
    && policy.accessRevision === request.accessRevision && !!policy.accessRevision
    && exactTarget(policy.target) && exactTarget(request.target)
    && policy.target.bindingName === request.target.bindingName
    && policy.target.databaseName === request.target.databaseName && policy.target.databaseId === request.target.databaseId
    && policy.bootstrapContext.planDigest === context.planDigest
    && policy.bootstrapContext.ownerDocumentDigest === context.ownerDocumentDigest
    && policy.bootstrapContext.sourceSnapshotDigest === context.sourceSnapshotDigest
    && policy.bootstrapContext.targetObservationDigest === context.targetObservationDigest
    && validDigest(context.planDigest) && validDigest(context.ownerDocumentDigest)
    && validDigest(context.sourceSnapshotDigest) && validDigest(context.targetObservationDigest)
    && validInstant(policy.expiresAt) && Date.parse(policy.expiresAt) > now
    && Date.parse(policy.expiresAt) - now <= grantLifetimeMs;
}

function hasOwnerEnvironmentApproval(value: unknown, expectedEnvironment: string): boolean {
  if (!Array.isArray(value)) return false;
  const ownerReviews = value.filter(item => object(item) && object(item.user) && item.user.id === ownerUserId);
  if (ownerReviews.length !== 1) return false;
  const review = ownerReviews[0] as Record<string, unknown>;
  if (review.state !== 'approved' || !Array.isArray(review.environments)) return false;
  const environments = review.environments.filter(item => object(item) && item.name === expectedEnvironment);
  if (environments.length !== 1) return false;
  const environment = environments[0] as Record<string, unknown>;
  if (!Array.isArray(environment.reviewers)) return false;
  const ownerReviewerRows = environment.reviewers.filter(item => object(item) && object(item.reviewer)
    && item.reviewer.id === ownerUserId);
  return ownerReviewerRows.length === 1 && (ownerReviewerRows[0] as Record<string, unknown>).state === 'approved';
}

function exactTrustedRun(value: unknown, config: GitHubRosterBootstrapAuthorizationConfig): boolean {
  if (!object(value) || value.id !== config.runId || value.event !== 'workflow_dispatch'
    || value.status !== 'in_progress' || value.head_branch !== config.ref || value.head_sha !== config.sha
    || value.path !== `${config.workflowPath}@refs/heads/${config.ref}`) return false;
  const headRepository = value.head_repository;
  return object(headRepository) && headRepository.full_name === repository;
}

/**
 * A non-PR, manually dispatched run may receive current-roster-write only after
 * GitHub's run approval API confirms the immutable owner ID for this exact run,
 * while a separate trusted private policy binds target, digests, scope and TTL.
 * Without both sources this port denies without exposing details or writing D1.
 */
export function createGitHubRosterBootstrapAuthorizationPort(
  config: GitHubRosterBootstrapAuthorizationConfig,
): RosterImportAuthorizationPort {
  return Object.freeze({
    async authorize(request) {
      try {
        if (!Number.isSafeInteger(config.runId) || config.runId <= 0 || !config.ref || !/^[a-f0-9]{40}$/.test(config.sha)
          || config.ref !== expectedRef || config.workflowPath !== expectedWorkflowPath
          || config.environmentName !== expectedEnvironmentName
          || !exactTarget(request.target) || !request.bootstrapContext
          || !Number.isSafeInteger(request.candidateCount) || request.candidateCount <= 0 || !request.sourceRef.trim()
          || !request.accessRevision
          || !validDigest(request.bootstrapContext.planDigest) || !validDigest(request.bootstrapContext.ownerDocumentDigest)
          || !validDigest(request.bootstrapContext.sourceSnapshotDigest) || !validDigest(request.bootstrapContext.targetObservationDigest)) {
          return { allowed: false };
        }
        const now = (config.now ?? Date.now)();
        const lookup = { target: request.target, sourceRef: request.sourceRef, candidateCount: request.candidateCount,
          accessRevision: request.accessRevision, bootstrapContext: request.bootstrapContext,
          runId: config.runId, ref: config.ref, sha: config.sha,
          environmentName: config.environmentName };
        const policy = await config.grants.find(lookup);
        if (!policy || !exactPolicy(policy, request, config, now)) return { allowed: false };
        const [run, approvals] = await Promise.all([
          config.github.getRun(config.runId), config.github.getApprovals(config.runId),
        ]);
        if (!exactTrustedRun(run, config) || !hasOwnerEnvironmentApproval(approvals, config.environmentName)) return { allowed: false };
        if (!exactPolicy(policy, request, config, (config.now ?? Date.now)())) return { allowed: false };
        const consumed = await config.grants.consume(policy.grantId);
        if (!consumed) return { allowed: false };
        return Object.freeze({ allowed: true as const, scope: 'current-roster-write' as const,
          sourceRef: request.sourceRef, databaseName, databaseId, accessRevision: policy.accessRevision,
          expiresAt: policy.expiresAt, actorRef: `github-user:${ownerUserId}`, bootstrapContext: policy.bootstrapContext });
      } catch {
        return { allowed: false };
      }
    },
  });
}
