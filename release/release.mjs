// Chess Autopilot release tool. Usage (from repo root):
//   node release/release.mjs id
//   node release/release.mjs bump <patch|minor|major>
//   node release/release.mjs pack   [--base-url https://host]
//   node release/release.mjs release [--base-url https://host] [--notes "text"]
// release = pack -> wrangler deploy (Cloudflare Worker) -> gh release create (GitHub release with assets)
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { makeZip, packCrx, verifyCrx, idFromPublicKey } from './crx3.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const keyPath = path.join(here, 'key.pem');
const manifestPath = path.join(root, 'manifest.json');
const configPath = path.join(here, 'config.json');
const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };

const readManifest = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const readConfig = () => (fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {});
const loadKey = () => {
  if (!fs.existsSync(keyPath)) throw new Error('missing release/key.pem — cannot pack without the signing key');
  return fs.readFileSync(keyPath, 'utf8');
};
const pubDerOf = (privPem) => crypto.createPublicKey(crypto.createPrivateKey(privPem)).export({ type: 'spki', format: 'der' });
const checkKey = () => {
  const priv = loadKey();
  const der = pubDerOf(priv);
  const id = idFromPublicKey(der);
  const m = readManifest();
  const manifestKey = Buffer.from(m.key || '', 'base64');
  if (!manifestKey.equals(der)) throw new Error('manifest.json "key" does not match release/key.pem');
  return { priv, der, id, manifest: m };
};
const baseUrl = () => {
  const cfg = readConfig();
  const base = (flag('--base-url') || process.env.BOT_BASE_URL || cfg.baseUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('need --base-url https://host/path (or baseUrl in release/config.json)');
  return base;
};

function doPack(base) {
  const { priv, id, manifest } = checkKey();
  const version = manifest.version;

  const buildManifest = { ...manifest, update_url: `${base}/updates.xml` };
  const files = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(buildManifest, null, 2) + '\n') },
    { name: 'engine.js', data: fs.readFileSync(path.join(root, 'engine.js')) },
    { name: 'bot.js', data: fs.readFileSync(path.join(root, 'bot.js')) },
  ];
  if (fs.existsSync(path.join(root, 'README.md'))) files.push({ name: 'README.md', data: fs.readFileSync(path.join(root, 'README.md')) });

  const zip = makeZip(files);
  const { crx } = packCrx(zip, priv);
  const check = verifyCrx(crx);
  if (check.id !== id) throw new Error('round-trip id mismatch');

  const dist = path.join(root, 'dist');
  const site = path.join(dist, 'site');
  const build = path.join(dist, 'build');
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(site, { recursive: true });
  fs.mkdirSync(build, { recursive: true });

  const crxName = `chess-bot-${version}.crx`;
  const codebase = `${base}/${crxName}`;
  fs.writeFileSync(path.join(site, crxName), crx);
  fs.writeFileSync(path.join(site, 'updates.xml'),
    "<?xml version='1.0' encoding='UTF-8'?>\n" +
    "<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>\n" +
    `  <app appid='${id}'>\n` +
    `    <updatecheck codebase='${codebase}' version='${version}' />\n` +
    "  </app>\n" +
    "</gupdate>\n");
  fs.writeFileSync(path.join(site, '_headers'),
    "/updates.xml\n  Content-Type: text/xml; charset=utf-8\n  Cache-Control: no-cache\n\n/*.crx\n  Content-Type: application/x-chrome-extension\n");
  fs.writeFileSync(path.join(dist, `chess-bot-${version}.zip`), zip);
  fs.writeFileSync(path.join(build, 'manifest.json'), JSON.stringify(buildManifest, null, 2) + '\n');

  const regBlock = (policyPath) => {
    const nl = '\r\n';
    return ['Windows Registry Editor Version 5.00', '', `[HKEY_LOCAL_MACHINE\\${policyPath}\\ExtensionInstallForcelist]`, `"1"="${id};${base}/updates.xml"`, ''].join(nl);
  };
  const braveReg = regBlock('SOFTWARE\\Policies\\BraveSoftware\\Brave');
  const chromeReg = regBlock('SOFTWARE\\Policies\\Google\\Chrome');
  fs.writeFileSync(path.join(site, 'install-brave.reg'), braveReg);
  fs.writeFileSync(path.join(site, 'install-chrome.reg'), chromeReg);

  const sha = crypto.createHash('sha256').update(crx).digest('hex');
  return { id, version, crxName, codebase, base, crx, zip, site, dist, sha };
}

function ghBin() {
  const cfg = readConfig();
  const candidate = flag('--gh') || process.env.GH_BIN || cfg.gh || 'gh';
  if (candidate !== 'gh') return candidate;
  const fallback = path.join(process.env.USERPROFILE || '', 'tools', 'gh', 'bin', 'gh.exe');
  return fs.existsSync(fallback) && !process.env.PATH.includes(path.dirname(fallback)) ? fallback : candidate;
}

function run(cmdName, cmdArgs, opts = {}) {
  const r = spawnSync(cmdName, cmdArgs, { cwd: root, encoding: 'utf8', env: { ...process.env, ...opts.env }, windowsHide: true });
  return { status: r.status, out: ((r.stdout || '') + '\n' + (r.stderr || '')).trim(), error: r.error };
}

if (cmd === 'id') {
  const { id, manifest } = checkKey();
  console.log(`id:       ${id}`);
  console.log(`version:  ${manifest.version}`);
} else if (cmd === 'bump') {
  const part = args[1] || 'patch';
  const m = readManifest();
  const [maj, min, pat] = m.version.split('.').map(Number);
  m.version = part === 'major' ? `${maj + 1}.0.0` : part === 'minor' ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
  fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
  console.log('version ->', m.version);
} else if (cmd === 'pack') {
  const p = doPack(baseUrl());
  console.log('id:        ' + p.id);
  console.log('version:   ' + p.version);
  console.log('crx:       ' + path.join('dist', 'site', p.crxName) + ` (${p.crx.length} bytes, sha256 ${p.sha.slice(0, 16)}…)`);
  console.log('update_url: ' + p.base + '/updates.xml');
  console.log('codebase:  ' + p.codebase);
  console.log('verify:    OK — Crx3 header parses, RSA-SHA256 proof matches crx_id');
  console.log('upload:    dist/site/* -> worker assets; dist/chess-bot-' + p.version + '.zip -> Web Store (optional)');
} else if (cmd === 'release') {
  const gh = ghBin();
  const m = readManifest();
  const tag = `v${m.version}`;

  // 1. refuse if the GitHub release already exists (bump the version first)
  const exists = run(gh, ['release', 'view', tag, '--json', 'tagName']);
  if (exists.status === 0 && exists.out.includes(tag)) {
    console.error(`release ${tag} already exists — run: node release/release.mjs bump patch`);
    process.exit(1);
  }

  // 2. pack
  const p = doPack(baseUrl());
  console.log(`packed ${p.crxName} (${p.crx.length} bytes, sha256 ${p.sha.slice(0, 16)}…)`);

  // 3. deploy worker assets
  const wranglerJs = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!fs.existsSync(wranglerJs)) { console.error('wrangler not installed — run: npm install'); process.exit(1); }
  const dep = run(process.execPath, [wranglerJs, 'deploy'], { env: { CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } });
  if (dep.status !== 0) { console.error('wrangler deploy failed:\n' + dep.out.slice(-1200)); process.exit(1); }
  console.log('worker deployed: ' + p.base + '/');

  // 4. publish GitHub release with artifacts
  const notes = flag('--notes') || `Chess Autopilot ${p.version}\n\nInstall (auto-update, Windows admin once): ${p.base}/install-brave.reg\nextension id: ${p.id}`;
  // gh treats args as glob patterns — forward slashes only, even on Windows
  const rel = run(gh, ['release', 'create', tag,
    `dist/site/${p.crxName}`, `dist/chess-bot-${p.version}.zip`,
    'dist/site/updates.xml', 'dist/site/install-brave.reg', 'dist/site/install-chrome.reg',
    '--title', `Chess Autopilot ${p.version}`, '--notes', notes]);
  if (rel.status !== 0) { console.error('gh release create failed:\n' + rel.out.slice(-800)); process.exit(1); }
  console.log('github release: ' + tag);
  console.log('  feed:    ' + p.base + '/updates.xml');
  console.log('  landing: ' + p.base + '/');
} else {
  console.log('usage: node release/release.mjs id | bump <patch|minor|major> | pack [--base-url URL] | release [--base-url URL] [--notes TEXT]');
  process.exit(cmd ? 1 : 0);
}
