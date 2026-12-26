// Cloudflare Worker: serves the Chess Autopilot update site from static assets.
// Assets come from dist/site (updates.xml, chess-bot-<ver>.crx, install-*.reg), produced by release/release.mjs.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      const feedUrl = new URL('/updates.xml', url).toString();
      const res = await env.ASSETS.fetch(new Request(feedUrl, { method: 'GET' }));
      const xml = res.ok ? await res.text() : '';
      // anchor to <updatecheck> — the XML declaration's version='1.0' would match a bare regex
      const step = (xml.match(/<updatecheck[^>]*>/) || [''])[0];
      const version = (step.match(/version='([^']+)'/) || [])[1] || null;
      const crx = (step.match(/codebase='([^']+)'/) || [])[1] || null;
      return new Response(landing(version, crx), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }

    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    if (res.status === 200 && url.pathname.endsWith('.xml')) {
      headers.set('content-type', 'text/xml; charset=utf-8');
      headers.set('cache-control', 'no-cache');
    } else if (res.status === 200 && url.pathname.endsWith('.crx')) {
      headers.set('content-type', 'application/x-chrome-extension');
      headers.set('cache-control', 'public, max-age=300');
    } else if (res.status === 200 && url.pathname.endsWith('.reg')) {
      headers.set('content-type', 'application/octet-stream');
      headers.set('content-disposition', `attachment; filename="${url.pathname.split('/').pop()}"`);
      headers.set('cache-control', 'no-cache');
    }
    return new Response(res.body, { status: res.status, headers });
  },
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function landing(version, crx) {
  const v = version ? esc(version) : null;
  const file = crx ? esc(crx.split('/').pop()) : '';
  const dl = crx ? `<a class="dl" href="${esc(crx)}">${file}</a>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Chess Autopilot — update feed</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f17;color:#e7edf6;
       font:14px/1.5 "Inter","Segoe UI",system-ui,sans-serif}
  main{width:min(460px,92vw);padding:26px 28px;border-radius:16px;border:1px solid rgba(148,163,184,.18);
       background:linear-gradient(160deg,rgba(17,23,36,.96),rgba(9,13,21,.98));
       box-shadow:0 24px 60px -18px rgba(0,0,0,.8)}
  h1{margin:0 0 4px;font-size:15px;letter-spacing:.14em}
  .sub{color:#8fa0b8;font-size:12px;margin-bottom:18px}
  .ver{font:700 30px/1 "Cascadia Code",ui-monospace,Consolas,monospace;color:#5eead4;margin:6px 0 16px}
  .ver.none{color:#fbbf24;font-size:16px}
  a{color:#93c5fd}
  .dl{font:600 13px/1 ui-monospace,Consolas,monospace}
  ul{margin:14px 0 0;padding-left:18px;color:#aebdd1;font-size:12.5px}
  li{margin:4px 0}
</style></head><body><main>
  <h1>CHESS AUTOPILOT</h1>
  <div class="sub">Brave / Chrome extension update feed</div>
  ${v ? `<div class="ver">v${v}</div>
  <a href="/updates.xml">updates.xml</a> · ${dl}
  <ul>
    <li>Auto-updating install (Windows, admin once): <a href="/install-brave.reg">install-brave.reg</a> for Brave · <a href="/install-chrome.reg">install-chrome.reg</a> for Chrome, then restart the browser</li>
    <li>Manual: load unpacked in <code>brave://extensions</code> (Developer mode), or install the .crx from the GitHub release</li>
  </ul>` : `<div class="ver none">not published yet</div>
  <div class="sub">Run the release tool; the first published pack becomes the feed.</div>`}
</main></body></html>`;
}
