import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { openSync, closeSync, existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile, lstat } from 'node:fs/promises';
import { createServer, request as connectHttp } from 'node:http';
import { connect } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const data = process.env.ACDE_APP_DATA;
if (!data) throw new Error('GROWI requires the Dopame app data directory.');
const version = '8.0.13';
const port = Number(process.env.PORT || '3000');
const archiveName = 'growi-v' + version + '-linux-amd64.tar.gz';
const web = ['../../web/', '../web/']
  .map(path => fileURLToPath(new URL(path, import.meta.url)))
  .find(path => existsSync(join(path, archiveName)));
if (!web) throw new Error('GROWI release assets are missing from the package.');
const runtime = join(data, '.runtime');
const platformSettings = join(data, 'mongodb.json');
const release = join(runtime, version);
const hintToken = randomBytes(24).toString('hex');
const defaultMongo = 'mongodb://127.0.0.1:27017/growi?replicaSet=rs0';
const needsDatabase = {
  phase: 'database',
  detail: 'Start the MongoDB replica set installed for GROWI. Use Retry startup for the standard local address, or enter the URI for a different server or database.',
};
let child;
let bootState = { phase: 'starting', detail: 'Preparing GROWI…' };

await mkdir(runtime, { recursive: true, mode: 0o700 });
const socketDirectory = await open(runtime);
const socket = '/proc/' + process.pid + '/fd/' + socketDirectory.fd + '/growi.sock';

function run(program, args, options) {
  return new Promise((resolve, reject) => {
    child = spawn(program, args, { ...options, stdio: 'inherit' });
    child.once('error', error => { child = undefined; reject(error); });
    child.once('exit', (code, signal) => {
      child = undefined;
      if (code === 0) resolve();
      else reject(new Error(program + ' stopped (' + (signal || code) + ').'));
    });
  });
}

async function readMongo() {
  const configured = process.env.GROWI_MONGO_URI;
  if (configured) return mongoUrl(configured);
  try {
    return mongoUrl(JSON.parse(await readFile(platformSettings, 'utf8')).uri);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return defaultMongo;
  }
}

function mongoUrl(value) {
  if (typeof value !== 'string' || value.length > 4000) throw new Error('Enter a valid MongoDB URI.');
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('Enter a valid MongoDB URI.'); }
  if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol) || !parsed.host || !parsed.pathname || parsed.pathname === '/') {
    throw new Error('Enter a MongoDB URI with a database name.');
  }
  return value;
}

async function stage() {
  try {
    await lstat(join(release, 'apps/app/dist/server/app.js'));
    return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = await mkdtemp(join(runtime, 'extract-'));
  try {
    await run('tar', [
      '-xzf', join(web, archiveName), '-C', temporary,
      '--strip-components=2', '--no-same-owner', '--no-same-permissions', 'opt/growi',
    ]);
    await lstat(join(temporary, 'apps/app/dist/server/app.js'));
    await rename(temporary, release);
  } finally {
    await rm(temporary, { force: true, recursive: true });
  }
}

function isListening() {
  return new Promise(resolve => {
    const connection = connect(socket);
    connection.once('error', () => resolve(false));
    connection.once('connect', () => {
      connection.destroy();
      resolve(true);
    });
  });
}

async function applyBunCompatibility() {
  const path = join(release, 'node_modules/.pnpm/expose-gc@1.0.0/node_modules/expose-gc/function.js');
  const replacement = 'module.exports = () => Bun.gc(true);\n';
  const contents = await readFile(path, 'utf8');
  if (contents === replacement) return;
  if (!contents.includes("vm.runInNewContext('gc')")) throw new Error('Unexpected expose-gc dependency.');
  const temporary = path + '.dopame';
  await writeFile(temporary, replacement);
  await rename(temporary, path);
}

function localMongoAvailable() {
  return new Promise(resolve => {
    const client = connect({ host: '127.0.0.1', port: 27017 });
    const finish = available => {
      client.destroy();
      resolve(available);
    };
    client.setTimeout(1200, () => finish(false));
    client.once('error', () => finish(false));
    client.once('connect', () => finish(true));
  });
}

async function startOwner() {
  const lockFd = openSync(join(runtime, 'owner.lock'), 'a', 0o600);
  try {
    const lock = spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'pipe', lockFd] });
    if (lock.status === 1) return;
    if (lock.status !== 0) throw lock.error || new Error('Could not lock the GROWI runtime.');
    await rm(socket, { force: true });
    const uri = await readMongo();
    if (uri === defaultMongo && !await localMongoAvailable()) {
      bootState = needsDatabase;
      return;
    }
    bootState = { phase: 'starting', detail: 'Preparing GROWI… The first launch extracts the bundled wiki.' };
    await stage();
    await applyBunCompatibility();
    const app = join(release, 'apps/app');
    const appRequire = createRequire(join(app, 'package.json'));
    const mongoose = appRequire('mongoose');
    let probe;
    try {
      probe = mongoose.createConnection(uri, { serverSelectionTimeoutMS: 3500 });
      await probe.asPromise();
      const topology = await probe.db.admin().command({ hello: 1 });
      if (!topology.setName || !topology.isWritablePrimary) throw new Error('MongoDB replica set has no primary.');
    } catch {
      bootState = needsDatabase;
      return;
    } finally {
      if (probe) await probe.close().catch(() => {});
    }

    const env = {
      ...process.env,
      LD_LIBRARY_PATH: [join(web, 'openssl'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
      NODE_ENV: 'production',
      PORT: String(port),
      APP_SITE_URL: 'http://acde.local',
      MONGO_URI: uri,
      MONGOLAB_URI: uri,
      NEXT_TELEMETRY_DISABLED: '1',
      OPENTELEMETRY_ENABLED: 'false',
      OTEL_SDK_DISABLED: 'true',
      OTEL_EXPORTER_OTLP_ENDPOINT: '',
      FILE_UPLOAD: 'mongodb',
      FILE_UPLOAD_USES_ONLY_ENV_VAR_FOR_FILE_UPLOAD_TYPE: 'true',
      FORMAT_NODE_LOG: 'false',
      WARN: 'express,growi:service:PassportService',
      ELASTICSEARCH_URI: '',
      PRISMA_QUERY_ENGINE_LIBRARY: join(app, 'dist/generated/prisma/libquery_engine-active.so.node'),
      MIGRATIONS_DIR: 'dist/migrations/',
      DOPAME_GROWI_SOCKET: socket,
    };
    delete env.NODE_OPTIONS;
    bootState = { phase: 'starting', detail: 'Running GROWI database migrations…' };
    await run(process.execPath, [
      '--preload', 'dotenv-flow/config', 'node_modules/migrate-mongo/bin/migrate-mongo',
      'up', '-f', 'config/migrate-mongo-config.cjs',
    ], { cwd: app, env });
    bootState = { phase: 'starting', detail: 'Starting the GROWI server…' };
    await run(process.execPath, [
      '--preload', join(web, 'unix-listen.cjs'),
      '--preload', 'dotenv-flow/config', 'dist/server/app.js',
    ], { cwd: app, env });
  } finally {
    closeSync(lockFd);
  }
}

let ownerTask;
function ensureOwner() {
  if (ownerTask || bootState.phase === 'database' || bootState.phase === 'error') return;
  ownerTask = startOwner().catch(error => {
    console.error('GROWI startup: ' + error.message);
    bootState = { phase: 'error', detail: 'GROWI could not start. Check the application log for the startup step that failed.' };
  }).finally(() => { ownerTask = undefined; });
}

function send(res, code, body, contentType = 'application/json; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function startupPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>GROWI</title><style>
body{font:16px system-ui,sans-serif;background:#f5f7fa;color:#233047;margin:0}
main{max-width:37rem;margin:12vh auto;padding:2rem;background:white;border:1px solid #ccd4df;border-radius:12px}
label,input,button{font:inherit}label{display:block;margin:.9rem 0 .4rem}
input{box-sizing:border-box;width:100%;padding:.55rem;border:1px solid #8997a9;border-radius:5px}
button{margin-top:.8rem;padding:.6rem 1rem;background:#183876;color:white;border:0;border-radius:5px;cursor:pointer}
button:focus-visible,input:focus-visible{outline:3px solid #3a70c8;outline-offset:2px}
</style></head><body><main>
<h1>GROWI</h1><p id="status" role="status" aria-live="polite">Preparing GROWI…</p>
<form id="settings" hidden>
<label for="uri">MongoDB connection URI</label>
<input id="uri" type="password" autocomplete="off" required placeholder="${defaultMongo}" aria-describedby="mongo-hint">
<p id="mongo-hint">Local default: <code>${defaultMongo}</code>. The URI must include a database name.</p>
<button type="submit">Connect to MongoDB</button>
</form>
<button id="retry" type="button" hidden>Retry startup</button>
</main><script>
const status = document.getElementById('status');
const settings = document.getElementById('settings');
const retry = document.getElementById('retry');
let busy = false;
async function refresh() {
  if (busy) {
    setTimeout(refresh, 1200);
    return;
  }
  let navigating = false;
  try {
    const reply = await fetch('/__dopame/status', {cache:'no-store'});
    const state = await reply.json();
    if (state.phase === 'ready') {
      const destination = new URL(location.href);
      destination.searchParams.set('dopame-ready', String(Date.now()));
      location.replace(destination.toString());
      navigating = true;
      return;
    }
    status.textContent = state.detail;
    settings.hidden = state.phase !== 'database';
    retry.hidden = state.phase === 'starting';
  } catch {
    status.textContent = 'Waiting for the Dopame backend…';
  } finally {
    if (!navigating) setTimeout(refresh, 1200);
  }
}
async function configure(event) {
  event.preventDefault();
  busy = true;
  const input = document.getElementById('uri');
  try {
    const response = await fetch('/__dopame/configure', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GROWI-Setup': '${hintToken}' },
      body: JSON.stringify(event.target === settings ? { uri: input.value } : {}),
    });
    if (!response.ok) { const state = await response.json(); status.textContent = state.error; return; }
    input.value = '';
    settings.hidden = true;
    retry.hidden = true;
    status.textContent = 'Starting GROWI…';
  } catch {
    status.textContent = 'Unable to reach the Dopame backend.';
  } finally { busy = false; }
}
settings.addEventListener('submit', configure);
retry.addEventListener('click', configure);
refresh();
</script></body></html>`;
}

async function configure(req, res) {
  const provided = req.headers['x-growi-setup'];
  if (typeof provided !== 'string' || !/^[0-9a-f]{48}$/.test(provided) ||
      !timingSafeEqual(Buffer.from(provided), Buffer.from(hintToken)) ||
      !['database', 'error'].includes(bootState.phase) || await isListening()) {
    return send(res, 403, { error: 'Open the GROWI setup screen and retry.' });
  }
  try {
    let input = '';
    for await (const part of req) {
      input += part;
      if (input.length > 6000) return send(res, 413, { error: 'The setting is too large.' });
    }
    const { uri } = JSON.parse(input);
    if (uri !== undefined) {
      const temporary = platformSettings + '.' + process.pid + '.tmp';
      await writeFile(temporary, JSON.stringify({ uri: mongoUrl(uri) }), { mode: 0o600 });
      await rename(temporary, platformSettings);
    }
    bootState = { phase: 'starting', detail: 'Starting GROWI…' };
    ensureOwner();
    return send(res, 202, { accepted: true });
  } catch {
    return send(res, 400, { error: 'Enter a valid MongoDB URI with a database name.' });
  }
}

function proxy(req, res) {
  const headers = { ...req.headers };
  delete headers['accept-encoding'];
  const outgoing = connectHttp({ socketPath: socket, path: req.url, method: req.method, headers }, upstream => {
    const inject = req.method !== 'HEAD' && upstream.statusCode === 200 &&
      upstream.headers['content-type']?.startsWith('text/html') && !upstream.headers['content-encoding'];
    if (inject) {
      delete upstream.headers['content-length'];
      delete upstream.headers.etag;
    }
    res.writeHead(upstream.statusCode, upstream.headers);
    upstream.on('error', () => res.destroy());
    if (!inject) {
      upstream.pipe(res);
      return;
    }
    let pending = Buffer.alloc(0);
    let injected = false;
    const compatibility = Buffer.from('<script>try{performance.mark("navigationStart")}catch{}</script>');
    const windowScript = '<script type="module" src="/dopame-window.js"></script>';
    const html = new Transform({
      transform(chunk, encoding, done) {
        if (injected) return done(null, chunk);
        pending = Buffer.concat([pending, chunk]);
        const head = pending.indexOf('<head>');
        if (head === -1 && pending.length < 4096) return done();
        const index = head === -1 ? 0 : head + '<head>'.length;
        this.push(pending.subarray(0, index));
        this.push(compatibility);
        this.push(pending.subarray(index));
        pending = Buffer.alloc(0);
        injected = true;
        done();
      },
      flush(done) {
        if (!injected) this.push(pending);
        this.push(windowScript);
        done();
      },
    });
    html.on('error', () => res.destroy());
    upstream.pipe(html).pipe(res);
  });
  req.pipe(outgoing);
  outgoing.once('error', () => {
    ensureOwner();
    if (res.headersSent) return res.destroy();
    if (req.method === 'GET' && (req.url === '/' || req.headers.accept?.includes('text/html'))) {
      return send(res, 200, startupPage(), 'text/html; charset=utf-8');
    }
    send(res, 503, { error: 'GROWI is starting.' });
  });
  res.once('close', () => outgoing.destroy());
}

function attachmentChecksum(req, res, id) {
  if (!/^[a-f0-9]{24}$/.test(id || '')) {
    return send(res, 400, { error: 'Select a GROWI attachment.' });
  }
  const maximum = 50 * 1024 * 1024;
  const headers = { host: 'acde.local' };
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  const check = connectHttp({ socketPath: socket, path: '/attachment/' + id, headers }, async upstream => {
    if (upstream.statusCode !== 200) {
      upstream.resume();
      return send(res, 404, { error: 'The attachment is unavailable from this account.' });
    }
    if (Number(upstream.headers['content-length']) > maximum) {
      upstream.destroy();
      return send(res, 413, { error: 'The attachment exceeds the 50 MiB verification limit.' });
    }
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of upstream) {
        bytes += chunk.length;
        if (bytes > maximum) {
          upstream.destroy();
          return send(res, 413, { error: 'The attachment exceeds the 50 MiB verification limit.' });
        }
        hash.update(chunk);
      }
      if (!res.destroyed) send(res, 200, { bytes, sha256: hash.digest('hex') });
    } catch {
      if (!res.destroyed && !res.headersSent) send(res, 502, { error: 'The attachment could not be read completely.' });
    }
  });
  check.setTimeout(15_000, () => check.destroy(new Error('Attachment read timed out.')));
  check.on('error', () => {
    if (!res.destroyed && !res.headersSent) send(res, 503, { error: 'The GROWI backend is unavailable.' });
  });
  res.once('close', () => check.destroy());
  check.end();
}

const server = createServer(async (req, res) => {
  if (req.url === '/__dopame/status' && req.method === 'GET') {
    if (await isListening()) return send(res, 200, { phase: 'ready' });
    ensureOwner();
    return send(res, 200, bootState);
  }
  if (req.method === 'GET' && req.url?.startsWith('/__dopame/attachment-checksum?')) {
    const id = new URL(req.url, 'http://acde.local').searchParams.get('id');
    return attachmentChecksum(req, res, id);
  }
  if (req.url === '/__dopame/configure' && req.method === 'POST') return configure(req, res);
  if (req.method === 'GET' && (req.url === '/' || req.headers.accept?.includes('text/html'))) {
    for (let attempt = 0; attempt < 45 && bootState.phase === 'starting' && !res.destroyed; attempt++) {
      if (await isListening()) break;
      await delay(200);
    }
  }
  if (!res.destroyed) proxy(req, res);
});

server.on('upgrade', (req, client, head) => {
  const upstream = connect(socket);
  upstream.on('error', () => {
    ensureOwner();
    client.destroy();
  });
  client.on('error', () => upstream.destroy());
  client.once('close', () => upstream.destroy());
  upstream.once('close', () => client.destroy());
  upstream.once('connect', () => {
    let request = req.method + ' ' + req.url + ' HTTP/' + req.httpVersion + '\r\n';
    for (let i = 0; i < req.rawHeaders.length; i += 2) request += req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1] + '\r\n';
    upstream.write(request + '\r\n');
    if (head.length) upstream.write(head);
    client.pipe(upstream).pipe(client);
  });
});

server.listen(port);
ensureOwner();

function stop() {
  if (child) {
    const running = child;
    running.once('exit', () => process.exit(0));
    running.kill('SIGTERM');
    setTimeout(() => {
      running.kill('SIGKILL');
      process.exit(0);
    }, 2000).unref();
    return;
  }
  process.exit(0);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
