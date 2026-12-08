import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { openSync, closeSync, existsSync, unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile, lstat, readdir } from 'node:fs/promises';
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
const assets = fileURLToPath(new URL('../runtime-assets/', import.meta.url));
if (!existsSync(join(assets, archiveName))) throw new Error('GROWI release assets are missing from the backend package.');
const runtime = join(data, '.runtime');
const platformSettings = join(data, 'mongodb.json');
const activeSettings = join(runtime, 'active-mongodb.json');
const release = join(runtime, version);
const hintToken = randomBytes(24).toString('hex');
const siteMongoSocket = join(data, 'mongodb-27017.sock');
const localMongoSocket = '/tmp/mongodb-27017.sock';
const siteMongoUri = 'mongodb://' + encodeURIComponent(siteMongoSocket) + '/growi?directConnection=true';
const defaultMongo = 'mongodb://127.0.0.1:27017/growi';
const settingsPath = '/__dopame/database';
const takeoverWaitMs = 8000;
const startupHandoffWaitMs = 180_000;
let sawReady = false;
let configuring = false;
let ownsRuntime = false;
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
  if (sawReady) {
    try {
      return mongoUrl(JSON.parse(await readFile(activeSettings, 'utf8')).uri);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const configured = process.env.GROWI_MONGO_URI;
  if (configured) return mongoUrl(configured);
  try {
    return mongoUrl(JSON.parse(await readFile(platformSettings, 'utf8')).uri);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function mongoUrl(value) {
  if (typeof value !== 'string' || value.length > 4000) throw new Error('Enter a valid MongoDB URI.');
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('Enter a valid MongoDB URI.'); }
  if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol) || !parsed.host || parsed.hash) {
    throw new Error('Enter a valid MongoDB URI.');
  }
  if (!parsed.pathname || parsed.pathname === '/') parsed.pathname = '/growi';
  if (parsed.hostname.toLowerCase().startsWith('%2f')) {
    const options = [...parsed.searchParams.keys()].map(key => key.toLowerCase());
    if (!options.includes('directconnection')) parsed.searchParams.set('directConnection', 'true');
  }
  return parsed.href;
}

async function saveMongoSettings(path, uri) {
  const temporary = path + '.' + process.pid + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify({ uri }), { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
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
      '-xzf', join(assets, archiveName), '-C', temporary,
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
    connection.setTimeout(300, () => {
      connection.destroy();
      resolve(false);
    });
    connection.once('error', () => resolve(false));
    connection.once('connect', () => {
      connection.destroy();
      sawReady = true;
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

function localMongoAvailable(address) {
  return new Promise(resolve => {
    const client = connect(address);
    const finish = available => {
      client.destroy();
      resolve(available);
    };
    client.setTimeout(800, () => finish(false));
    client.once('error', () => finish(false));
    client.once('connect', () => finish(true));
  });
}

async function localMongoCandidates() {
  const sockets = [siteMongoSocket, localMongoSocket];
  const [unixAvailable, tcp] = await Promise.all([
    Promise.all(sockets.map(path => localMongoAvailable({ path }))),
    localMongoAvailable({ host: '127.0.0.1', port: 27017 }),
  ]);
  const addresses = sockets.filter((_, index) => unixAvailable[index])
    .map(path => 'mongodb://' + encodeURIComponent(path) + '/growi?directConnection=true');
  if (tcp) addresses.push(defaultMongo);
  return addresses;
}

class DatabaseError extends Error {}
class UninitializedReplicaSet extends DatabaseError {
  constructor(canInitialize = false) {
    super('MongoDB is configured as a replica set but has not been initialized. Initialize it before starting GROWI.');
    this.canInitialize = canInitialize;
  }
}

function probeError(error) {
  if (error instanceof DatabaseError) return error;
  if (Array.from(error.reason?.servers?.values() || []).some(server => server.type === 'RSGhost')) {
    return new UninitializedReplicaSet();
  }
  const errors = [error, ...Array.from(error.reason?.servers?.values() || [], server => server.error)];
  if (errors.some(cause => cause?.code === 18 || cause?.code === 13 ||
      /authentication failed|bad auth/i.test(cause?.message || ''))) {
    return new DatabaseError('MongoDB rejected the credentials or permissions. Check the username, password, and authSource.');
  }
  if (errors.some(cause => cause?.code === 'ECONNREFUSED' || cause?.code === 'ENOENT' ||
      /ECONNREFUSED|connect ENOENT/i.test(cause?.message || ''))) {
    return new DatabaseError('The MongoDB endpoint refused the connection. Start MongoDB or check its address.');
  }
  return new DatabaseError('MongoDB did not reply as a writable replica-set primary. Check the address, TLS settings and replica-set name.');
}

async function probeMongo(mongoose, uri, inspect) {
  let connection;
  try {
    connection = mongoose.createConnection(uri, { serverSelectionTimeoutMS: 3500 });
    await connection.asPromise();
    const hello = await connection.db.admin().command({ hello: 1 });
    if (hello.isreplicaset && !hello.setName) throw new UninitializedReplicaSet();
    if (!hello.setName) throw new DatabaseError('MongoDB is running in standalone mode. Enable a replica set for GROWI.');
    if (!hello.isWritablePrimary) throw new DatabaseError('The MongoDB replica set has no writable primary at this address.');
    return await inspect(hello, connection.db);
  } catch (error) {
    throw probeError(error);
  } finally {
    if (connection) await connection.close().catch(() => {});
  }
}

function loadMongoose() {
  const appRequire = createRequire(join(release, 'apps/app/package.json'));
  return appRequire('mongoose');
}

function singleMember(hello) {
  return hello.hosts?.length === 1 && !hello.passives?.length && !hello.arbiters?.length;
}

async function resolveMongo(configured, addresses, inspect = () => false) {
  const mongoose = loadMongoose();
  if (configured) {
    try {
      return { uri: configured, migrationComplete: await probeMongo(mongoose, configured, inspect) };
    } catch (error) {
      const direct = new URL(configured);
      if (direct.protocol !== 'mongodb:' || direct.host.includes(',') ||
          [...direct.searchParams.keys()].some(key => key.toLowerCase() === 'directconnection')) throw error;
      direct.searchParams.set('directConnection', 'true');
      const migrationComplete = await probeMongo(mongoose, direct.href, (hello, database) => {
        if (!singleMember(hello)) throw error;
        return inspect(hello, database);
      });
      return { uri: direct.href, migrationComplete };
    }
  }
  let failure;
  for (const address of addresses) {
    try {
      const uri = new URL(address);
      const direct = new URL(address);
      direct.searchParams.set('directConnection', 'true');
      const hello = await probeMongo(mongoose, direct.href, reply => reply);
      uri.searchParams.set('replicaSet', hello.setName);
      try {
        return { uri: uri.href, migrationComplete: await probeMongo(mongoose, uri.href, inspect) };
      } catch (error) {
        if (uri.searchParams.get('directConnection') === 'true' || !singleMember(hello)) throw error;
        direct.searchParams.set('replicaSet', hello.setName);
        return { uri: direct.href, migrationComplete: await probeMongo(mongoose, direct.href, inspect) };
      }
    } catch (error) {
      if (address === siteMongoUri && error instanceof UninitializedReplicaSet) {
        failure ??= new UninitializedReplicaSet(true);
      } else {
        failure ??= error;
      }
    }
  }
  throw failure || new DatabaseError(`MongoDB is unavailable from the Dopame sandbox. Host 127.0.0.1:27017 and host /tmp/mongodb-27017.sock are isolated by the sandbox; place the MongoDB Unix socket inside GROWI's app data directory (${siteMongoSocket}) using --unixSocketPrefix and --replSet.`);
}

async function initializeSiteReplicaSet() {
  const mongoose = loadMongoose();
  const client = new mongoose.mongo.MongoClient(siteMongoUri, {
    serverSelectionTimeoutMS: 3500, socketTimeoutMS: 5000,
  });
  try {
    await client.connect();
    const admin = client.db('admin');
    const hello = await admin.command({ hello: 1 });
    if (!hello.isreplicaset || hello.setName) {
      throw new DatabaseError('The MongoDB site socket no longer points to an uninitialized replica set. Retry startup.');
    }
    await admin.command({ replSetInitiate: 1 });
  } catch (error) {
    throw probeError(error);
  } finally {
    await client.close();
  }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      await probeMongo(mongoose, siteMongoUri, () => false);
      return;
    } catch {
      await delay(450);
    }
  }
  throw new DatabaseError('MongoDB was initialized but has not elected a writable primary yet. Wait a moment, then retry startup.');
}

async function migrationsApplied(_hello, database) {
  const files = (await readdir(join(release, 'apps/app/dist/migrations')))
    .filter(name => name.endsWith('.js'));
  if (!files.length) return false;
  const recorded = await database.collection('migrations')
    .distinct('fileName', { fileName: { $in: files } }).catch(() => []);
  return files.every(file => recorded.includes(file));
}

async function startOwner() {
  const lockFd = openSync(join(runtime, 'owner.lock'), 'a', 0o600);
  let acquired = false;
  try {
    const lock = spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'pipe', lockFd] });
    if (lock.status === 1) return;
    if (lock.status !== 0) throw lock.error || new Error('Could not lock the GROWI runtime.');
    acquired = true;
    ownsRuntime = true;
    await rm(socket, { force: true });
    const configured = await readMongo().catch(error => {
      if (sawReady) throw error;
      throw new DatabaseError('The saved MongoDB URI is invalid. Enter a connection URI to continue.');
    });
    const addresses = configured ? [] : await localMongoCandidates();
    if (!configured && !addresses.length) {
      bootState = { phase: 'database', detail: `MongoDB is unavailable from the Dopame sandbox. Host 127.0.0.1:27017 and host /tmp/mongodb-27017.sock are isolated by the sandbox; place the MongoDB Unix socket inside GROWI's app data directory (${siteMongoSocket}) using --unixSocketPrefix and --replSet.` };
      return;
    }
    bootState = { phase: 'starting', detail: 'Preparing GROWI… The first launch extracts the bundled wiki.' };
    await stage();
    await applyBunCompatibility();
    bootState = { phase: 'starting', detail: 'Checking the MongoDB connection…' };
    const app = join(release, 'apps/app');
    const { uri, migrationComplete } = await resolveMongo(configured, addresses, sawReady ? migrationsApplied : undefined);

    const env = {
      ...process.env,
      LD_LIBRARY_PATH: [join(assets, 'openssl'), existsSync('/run/current-system/sw/share/nix-ld/lib') ? '/run/current-system/sw/share/nix-ld/lib' : '', process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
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
    if (!migrationComplete) {
      bootState = { phase: 'starting', detail: 'Running GROWI database migrations…' };
      await run(process.execPath, [
        '--preload', 'dotenv-flow/config', 'node_modules/migrate-mongo/bin/migrate-mongo',
        'up', '-f', 'config/migrate-mongo-config.cjs',
      ], { cwd: app, env });
    }
    await saveMongoSettings(activeSettings, uri);
    bootState = { phase: 'starting', detail: 'Starting the GROWI server…' };
    await run(process.execPath, [
      '--preload', fileURLToPath(new URL('./unix-listen.cjs', import.meta.url)),
      '--preload', 'dotenv-flow/config', 'dist/server/app.js',
    ], { cwd: app, env });
  } finally {
    if (acquired) ownsRuntime = false;
    closeSync(lockFd);
  }
}

let ownerTask;
function ensureOwner() {
  if (ownerTask || bootState.phase === 'database' || bootState.phase === 'error') return;
  ownerTask = startOwner().catch(error => {
    if (error instanceof DatabaseError) {
      bootState = { phase: 'database', detail: error.message, canInitialize: error.canInitialize === true };
      return;
    }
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

function startupPage(manage = false) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>GROWI</title><style>
body{font:16px system-ui,sans-serif;background:#f5f7fa;color:#233047;margin:0}
main{max-width:37rem;margin:12vh auto;padding:2rem;background:white;border:1px solid #ccd4df;border-radius:12px}
label,input,button{font:inherit}label{display:block;margin:.9rem 0 .4rem}
input{box-sizing:border-box;width:100%;padding:.55rem;border:1px solid #8997a9;border-radius:5px}
button{margin-top:.8rem;padding:.6rem 1rem;background:#183876;color:white;border:0;border-radius:5px;cursor:pointer}
button:focus-visible,input:focus-visible{outline:3px solid #3a70c8;outline-offset:2px}
</style></head><body><main>
<h1>${manage ? 'Database connection' : 'GROWI'}</h1>
<p id="status" role="status" aria-live="polite">${manage
    ? 'Save your edits before changing the connection. After saving the setting, close all GROWI windows and reopen the app to use it.'
    : bootState.detail}</p>
<form id="settings"${manage ? '' : ' hidden'}>
<label for="uri">MongoDB connection URI</label>
<input id="uri" type="password" autocomplete="off" spellcheck="false" required placeholder="${defaultMongo}" aria-describedby="mongo-hint">
<button id="reveal" type="button" aria-controls="uri" aria-pressed="false">Show connection URI</button>
<p id="mongo-hint"><strong>Required in Dopame OS sandbox:</strong> start MongoDB with <code>--replSet</code> and place its Unix socket inside GROWI’s app data directory (<code>${siteMongoSocket}</code>) via <code>--unixSocketPrefix</code>. Host <code>127.0.0.1:27017</code> and host <code>/tmp/mongodb-27017.sock</code> are isolated by the sandbox. The default database is <code>growi</code>.</p>
<button type="submit">${manage ? 'Save connection' : 'Connect to MongoDB'}</button>
</form>
<button id="retry" type="button" hidden>Retry startup</button>
<button id="automatic" type="button" hidden>Use the local connection</button>
<button id="initialize" type="button" hidden>Initialize single-node replica set</button>
${manage ? '<p><a href="/">Return to GROWI</a></p>' : ''}
</main><script>
const status = document.getElementById('status');
const settings = document.getElementById('settings');
const retry = document.getElementById('retry');
const automatic = document.getElementById('automatic');
const initialize = document.getElementById('initialize');
const reveal = document.getElementById('reveal');
const input = document.getElementById('uri');
const manage = ${manage};
const managedByEnvironment = ${Boolean(process.env.GROWI_MONGO_URI)};
reveal.addEventListener('click', () => {
  const hidden = input.type === 'password';
  input.type = hidden ? 'text' : 'password';
  reveal.textContent = hidden ? 'Hide connection URI' : 'Show connection URI';
  reveal.setAttribute('aria-pressed', String(hidden));
});
let busy = false;
let configurationError;
async function refresh() {
  if (busy) {
    setTimeout(refresh, 1200);
    return;
  }
  let navigating = false;
  try {
    const reply = await fetch('/__dopame/status' + (location.pathname === '/' ? '?entry=root' : ''), {cache:'no-store'});
    const state = await reply.json();
    if (state.phase === 'ready') {
      const destination = new URL(location.href);
      if (state.installer) destination.pathname = '/installer';
      destination.searchParams.set('dopame-ready', String(Date.now()));
      location.replace(destination.pathname + destination.search + destination.hash);
      navigating = true;
      return;
    }
    status.textContent = configurationError || state.detail;
    settings.hidden = state.phase !== 'database' || managedByEnvironment;
    retry.hidden = state.phase === 'starting';
    automatic.hidden = settings.hidden || !state.custom;
    initialize.hidden = !state.canInitialize;
  } catch {
    status.textContent = 'Waiting for the Dopame backend…';
  } finally {
    if (!navigating) setTimeout(refresh, 1200);
  }
}
async function configure(event) {
  event.preventDefault();
  busy = true;
  configurationError = undefined;
  if (event.target === settings && !/^mongodb(?:\\+srv)?:\\/\\//i.test(input.value)) {
    busy = false;
    input.setCustomValidity('Enter a MongoDB URI.');
    input.reportValidity();
    return;
  }
  const controls = settings.querySelectorAll('button, input');
  for (const control of [...controls, retry, automatic, initialize]) control.disabled = true;
  try {
    const response = await fetch('/__dopame/configure', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GROWI-Setup': '${hintToken}' },
      body: JSON.stringify(event.target === settings ? { uri: input.value } : { automatic: event.target === automatic, initialize: event.target === initialize }),
    });
    const state = await response.json();
    if (!response.ok) {
      configurationError = state.error;
      status.textContent = configurationError;
      return;
    }
    input.value = '';
    input.type = 'password';
    reveal.textContent = 'Show connection URI';
    reveal.setAttribute('aria-pressed', 'false');
    if (state.restartRequired) {
      status.textContent = 'Connection saved. Close all GROWI windows and reopen the app to apply it.';
      return;
    }
    settings.hidden = retry.hidden = automatic.hidden = initialize.hidden = true;
    status.textContent = 'Starting GROWI…';
  } catch {
    status.textContent = 'Unable to reach the Dopame backend.';
  } finally {
    busy = false;
    for (const control of [...controls, retry, automatic, initialize]) control.disabled = false;
  }
}
input.addEventListener('input', () => input.setCustomValidity(''));
settings.addEventListener('submit', configure);
retry.addEventListener('click', configure);
automatic.addEventListener('click', configure);
initialize.addEventListener('click', configure);
if (!manage) refresh();
else if (managedByEnvironment) {
  settings.hidden = true;
  status.textContent = 'The GROWI_MONGO_URI environment variable controls the connection.';
} else {
  fetch('/__dopame/status', {cache:'no-store'}).then(reply => reply.json()).then(state => {
    automatic.hidden = !state.custom;
  }).catch(() => {});
}
</script></body></html>`;
}

async function configure(req, res) {
  const provided = req.headers['x-growi-setup'];
  if (typeof provided !== 'string' || !/^[0-9a-f]{48}$/.test(provided) ||
      !timingSafeEqual(Buffer.from(provided), Buffer.from(hintToken))) {
    return send(res, 403, { error: 'Open the GROWI setup screen and retry.' });
  }
  if (configuring) return send(res, 409, { error: 'A connection check is already in progress.' });
  configuring = true;
  try {
    const ready = await isListening();
    if (!ready && !['database', 'error'].includes(bootState.phase)) {
      return send(res, 409, { error: 'Wait for the current GROWI startup to finish.' });
    }
    let input = '';
    for await (const part of req) {
      input += part;
      if (input.length > 6000) return send(res, 413, { error: 'The setting is too large.' });
    }
    const { uri, automatic, initialize } = JSON.parse(input);
    if (initialize === true) {
      if (ready || !bootState.canInitialize || await readMongo()) {
        return send(res, 409, { error: 'Only the detected uninitialized MongoDB at the GROWI site socket can be initialized here.' });
      }
      await initializeSiteReplicaSet();
    }
    if (uri !== undefined || automatic === true) {
      if (process.env.GROWI_MONGO_URI) {
        return send(res, 409, { error: 'The GROWI_MONGO_URI environment variable controls the connection.' });
      }
      const normalized = uri === undefined ? null : mongoUrl(uri);
      if (ready) {
        await resolveMongo(normalized, normalized ? [] : await localMongoCandidates());
      }
      if (normalized) await saveMongoSettings(platformSettings, normalized);
      else await rm(platformSettings, { force: true });
    }
    if (ready) return send(res, 202, { accepted: true, restartRequired: true });
    bootState = { phase: 'starting', detail: 'Starting GROWI…' };
    ensureOwner();
    return send(res, 202, { accepted: true });
  } catch (error) {
    if (error instanceof DatabaseError) return send(res, 422, { error: error.message });
    if (error instanceof SyntaxError || error.message === 'Enter a valid MongoDB URI.') {
      return send(res, 400, { error: 'Enter a valid MongoDB URI.' });
    }
    return send(res, 500, { error: 'Could not save the MongoDB connection setting.' });
  } finally {
    configuring = false;
  }
}

function documentRequest(req) {
  if (req.method !== 'GET') return false;
  if (req.headers['sec-fetch-dest'] === 'document') return true;
  const url = new URL(req.url, 'http://acde.local');
  if (url.pathname === '/') return true;
  if (url.pathname.startsWith('/_')) return false;
  return url.searchParams.has('dopame-ready') || req.headers.accept?.includes('text/html');
}

async function waitForOwner(milliseconds, isClosed) {
  const deadline = Date.now() + milliseconds;
  while (!isClosed()) {
    if (await isListening()) return true;
    if (bootState.phase !== 'starting') return false;
    ensureOwner();
    if (Date.now() >= deadline) return false;
    await delay(150);
  }
  return false;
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
    const windowScript = Buffer.from('<script type="module" async src="/dopame-window.js"></script>');
    const html = new Transform({
      transform(chunk, encoding, done) {
        if (injected) return done(null, chunk);
        pending = Buffer.concat([pending, chunk]);
        const head = pending.indexOf('<head>');
        if (head === -1 && pending.length < 4096) return done();
        const index = head === -1 ? 0 : head + '<head>'.length;
        this.push(pending.subarray(0, index));
        this.push(compatibility);
        this.push(windowScript);
        this.push(pending.subarray(index));
        pending = Buffer.alloc(0);
        injected = true;
        done();
      },
      flush(done) {
        if (!injected) {
          this.push(pending);
          this.push(windowScript);
        }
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
    if (documentRequest(req)) {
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

function needsInstaller() {
  return new Promise(resolve => {
    const check = connectHttp({ socketPath: socket, path: '/', method: 'HEAD' }, response => {
      response.resume();
      resolve(response.statusCode === 302 && response.headers.location === '/installer');
    });
    check.setTimeout(1500, () => check.destroy(new Error('Installer probe timed out.')));
    check.once('error', () => resolve(false));
    check.once('close', () => resolve(false));
    check.end();
  });
}

const server = createServer(async (req, res) => {
  if (req.url?.startsWith('/__dopame/window-ready?')) {
    const parsed = new URL(req.url, 'http://acde.local');
    const token = parsed.searchParams.get('token') || '';
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(token)) {
      res.writeHead(400, { 'Cache-Control': 'no-store' });
      return res.end();
    }
    const marker = join(runtime, 'ready-' + token);
    if (req.method === 'POST') {
      await mkdir(runtime, { recursive: true, mode: 0o700 });
      await writeFile(marker, '1', { mode: 0o600 });
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (req.method === 'GET') {
      const ok = existsSync(marker);
      if (ok) await rm(marker, { force: true }).catch(() => {});
      res.writeHead(ok ? 204 : 404, { 'Cache-Control': 'no-store' });
      return res.end();
    }
  }
  if (req.url === settingsPath && req.method === 'GET') {
    return send(res, 200, startupPage(true), 'text/html; charset=utf-8');
  }
  if ((req.url === '/__dopame/status' || req.url === '/__dopame/status?entry=root') && req.method === 'GET') {
    const custom = existsSync(platformSettings);
    if (await isListening()) {
      const installer = req.url.endsWith('?entry=root') && await needsInstaller();
      return send(res, 200, { phase: 'ready', custom, installer });
    }
    ensureOwner();
    return send(res, 200, { ...bootState, custom });
  }
  if (req.url === '/__dopame/configure' && req.method === 'POST') return configure(req, res);
  const html = documentRequest(req);
  // Dopame may restart its window backend when the startup page hands off to GROWI.
  // On that navigation the release is already staged, so give GROWI time to remount.
  const handoff = html && new URL(req.url, 'http://acde.local').searchParams.has('dopame-ready');
  const waitMs = handoff ? startupHandoffWaitMs : takeoverWaitMs;
  if (!await waitForOwner(waitMs, () => res.destroyed)) {
    if (res.destroyed) return;
    if (html) return send(res, 200, startupPage(), 'text/html; charset=utf-8');
    return send(res, 503, { error: 'GROWI is starting.' });
  }
  if (res.destroyed) return;
  if (req.method === 'GET' && req.url?.startsWith('/__dopame/attachment-checksum?')) {
    const id = new URL(req.url, 'http://acde.local').searchParams.get('id');
    return attachmentChecksum(req, res, id);
  }
  proxy(req, res);
});

server.on('upgrade', async (req, client, head) => {
  client.on('error', () => client.destroy());
  if (!await waitForOwner(takeoverWaitMs, () => client.destroyed)) {
    client.destroy();
    return;
  }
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
  if (ownsRuntime) {
    try {
      unlinkSync(socket);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not remove the closing GROWI socket: ' + error.code);
    }
  }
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
