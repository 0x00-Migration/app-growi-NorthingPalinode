// A transport probe never logs a URI or changes the database. Automatic discovery
// tries only the three documented local routes, with the site socket preferred.
import { connect } from 'node:net';

export function probeEndpoint(address, timeout = 800) {
  return new Promise(resolve => {
    const client = connect(address);
    const finish = code => { client.destroy(); resolve(code); };
    client.setTimeout(timeout, () => finish('ETIMEDOUT'));
    client.once('error', error => finish(error.code || 'UNAVAILABLE'));
    client.once('connect', () => finish('OK'));
  });
}

export async function discoverLocalMongo(site, probe = probeEndpoint) {
  const endpoints = [
    { path: site }, { path: '/tmp/mongodb-27017.sock' }, { host: '127.0.0.1', port: 27017 },
  ];
  const results = await Promise.all(endpoints.map(endpoint => probe(endpoint)));
  const addresses = endpoints.flatMap((endpoint, index) => results[index] !== 'OK' ? [] : [
    endpoint.path
      ? 'mongodb://' + encodeURIComponent(endpoint.path) + '/growi?directConnection=true'
      : 'mongodb://127.0.0.1:27017/growi',
  ]);
  return { addresses, siteStatus: results[0] };
}

export function localFailure(site, siteStatus) {
  if (['EACCES', 'EPERM'].includes(siteStatus)) {
    return { detail: 'MongoDB site socket access denied. Ask the site administrator to grant the Dopame app user access to the socket and its parent directories: ' + site + '. Then choose Retry startup.', retryable: false };
  }
  return { detail: 'No local MongoDB is reachable from GROWI. Check that the site replica set is running and its Unix socket is visible in this app at ' + site + '. GROWI will briefly recheck while this page is open. You can also choose Retry startup or enter the supplied connection URI.', retryable: true };
}

// Six attempts during a late service startup, then leave the diagnostics and
// manual retry visible. Never retry auth, standalone or permission failures.
export function retryAt(attempt, now = Date.now()) {
  const seconds = [2, 4, 8, 15, 30, 30][attempt];
  return seconds === undefined ? 0 : now + seconds * 1000;
}

export function shouldProbeAgain(state, now = Date.now()) {
  return state.phase === 'database' && Number.isFinite(state.retryAt) && state.retryAt > 0 && now >= state.retryAt;
}

// Only the site socket may reach this function, after the user explicitly
// chooses Initialize. Read hello again: an administrator or second window may
// already have initialized it since the setup page was rendered.
export async function initializeIfNeeded(admin) {
  const hello = await admin.command({ hello: 1 });
  if (hello.setName) return; // Caller waits for a *writable* primary.
  if (!hello.isreplicaset) throw new Error('SITE_NOT_REPLICA_SET');
  try { await admin.command({ replSetInitiate: 1 }); }
  catch (error) {
    if (error.code !== 23 && error.codeName !== 'AlreadyInitialized') throw error;
  }
}
