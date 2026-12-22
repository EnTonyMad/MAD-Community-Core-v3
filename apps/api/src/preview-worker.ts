interface PreviewEnvironment { ASSETS: Fetcher; DB?: D1Database }

function privateJson(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
    pragma: 'no-cache', expires: '0', 'x-content-type-options': 'nosniff',
  } });
}

const robots = 'User-agent: *\nDisallow: /\n';
const crawlerPolicy = 'noindex, nofollow, noarchive';

// Owner-approved public Preview roster: only active display fields, not Steam IDs,
// internal person references, source evidence, or either account's credentials.
async function readPublicRoster(env: PreviewEnvironment) {
  if (!env.DB) throw new Error('unavailable');
  const gate = await env.DB.prepare("SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'").first<{state: string}>();
  if (gate?.state !== 'open') throw new Error('unavailable');
  const { results } = await env.DB.prepare(`
    SELECT m.person_ref AS personRef, m.role_value AS role,
      (SELECT n.nickname FROM community_nickname_periods n
        WHERE n.person_ref=m.person_ref AND n.status='confirmed' AND n.end_status='open'
        ORDER BY n.confirmed_at DESC, n.nickname_period_id DESC LIMIT 1) AS nickname
    FROM community_roster_members m
    WHERE m.membership_status='active' AND m.identity_status='confirmed'
      AND m.role_status='confirmed'
      AND NOT EXISTS (SELECT 1 FROM community_processing_restrictions r
        WHERE r.subject_ref=m.person_ref AND r.status='active'
          AND r.scope IN ('public_display','external_publication','all_non_essential'))
      AND EXISTS (SELECT 1 FROM community_recovery_gate g WHERE g.gate_id='primary' AND g.state='open')
    ORDER BY CASE m.role_value WHEN 'MAD DAD' THEN 0 WHEN 'President' THEN 1
      WHEN 'Vice-President' THEN 2 WHEN 'Main Warden' THEN 3 WHEN 'Warden' THEN 4
      WHEN 'Ancient' THEN 5 WHEN 'Legend' THEN 6 ELSE 7 END, nickname COLLATE NOCASE
  `).all<{ personRef: string; role: string; nickname: string | null }>();
  return Promise.all(results.filter(row => row.nickname).map(async row => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mad-preview-roster:' + row.personRef));
    const profileRef = 'preview-' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    return { profileRef, nickname: row.nickname, role: row.role };
  }));
}

async function publicRosterApi(path: string, env: PreviewEnvironment): Promise<Response> {
  try {
    const items = await readPublicRoster(env);
    const projectionContext = crypto.randomUUID();
    if (path === '/api/roster') return privateJson({ projectionContext, items }, 200);
    const profileRef = path.slice('/api/roster/profiles/'.length);
    const member = items.find(item => item.profileRef === profileRef);
    if (!member) return privateJson({ error: 'not_found' }, 404);
    return privateJson({ projectionContext, nickname: member.nickname, role: member.role }, 200);
  } catch {
    return privateJson({ error: 'unavailable' }, 503);
  }
}

async function fetchApi(request: Request, env: PreviewEnvironment): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && (path === '/api/roster' || /^\/api\/roster\/profiles\/preview-[0-9a-f]{64}$/.test(path))) return publicRosterApi(path, env);
  if (path === '/api/preview/status' && request.method === 'GET') {
    try {
      if (!env.DB) throw new Error('unavailable');
      await env.DB.prepare('SELECT 1').first();
      return privateJson({ status: 'ready', preview: 'mad-30-preview' }, 200);
    } catch {
      return privateJson({ status: 'unavailable', preview: 'mad-30-preview' }, 503);
    }
  }
  return privateJson({ error: 'unavailable' }, 503);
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
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return withPreviewHeaders(await fetchApi(request, env));

  if (url.pathname === '/') url.pathname = '/public-preview.html';
  return withPreviewHeaders(await env.ASSETS.fetch(new Request(url, request)));
}

export default {
  fetch(request: Request, env: PreviewEnvironment): Promise<Response> {
    return fetchPublicPreview(request, env);
  },
} satisfies ExportedHandler<PreviewEnvironment>;
