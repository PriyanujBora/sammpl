/* samppl service worker: only here so the installed app can receive files
   and links from the phone's share sheet (manifest share_target). It caches
   nothing and never touches normal requests. */
const SHARE_CACHE = 'samppl-share';
const SHARE_KEY = '/__shared/file';

self.addEventListener('install', function (event) {
  self.skipWaiting();
  // Chrome 123+: send every GET straight to the network without waking this
  // worker, so it costs nothing on normal page loads.
  if (event.addRoutes) {
    event.waitUntil(event.addRoutes([{ condition: { requestMethod: 'GET' }, source: 'network' }]).catch(function () {}));
  }
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'POST') return;
  if (new URL(event.request.url).pathname !== '/share-target') return;
  event.respondWith(takeShare(event.request));
});

function go(path) {
  return Response.redirect(new URL(path, self.location.origin).href, 303);
}

async function takeShare(request) {
  try {
    const form = await request.formData();
    const file = form.getAll('audio').find(function (f) { return f && typeof f === 'object' && f.size > 0; });
    if (file) {
      const cache = await caches.open(SHARE_CACHE);
      await cache.put(SHARE_KEY, new Response(file, {
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name || '')
        }
      }));
      return go('/?shared=file');
    }
    // A link shared from the YouTube / SoundCloud app arrives as text or url.
    const link = [form.get('url'), form.get('text'), form.get('title')]
      .map(function (v) { return typeof v === 'string' ? v : ''; })
      .join(' ')
      .match(/https?:\/\/\S+/);
    if (link) return go('/?shared=link#u=' + encodeURIComponent(link[0].slice(0, 500)));
  } catch (err) { /* fall through */ }
  return go('/?shared=none');
}
