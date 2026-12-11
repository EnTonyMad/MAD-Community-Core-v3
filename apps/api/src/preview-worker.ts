import { Hono } from 'hono';
import { MatchReadApplication, type MatchReadContext, type MatchReadField } from '../../../modules/matches/src/application.ts';
import { CommunityLifeFreshnessFence } from '../../../modules/community/src/community-life-freshness.ts';
import { composeCommunityLifeReadApplication, type CommunityLifeArea } from '../../../modules/community/src/community-life-application.ts';
import { createSyntheticCommunityLifeContent } from '../../../modules/community/src/community-life-synthetic-content.ts';
import { createCommunityLifeReadHttpAdapter } from './community-life-read-adapter.ts';
import { createMatchReadHttpAdapter } from './matches-read-adapter.ts';
import { previewMatchReadRepository } from './preview-fixtures.ts';

interface PreviewEnvironment { ASSETS: Fetcher }

const previewGuest = Object.freeze({ principalId: 'public-preview-guest', sessionId: 'public-preview-session' });
const previewRevision = 'mad-30-preview-public-v1';
const publicMatchFields: readonly MatchReadField[] = Object.freeze([
  'result', 'completeness', 'map', 'composition', 'matchDate', 'matchFormat', 'teamDisplayNames', 'score',
]);
const isPreviewGuest = (context: MatchReadContext) =>
  context.principalId === previewGuest.principalId && context.sessionId === previewGuest.sessionId;
const resolvePreviewGuest = async (_request: Request): Promise<MatchReadContext> => previewGuest;

const matches = new MatchReadApplication({
  async authorizeList(context) { return isPreviewGuest(context) ? { allowed: true, accessRevision: previewRevision, fields: publicMatchFields } : { allowed: false, accessRevision: previewRevision }; },
  async authorizeCard(context, matchId) { return isPreviewGuest(context) && matchId.startsWith('preview-match-') ? { allowed: true, accessRevision: previewRevision, fields: publicMatchFields } : { allowed: false, accessRevision: previewRevision }; },
}, previewMatchReadRepository);

const communityFields: Readonly<Record<CommunityLifeArea, readonly string[]>> = Object.freeze({
  chronicle: ['date', 'event', 'description'],
  calendar: ['date', 'title', 'description', 'time'],
  assembly: ['title', 'summary', 'discussion'],
  lobby: [],
});
const communityLife = composeCommunityLifeReadApplication({
  access: {
    async authorize(context, area) {
      const fields = communityFields[area];
      return isPreviewGuest(context) && fields
        ? { allowed: true, accessRevision: previewRevision, fields }
        : { allowed: false, accessRevision: previewRevision };
    },
  },
  content: createSyntheticCommunityLifeContent(),
  freshness: new CommunityLifeFreshnessFence(),
});

const api = new Hono();
api.onError(() => privateJson({ error: 'internal_error' }, 500));
api.notFound(() => privateJson({ error: 'not_found' }, 404));
api.get('/api/preview/status', context => context.json({ status: 'ok', preview: 'mad-30-preview', data: 'synthetic-only' }, 200, {
  'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  pragma: 'no-cache', expires: '0', 'x-content-type-options': 'nosniff',
}));
api.route('/api', createMatchReadHttpAdapter(matches, resolvePreviewGuest));
api.route('/api', createCommunityLifeReadHttpAdapter(communityLife, resolvePreviewGuest));

function privateJson(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
    pragma: 'no-cache', expires: '0', 'x-content-type-options': 'nosniff',
  } });
}

const robots = 'User-agent: *\nDisallow: /\n';
const crawlerPolicy = 'noindex, nofollow, noarchive';
// Application projection context is process-stable. This non-secret marker keeps the immutable public fixture consistent across isolates.
const publicProjectionContext = '00000000-0000-4000-8000-000000000001';

async function fetchApi(request: Request): Promise<Response> {
  const response = await api.fetch(request);
  const path = new URL(request.url).pathname;
  if (response.status !== 200 || request.method !== 'GET'
    || !(path === '/api/matches' || /^\/api\/matches\/preview-match-[12]$/.test(path))) return response;
  const body = await response.json() as Record<string, unknown>;
  body.projectionContext = publicProjectionContext;
  return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
}

function withPreviewHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('x-robots-tag', crawlerPolicy);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('cache-control', 'private, no-store, no-cache, max-age=0, must-revalidate');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function fetchPublicPreview(request: Request, env: PreviewEnvironment): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') return withPreviewHeaders(privateJson({ error: 'method_not_allowed' }, 405));
  if (url.pathname === '/robots.txt') return withPreviewHeaders(new Response(request.method === 'HEAD' ? null : robots, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return withPreviewHeaders(await fetchApi(request));

  if (url.pathname === '/') url.pathname = '/public-preview.html';
  return withPreviewHeaders(await env.ASSETS.fetch(new Request(url, request)));
}

export default {
  fetch(request: Request, env: PreviewEnvironment): Promise<Response> {
    return fetchPublicPreview(request, env);
  },
} satisfies ExportedHandler<PreviewEnvironment>;
