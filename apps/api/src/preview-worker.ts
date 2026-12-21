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
async function fetchApi(request: Request, env: PreviewEnvironment): Promise<Response> {
  if (new URL(request.url).pathname === '/api/preview/status' && request.method === 'GET') {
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
