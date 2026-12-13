const headers = {
  'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  'content-type': 'text/plain; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'x-mad-preview-state': 'bootstrap-placeholder',
  'x-robots-tag': 'noindex, nofollow, noarchive',
};

export default {
  fetch(request: Request): Response {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers });
    }
    return new Response(request.method === 'HEAD' ? null : 'MAD Preview bootstrap placeholder; not ready', { status: 503, headers });
  },
} satisfies ExportedHandler;
