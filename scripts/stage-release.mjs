import { withMirrorRetry } from './mirror-retry.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const digest = '536b6f2d02ec30dc30ff95369b745a6a957f6d0ba35a287f4a2a97a112f8cbe8';
const layerSize = 386314718;
const assets = join(root, 'runtime-assets');
const target = join(assets, 'growi-v8.0.13-linux-amd64.tar.gz');

async function matches(path, expected) {
  const hash = createHash('sha256');
  try {
    for await (const data of createReadStream(path)) hash.update(data);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return hash.digest('hex') === expected;
}

function requireResponse(response, source) {
  if (response.ok && response.body) return response;
  const error = new Error(source + ': HTTP ' + response.status);
  error.retryable = [408, 425, 429].includes(response.status) || response.status >= 500;
  const header = response.headers.get('retry-after');
  if (header) {
    const seconds = Number(header);
    error.retryAfter = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  }
  response.body?.cancel().catch(() => {});
  throw error;
}

async function retryDownload(path, download, attempts = 3) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(path, { force: true });
      await download();
      return;
    } catch (error) {
      if (attempt + 1 === attempts || (error.retryable === false || error.code === 'ENOSPC' || error.code === 'EACCES')) throw error;
      const interval = Math.min(30_000, Math.max(1500 * 2 ** attempt, error.retryAfter || 0));
      console.warn(error.message + ' Retrying in ' + Math.ceil(interval / 1000) + ' seconds.');
      await delay(interval);
    }
  }
}

const registrySources = [
  {
    name: 'Docker Hub',
    registry: 'registry-1.docker.io',
    tokenUrl: 'https://auth.docker.io/token',
    service: 'registry.docker.io',
  },
  {
    name: '1ms Docker Hub mirror',
    registry: 'docker.1ms.run',
    tokenUrl: 'https://docker.1ms.run/openapi/v1/auth/token',
    service: 'docker.1ms.run',
    useRanges: true,
  },
];

async function downloadRanges(path, url, headers, name) {
  const file = await open(path, 'wx');
  const chunkSize = 8 * 1024 * 1024;
  const abort = new AbortController();
  let position = 0;
  try {
    await file.truncate(layerSize);
    // Stream independent ranges in parallel only on the fallback registry.
    const cooldown = { resumeAt: 0 };
    const workers = Array.from({ length: 2 }, async () => {
      while (!abort.signal.aborted && position < layerSize) {
        const start = position;
        position += chunkSize;
        const end = Math.min(position, layerSize) - 1;
        await withMirrorRetry(async () => {
            const response = requireResponse(await fetch(url, {
              headers: { ...headers, Range: 'bytes=' + start + '-' + end },
              signal: AbortSignal.any([abort.signal, AbortSignal.timeout(240_000)]),
            }), name + ' layer range');
            if (response.status !== 206 || response.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + layerSize) {
              await response.body.cancel();
              const error = new Error(name + ' returned an unexpected layer range.');
              error.retryable = false;
              throw error;
            }
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.length !== end - start + 1) throw new Error(name + ' returned an incomplete layer range.');
            const result = await file.write(bytes, 0, bytes.length, start);
            if (result.bytesWritten !== bytes.length) throw new Error('Could not write the complete layer range.');
        }, cooldown, { signal: abort.signal, sleep: ms => delay(ms, undefined, { signal: abort.signal }) });
      }
    });
    try {
      await Promise.all(workers);
    } catch (error) {
      abort.abort();
      await Promise.allSettled(workers);
      throw error;
    }
  } finally {
    await file.close();
  }
}

async function downloadLayer(path, source) {
  const repository = 'growilabs/growi';
  const tokenResponse = requireResponse(await fetch(source.tokenUrl + '?' + new URLSearchParams({
    service: source.service,
    scope: 'repository:' + repository + ':pull',
  }), { signal: AbortSignal.timeout(20_000) }), source.name + ' token request');
  const token = await tokenResponse.json();
  const bearer = token.token || token.access_token;
  if (!bearer) throw new Error(source.name + ' did not issue a pull token.');
  const url = 'https://' + source.registry + '/v2/' + repository + '/blobs/sha256:' + digest;
  const headers = { Authorization: 'Bearer ' + bearer };
  if (source.useRanges) {
    await downloadRanges(path, url, headers, source.name);
  } else {
    const layer = requireResponse(await fetch(url, {
      headers,
      signal: AbortSignal.timeout(150_000),
    }), source.name + ' release download');
    await pipeline(Readable.fromWeb(layer.body), createWriteStream(path, { flags: 'wx' }));
  }
  if (!await matches(path, digest)) {
    const error = new Error(source.name + ' did not return the pinned GROWI layer.');
    error.retryable = false;
    throw error;
  }
}

async function download(path) {
  for (const [index, source] of registrySources.entries()) {
    try {
      await retryDownload(path, () => downloadLayer(path, source), source.useRanges ? 1 : 2);
      return;
    } catch (error) {
      if (index === registrySources.length - 1 || ['ENOSPC', 'EACCES'].includes(error.code)) throw error;
      console.warn(error.message + ' Trying ' + registrySources[index + 1].name + '.');
    }
  }
}

await mkdir(assets, { recursive: true });
if (!await matches(target, digest)) {
  const temporary = target + '.partial-' + process.pid;
  try {
    const localArchive = process.env.GROWI_RELEASE_ARCHIVE;
    if (localArchive) {
      await copyFile(localArchive, temporary);
      if (!await matches(temporary, digest)) throw new Error('GROWI release layer does not match the pinned SHA-256.');
    } else {
      await download(temporary);
    }
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
const opensslPackage = 'libssl3t64_3.5.9-1~deb13u1_amd64.deb';
const opensslHash = 'ffefb9af363e0e4592251b2533eb06453c8e470f7772e40263c4b2129251a6d5';
const dependency = join(root, 'node_modules', opensslPackage);
const opensslDir = join(assets, 'openssl');
if (!await matches(dependency, opensslHash)) {
  const temporary = join(root, 'node_modules', opensslPackage + '.' + process.pid);
  try {
    const sources = [
      'https://deb.debian.org/debian/pool/main/o/openssl/' + opensslPackage,
      'https://snapshot.debian.org/file/774ae73b31deffbc5c60605819dd72fff63499a3',
    ];
    for (const [index, source] of sources.entries()) {
      try {
        await retryDownload(temporary, async () => {
          const response = requireResponse(await fetch(source, {
            signal: AbortSignal.timeout(60_000),
          }), 'OpenSSL dependency download');
          await writeFile(temporary, Buffer.from(await response.arrayBuffer()));
        });
        if (!await matches(temporary, opensslHash)) throw new Error('OpenSSL package does not match the pinned SHA-256.');
        break;
      } catch (error) {
        if (index === sources.length - 1) throw error;
        console.warn(error.message + ' Trying the Debian archive.');
      }
    }
    await rename(temporary, dependency);
  } finally {
    await rm(temporary, { force: true });
  }
}
const extraction = await mkdtemp(join(root, 'node_modules', 'growi-openssl-'));
try {
  await mkdir(opensslDir, { recursive: true });
  const payload = spawnSync('ar', ['p', dependency, 'data.tar.xz'], { maxBuffer: 8 * 1024 * 1024 });
  if (payload.status !== 0) throw payload.error || new Error('Could not read the OpenSSL package.');
  const files = [
    './usr/lib/x86_64-linux-gnu/libssl.so.3',
    './usr/lib/x86_64-linux-gnu/libcrypto.so.3',
    './usr/share/doc/libssl3t64/copyright',
  ];
  const unpack = spawnSync('tar', ['-xJf', '-', '-C', extraction, ...files], { input: payload.stdout });
  if (unpack.status !== 0) throw unpack.error || new Error('Could not extract OpenSSL.');
  for (const path of files) await copyFile(join(extraction, path), join(opensslDir, path.split('/').pop()));
  await copyFile(join(root, 'OPENSSL-LICENSE'), join(opensslDir, 'LICENSE'));
} finally {
  await rm(extraction, { force: true, recursive: true });
}

const zlibPackage = 'zlib1g_1.3.dfsg+really1.3.1-1+deb13u1_amd64.deb';
const zlibHash = '8c27c342230503b73dfde629642c3b352e87b554e06d60cf58772f236a305ceb';
const zlibDeb = join(root, 'node_modules', zlibPackage);
if (!await matches(zlibDeb, zlibHash)) {
  const temporary = join(root, 'node_modules', zlibPackage + '.' + process.pid);
  try {
    const sources = [
      'https://deb.debian.org/debian/pool/main/z/zlib/' + encodeURIComponent(zlibPackage),
      'https://snapshot.debian.org/file/d2eca18b98f94b9179c90e09da4760a27ad1e107',
    ];
    for (const [index, source] of sources.entries()) {
      try {
        await retryDownload(temporary, async () => {
          const response = requireResponse(await fetch(source, {
            signal: AbortSignal.timeout(60_000),
          }), 'zlib dependency download');
          await writeFile(temporary, Buffer.from(await response.arrayBuffer()));
        });
        if (!await matches(temporary, zlibHash)) throw new Error('zlib package does not match the pinned SHA-256.');
        break;
      } catch (error) {
        if (index === sources.length - 1) throw error;
        console.warn(error.message + ' Trying the Debian archive.');
      }
    }
    await rename(temporary, zlibDeb);
  } finally {
    await rm(temporary, { force: true });
  }
}
const zlibExtraction = await mkdtemp(join(root, 'node_modules', 'growi-zlib-'));
try {
  const payload = spawnSync('ar', ['p', zlibDeb, 'data.tar.xz'], { maxBuffer: 8 * 1024 * 1024 });
  if (payload.status !== 0) throw payload.error || new Error('Could not read the zlib package.');
  const files = [
    './usr/lib/x86_64-linux-gnu/libz.so.1.3.1',
    './usr/share/doc/zlib1g/copyright',
  ];
  const unpack = spawnSync('tar', ['-xJf', '-', '-C', zlibExtraction, ...files], { input: payload.stdout });
  if (unpack.status !== 0) throw unpack.error || new Error('Could not extract zlib.');
  await copyFile(join(zlibExtraction, 'usr/lib/x86_64-linux-gnu/libz.so.1.3.1'), join(opensslDir, 'libz.so.1'));
  await copyFile(join(zlibExtraction, 'usr/share/doc/zlib1g/copyright'), join(opensslDir, 'zlib-copyright'));
} finally {
  await rm(zlibExtraction, { force: true, recursive: true });
}

const mongoRelease = 'mongodb-linux-x86_64-ubuntu2404-8.0.16';
const mongoArchive = join(root, 'node_modules', mongoRelease + '.tgz');
const mongoSha = '7d67c164da52d31ec144778b40ec9ab6bdaa0c250be020b44dacdcf91a7de3c0';
const mongoBinarySha = '9d0df757157556b510342552c36c0ca470ee540b1b5eb1b37d938ebac15105b7';
const mongoDir = join(assets, 'mongodb');
if (!await matches(mongoArchive, mongoSha)) {
  const temporary = mongoArchive + '.' + process.pid;
  try {
    await retryDownload(temporary, async () => {
      const response = requireResponse(await fetch('https://fastdl.mongodb.org/linux/' + mongoRelease + '.tgz', {
        signal: AbortSignal.timeout(300_000),
      }), 'MongoDB official distribution');
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }));
    });
    if (!await matches(temporary, mongoSha)) throw new Error('MongoDB archive failed SHA-256 verification.');
    await rename(temporary, mongoArchive);
  } finally {
    await rm(temporary, { force: true });
  }
}
const mongoStage = await mkdtemp(join(assets, 'mongo-stage-'));
try {
  const files = ['bin/mongod', 'LICENSE-Community.txt', 'MPL-2', 'THIRD-PARTY-NOTICES'];
  const unpack = spawnSync('tar', [
    '-xzf', mongoArchive, '-C', mongoStage, '--strip-components=1',
    ...files.map(file => mongoRelease + '/' + file),
  ], { stdio: 'inherit' });
  if (unpack.status !== 0 || !await matches(join(mongoStage, 'bin/mongod'), mongoBinarySha)) {
    throw unpack.error || new Error('The MongoDB server or its license notices could not be verified.');
  }
  await mkdir(mongoDir, { recursive: true });
  for (const file of files) await rename(join(mongoStage, file), join(mongoDir, file.split('/').pop()));
} finally {
  await rm(mongoStage, { recursive: true, force: true });
}

const publicDir = join(root, 'dist');
await mkdir(publicDir, { recursive: true });
await copyFile(join(root, 'src', 'window.js'), join(publicDir, 'dopame-window.js'));
for (const script of ['review.js', 'actions.js', 'markdown.js', 'folder-import.js', 'local-search.js']) {
  await copyFile(join(root, 'src', script), join(publicDir, script));
}
// CES acdev's script framework expects an HTML entry. The actual wiki is
// rendered by the bundled backend, at the app's same-origin root.
await rm(join(publicDir, 'index.html'), { force: true });
await writeFile(join(publicDir, 'dopame-launch.html'),
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>GROWI</title>' +
  '<script>location.replace("/" + location.search + location.hash)</script>' +
  '<a href="/">Open GROWI</a></html>\n');
console.log('Verified GROWI v8.0.13 Linux x86_64 release.');
