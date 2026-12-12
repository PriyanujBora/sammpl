/* samppl service worker: here so the installed app can receive files and
   links from the phone's share sheet (manifest share_target), and to serve
   a key you drag out of samppl (/dl/...: the page renders the WAV into the
   samppl-dl cache; Chrome downloads it from here when you drop it). It
   never touches normal requests. */
const DL_CACHE = 'samppl-dl';
const SHARE_CACHE = 'samppl-share';
const SHARE_KEY = '/__shared/file';

self.addEventListener('install', function (event) {
  self.skipWaiting();
  // Chrome 123+: send every GET straight to the network without waking this
  // worker, so it costs nothing on normal page loads.
  if (event.addRoutes) {
    event.waitUntil(event.addRoutes([
      { condition: { urlPattern: { pathname: '/dl/*' } }, source: 'fetch-event' },
      { condition: { requestMethod: 'GET' }, source: 'network' }
    ]).catch(function () {}));
  }
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  if (event.request.method === 'GET' && new URL(event.request.url).pathname.indexOf('/dl/') === 0) {
    event.respondWith(dragFile(event.request));
    return;
  }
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

// A dragged key: the page may still be rendering it, so wait up to 20 s.
async function dragFile(request) {
  const cache = await caches.open(DL_CACHE);
  for (let k = 0; k < 100; k++) {
    const hit = await cache.match(request.url);
    if (hit) return hit;
    await new Promise(function (r) { setTimeout(r, 200); });
  }
  return new Response('Not ready', { status: 404 });
}
