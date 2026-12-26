// Worker smoke test: needs dist/site from `npm run pack` first. Node >= 20.
import worker from '../worker/index.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const siteDir = path.join(root, 'dist', 'site');
if (!fs.existsSync(siteDir)) { console.error('run `npm run pack` first'); process.exit(1); }
const site = {};
for (const name of fs.readdirSync(siteDir)) site['/' + name] = fs.readFileSync(path.join(siteDir, name));

const env = {
  ASSETS: {
    async fetch(input) {
      const req = input instanceof Request ? input : new Request(input);
      const hit = site[new URL(req.url).pathname];
      if (!hit) return new Response('not found', { status: 404 });
      return new Response(req.method === 'HEAD' ? null : hit, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    },
  },
};
const call = (p, method = 'GET') => worker.fetch(new Request('https://chess-bot.warp-autoreset-admin.workers.dev' + p, { method }), env);
let failed = 0;
const check = (name, cond, detail = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' — ' + detail)); if (!cond) failed++; };

let r = await call('/');
let html = await r.text();
check('GET / html', r.status === 200 && /text\/html/.test(r.headers.get('content-type')) && /v\d+\.\d+\.\d+/.test(html) && /install-brave\.reg/.test(html), `status ${r.status}`);
r = await call('/updates.xml');
let xml = await r.text();
check('GET /updates.xml', r.status === 200 && r.headers.get('content-type') === 'text/xml; charset=utf-8' && r.headers.get('cache-control') === 'no-cache' && /<updatecheck codebase='https:[^']+\.crx' version='\d+\.\d+\.\d+' \/>/.test(xml));
r = await call('/chess-bot-1.0.0.crx');
let buf = Buffer.from(await r.arrayBuffer());
check('GET /chess-bot-1.0.0.crx', r.status === 200 && r.headers.get('content-type') === 'application/x-chrome-extension' && buf.subarray(0, 4).toString() === 'Cr24', `status ${r.status}`);
r = await call('/install-brave.reg');
let reg = await r.text();
check('GET /install-brave.reg', r.status === 200 && /attachment/.test(r.headers.get('content-disposition') || '') && /ExtensionInstallForcelist/.test(reg));
r = await call('/nope');
check('GET /nope -> 404', r.status === 404);
r = await call('/updates.xml', 'POST');
check('POST -> 405', r.status === 405 && r.headers.get('allow') === 'GET, HEAD');
r = await call('/chess-bot-1.0.0.crx', 'HEAD');
check('HEAD crx', r.status === 200 && r.headers.get('content-type') === 'application/x-chrome-extension' && r.body === null);
const emptyEnv = { ASSETS: { async fetch() { return new Response('nf', { status: 404 }); } } };
r = await worker.fetch(new Request('https://x.workers.dev/'), emptyEnv);
check('empty site /', r.status === 200 && /not published yet/.test(await r.text()));
console.log(failed ? `\n${failed} FAILED` : '\nWORKER TEST PASS');
process.exit(failed ? 1 : 0);
