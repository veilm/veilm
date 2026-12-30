// Cloudflare Worker behind https://readme.0n2.org/random.webp
//
// Serves a random animation from this repository on every request. The choices are
// listed in img/random.json, so adding one only takes a push, not a deploy.
// GitHub's image proxy caches responses, hence the Cache-Control header.

const IMAGES = 'https://raw.githubusercontent.com/veilm/veilm/main/img/';
const FALLBACK = ['wormhole-glass'];

let last;   // best effort: avoids showing the same one twice in a row

const load = (file, seconds) =>
  fetch(IMAGES + file, { cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': seconds, '300-599': 0 } } });

export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== '/random.webp') return new Response('Not found\n', { status: 404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });

    let names = FALLBACK;
    try {
      const list = await load('random.json', 300);
      if (list.ok) names = await list.json();
    } catch { /* use the fallback */ }

    const fresh = names.filter(name => name !== last);
    const choices = fresh.length ? fresh : names;
    const name = last = choices[Math.floor(Math.random() * choices.length)];

    const image = await load(`${name}.webp`, 3600);
    if (!image.ok) return new Response('Image unavailable\n', { status: 502, headers: { 'Cache-Control': 'no-store' } });

    const headers = new Headers({
      'Content-Type': 'image/webp',
      'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
      'X-Animation': name,
    });
    const length = image.headers.get('Content-Length');
    if (length) headers.set('Content-Length', length);
    return new Response(request.method === 'HEAD' ? null : image.body, { headers });
  },
};
