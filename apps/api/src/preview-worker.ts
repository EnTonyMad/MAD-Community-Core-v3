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
async function readPublicRoster(env: PreviewEnvironment, forAvatar = false) {
  if (!env.DB) throw new Error('unavailable');
  const gate = await env.DB.prepare("SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'").first<{state: string}>();
  if (gate?.state !== 'open') throw new Error('unavailable');
  const { results } = await env.DB.prepare(`
    SELECT m.person_ref AS personRef, m.role_value AS role,
      (SELECT n.nickname FROM community_nickname_periods n
        WHERE n.person_ref=m.person_ref AND n.status='confirmed' AND n.end_status='open'
        ORDER BY n.confirmed_at DESC, n.nickname_period_id DESC LIMIT 1) AS nickname
      ${forAvatar ? `, (SELECT CASE WHEN COUNT(DISTINCT l.subject)=1 THEN MIN(l.subject) ELSE NULL END
        FROM community_external_account_links l WHERE l.person_ref=m.person_ref
          AND l.provider='steam' AND l.status='confirmed' AND l.valid_until IS NULL
          AND (l.valid_from IS NULL OR l.valid_from <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))) AS steamId` : ''}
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
  `).all<{ personRef: string; role: string; nickname: string | null; steamId?: string | null }>();
  return Promise.all(results.filter(row => row.nickname).map(async row => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mad-preview-roster:' + row.personRef));
    const profileRef = 'preview-' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    return { profileRef, nickname: row.nickname, role: row.role, ...(forAvatar ? { steamId: row.steamId } : {}) };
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


// Resolve only public profile images, never return account identifiers or upstream pages.
function steamAvatarUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.replace(/^http:\/\//i, 'https://'));
    if (url.username || url.password || url.port || url.search || url.hash || url.protocol !== 'https:'
      || !['avatars.steamstatic.com', 'avatars.akamai.steamstatic.com', 'avatars.cloudflare.steamstatic.com', 'avatars.fastly.steamstatic.com', 'steamcdn-a.akamaihd.net', 'cdn.akamai.steamstatic.com'].includes(url.hostname)
      || !/^\/(?:steamcommunity\/public\/images\/avatars\/[0-9a-f]{2}\/)?[0-9a-f]{40}(?:_full|_medium)?\.jpg$/i.test(url.pathname)) return null;
    return url;
  } catch { return null; }
}

export async function fetchSteamAvatar(steamId: string, fetcher: typeof fetch = fetch): Promise<Response | null> {
  if (!/^[0-9]{17}$/.test(steamId)) return null;
  const base = 'https://steamcommunity.com/profiles/' + steamId;
  for (const xml of [true, false]) {
    try {
      const profile = await fetcher(base + (xml ? '?xml=1' : ''), {
        redirect: 'error', signal: AbortSignal.timeout(4500), headers: { 'user-agent': 'MAD Community Core/1.0', accept: xml ? 'application/xml,text/xml,*/*' : 'text/html' },
      });
      if (!profile.ok) continue;
      const body = await profile.text();
      if (body.length > 1_500_000) continue;
      let candidate: string | undefined;
      if (xml) {
        const identity = body.match(/<steamID64>\s*(?:<!\[CDATA\[)?\s*([0-9]{17})\s*(?:\]\]>)?\s*<\/steamID64>/i)?.[1];
        if (identity !== steamId) continue;
        candidate = body.match(/<avatarFull>\s*(?:<!\[CDATA\[)?(https?:\/\/[^\s<\]]+)(?:\]\]>)?\s*<\/avatarFull>/i)?.[1];
      } else {
        // Steam's current public HTML profile includes the profile owner's numeric ID and social preview image.
        const identity = body.match(/g_rgProfileData\s*=\s*\{[^;]*?"steamid"\s*:\s*"([0-9]{17})"/i)?.[1];
        if (identity !== steamId) continue;
        for (const tag of body.match(/<meta\b[^>]*>/gi) ?? []) {
          if (/\bproperty\s*=\s*["']og:image["']/i.test(tag)) {
            candidate = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1];
            if (candidate) break;
          }
        }
      }
      const url = candidate && steamAvatarUrl(candidate);
      if (!url) continue;
      const response = await fetcher(url.href, { redirect: 'error', signal: AbortSignal.timeout(4500), headers: { accept: 'image/jpeg' } });
      if (!response.ok || !/^image\/jpeg\b/i.test(response.headers.get('content-type') ?? '')) continue;
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength < 4 || bytes.byteLength > 256_000 || new Uint8Array(bytes)[0] !== 255 || new Uint8Array(bytes)[1] !== 216) continue;
      return new Response(bytes, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=21600' } });
    } catch { /* Try the alternate public representation, then fall back to MAD. */ }
  }
  return null;
}

const legacyAvatarEndpoint = 'https://mad-community-core-dev.mad-community.workers.dev/api/avatars';
type AvatarLinks = Record<string, string>;

// Reuse the working MAD 2.2 collector. Only cache links for today's eligible D1 roster.
async function legacyAvatarLinks(cache: Cache | null, request: Request, eligibleIds: ReadonlySet<string>): Promise<AvatarLinks> {
  const key = new Request(new URL('/__avatar-cache-v3/legacy-links', request.url));
  const cached = await cache?.match(key).catch(() => undefined);
  if (cached) {
    try { return await cached.json<AvatarLinks>(); } catch { /* refresh */ }
  }
  try {
      const response = await fetch(legacyAvatarEndpoint, {
        redirect: 'error', signal: AbortSignal.timeout(12000), headers: { accept: 'application/json' },
      });
      if (!response.ok) return {};
      const body = await response.text();
      if (body.length > 128000) return {};
      const data: unknown = JSON.parse(body);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
      const links: AvatarLinks = {};
      for (const [steamId, raw] of Object.entries(data)) {
        if (!eligibleIds.has(steamId) || typeof raw !== 'string') continue;
        const url = steamAvatarUrl(raw);
        if (url) links[steamId] = url.href;
      }
      if (Object.keys(links).length) {
        await cache?.put(key, new Response(JSON.stringify(links), { headers: {
          'content-type': 'application/json', 'cache-control': 'public, max-age=21600',
        } })).catch(() => undefined);
      }
      return links;
  } catch { return {}; }
}

async function publicAvatarApi(request: Request, env: PreviewEnvironment, profileRef: string): Promise<Response> {
  try {
    // Check current publication eligibility and Steam binding before even reading cached bytes.
    const members = await readPublicRoster(env, true);
    const member = members.find(row => row.profileRef === profileRef);
    if (!member?.steamId || !/^[0-9]{17}$/.test(member.steamId)) return privateJson({ error: 'not_found' }, 404);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(profileRef + ':' + member.steamId));
    const key = new Request(new URL('/__avatar-cache-v3/' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join(''), request.url));
    const cache = await caches.open('mad-preview-avatars-v3').catch(() => null);
    const cached = await cache?.match(key).catch(() => undefined);
    if (cached) return cached;
    const eligible = new Set(members.flatMap(row => row.steamId && /^[0-9]{17}$/.test(row.steamId) ? [row.steamId] : []));
    const legacy = await legacyAvatarLinks(cache, request, eligible);
    const legacyUrl = legacy[member.steamId] && steamAvatarUrl(legacy[member.steamId]!);
    // Redirect to the public Steam image only; no Steam ID or raw roster data in the response.
    if (legacyUrl) {
      return new Response(null, { status: 302, headers: { location: legacyUrl.href } });
    }
    const avatar = await fetchSteamAvatar(member.steamId);
    const result = avatar ?? new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=600' } });
    await cache?.put(key, result.clone()).catch(() => undefined);
    return result;
  } catch { return privateJson({ error: 'unavailable' }, 503); }
}

async function fetchApi(request: Request, env: PreviewEnvironment): Promise<Response> {
  const path = new URL(request.url).pathname;
  const avatarRef = /^\/api\/roster\/avatars\/(preview-[0-9a-f]{64})$/.exec(path)?.[1];
  if (request.method === 'GET' && avatarRef) return publicAvatarApi(request, env, avatarRef);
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
