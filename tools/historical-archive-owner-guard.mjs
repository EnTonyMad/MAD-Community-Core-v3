import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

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
  sourceSha256: '282763eb15429e99c5f8ffd5639515580b1ebe1c20c426dda54023f7dd7a512e',
  targetName: 'mad-30-data-isolated',
  targetId: '50d2ebda-2d58-4552-96c6-2dd7442fca1d',
});

export function isAuthorizedLabelEvent(event) {
  const pr = event?.pull_request;
  return event?.action === 'labeled' && event?.label?.name === 'mad-historical-import-once'
    && event?.sender?.id === OPERATOR_PIN.ownerId && event.sender.login === OPERATOR_PIN.ownerLogin
    && event?.repository?.id === OPERATOR_PIN.repositoryId && event.repository.full_name === OPERATOR_PIN.repository
    && pr?.number === OPERATOR_PIN.pullRequest && pr.state === 'open' && pr.draft === true
    && pr.base?.ref === OPERATOR_PIN.baseRef && pr.base.repo?.id === OPERATOR_PIN.repositoryId
    && pr.base.repo.full_name === OPERATOR_PIN.repository
    && pr.head?.ref === OPERATOR_PIN.headRef && pr.head.repo?.id === OPERATOR_PIN.repositoryId
    && pr.head.repo.full_name === OPERATOR_PIN.repository && pr.head.sha === OPERATOR_PIN.headSha;
}

export async function hasSuccessfulPinnedCi(headSha = OPERATOR_PIN.headSha) {
  if (headSha !== OPERATOR_PIN.headSha) return false;
  try {
    const response = await fetch(`https://api.github.com/repos/${OPERATOR_PIN.repository}/actions/runs?head_sha=${headSha}&event=pull_request&per_page=100`, {
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return Array.isArray(body.workflow_runs) && body.workflow_runs.some(run => run.name === 'CI'
      && run.head_sha === headSha && run.status === 'completed' && run.conclusion === 'success');
  } catch { return false; }
}

export async function verifyPinnedSourceBytes(bytes) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const gitBlob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return sha256 === OPERATOR_PIN.sourceSha256 && gitBlob === OPERATOR_PIN.sourceBlob;
}

/** Reads only GitHub's trusted event payload. It does not accept action inputs or grant fields. */
export async function verifyCurrentEventAndCi(eventPath) {
  if (!eventPath) return false;
  let event;
  try { event = JSON.parse(await readFile(eventPath, 'utf8')); } catch { return false; }
  return isAuthorizedLabelEvent(event) && await hasSuccessfulPinnedCi(event.pull_request.head.sha);
}

export async function verifyPinnedSourceAtGitHub() {
  try {
    const url = `https://raw.githubusercontent.com/${OPERATOR_PIN.sourceRepository}/${OPERATOR_PIN.sourceCommit}/${OPERATOR_PIN.sourcePath}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return false;
    return verifyPinnedSourceBytes(Buffer.from(await response.arrayBuffer()));
  } catch { return false; }
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const valid = await verifyCurrentEventAndCi(process.env.GITHUB_EVENT_PATH)
    && await verifyPinnedSourceAtGitHub();
  if (!valid) throw new Error('historical archive owner-event preflight failed');
  if (process.env.GITHUB_OUTPUT) await (await import('node:fs/promises')).appendFile(process.env.GITHUB_OUTPUT, 'ready=true\n');
  process.stdout.write('owner_event_ci_source=verified\n');
}
