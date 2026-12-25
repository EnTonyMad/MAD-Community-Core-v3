import { fetchPublicPreview } from '../../../apps/api/src/preview-worker.ts';

const cursor = process.argv[2] || null;
const response = await fetchPublicPreview(new Request(`https://preview.invalid/api/matches?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), {
  ASSETS: { async fetch() { return new Response('', { status: 404 }); } },
});
process.stdout.write(JSON.stringify({ status: response.status, body: await response.json() }));
