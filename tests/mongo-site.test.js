import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverLocalMongo, localFailure, retryAt, shouldProbeAgain, initializeIfNeeded, probeEndpoint } from '../src/mongo-site.js';

test('a real app-directory Unix socket appearing late is recovered, without TCP or a host socket', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'growi-probe-'));
  const path = join(dir, 'mongodb-27017.sock');
  const probe = e => e.path === path ? probeEndpoint(e) : Promise.resolve('ECONNREFUSED');
  const server = createServer(client => client.end());
  try {
    const absent = await discoverLocalMongo(path, probe);
    assert.deepEqual(absent, { addresses: [], siteStatus: 'ENOENT' });
    assert.equal(localFailure(path, absent.siteStatus).retryable, true);
    const state = { phase: 'database', retryAt: retryAt(0, 1000) };
    assert.equal(shouldProbeAgain(state, 2999), false);
    assert.equal(shouldProbeAgain(state, 3000), true);
    server.listen(path); await once(server, 'listening');
    const ready = await discoverLocalMongo(path, probe);
    assert.deepEqual(ready.addresses, ['mongodb://' + encodeURIComponent(path) + '/growi?directConnection=true']);
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rmdir(dir);
  }
});

test('only documented endpoints are probed, in priority order; no denied socket is declared usable', async () => {
  const tried = [];
  const out = await discoverLocalMongo('/data/socket', async address => {
    tried.push(address); return address.path === '/data/socket' ? 'EACCES' : 'OK';
  });
  assert.deepEqual(tried, [{ path: '/data/socket' }, { path: '/tmp/mongodb-27017.sock' }, { host: '127.0.0.1', port: 27017 }]);
  assert.deepEqual(out.addresses, ['mongodb://%2Ftmp%2Fmongodb-27017.sock/growi?directConnection=true', 'mongodb://127.0.0.1:27017/growi']);
  for (const code of ['EACCES', 'EPERM']) {
    const failure = localFailure('/data/socket', code);
    assert.equal(failure.retryable, false); assert.match(failure.detail, /access denied/);
  }
});

test('automatic probing stops and excludes non-transient terminal states', () => {
  assert.deepEqual(Array.from({ length: 7 }, (_, n) => retryAt(n, 0)), [2000,4000,8000,15000,30000,30000,0]);
  for (const state of [{ phase: 'starting', retryAt: 1 }, { phase: 'database' }, { phase: 'database', retryAt: 0 }])
    assert.equal(shouldProbeAgain(state, 1000000), false);
});

test('initialize explicitly checks topology; never reinitializes existing sets or standalone databases', async () => {
  const exercise = async (hello, initiateError) => {
    const calls = [];
    const promise = initializeIfNeeded({ async command(command) {
      calls.push(command);
      if (command.hello) return hello;
      if (initiateError) throw initiateError;
      return { ok: 1 };
    } });
    return { promise, calls };
  };
  for (const hello of [{ setName: 'rs0', isWritablePrimary: true }, { setName: 'rs0', secondary: true }]) {
    const { promise, calls } = await exercise(hello); await promise;
    assert.deepEqual(calls, [{ hello: 1 }]);
  }
  { const { promise, calls } = await exercise({ isWritablePrimary: true }); await assert.rejects(promise, /SITE_NOT_REPLICA_SET/);
    assert.deepEqual(calls, [{ hello: 1 }]); }
  for (const result of [undefined, Object.assign(new Error('raced'), { code: 23 })]) {
    const { promise, calls } = await exercise({ isreplicaset: true }, result); await promise;
    assert.deepEqual(calls, [{ hello: 1 }, { replSetInitiate: 1 }]);
  }
  { const { promise } = await exercise({ isreplicaset: true }, Object.assign(new Error('not authorized'), { code: 13 }));
    await assert.rejects(promise, /not authorized/); }
});
