import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const digest = '536b6f2d02ec30dc30ff95369b745a6a957f6d0ba35a287f4a2a97a112f8cbe8';
const assets = join(root, '.runtime-assets');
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

async function download(path) {
  const repository = 'growilabs/growi';
  const tokenResponse = await fetch('https://auth.docker.io/token?' + new URLSearchParams({
    service: 'registry.docker.io',
    scope: 'repository:' + repository + ':pull',
  }));
  if (!tokenResponse.ok) throw new Error('Docker Hub token request failed: HTTP ' + tokenResponse.status);
  const { token } = await tokenResponse.json();
  const layer = await fetch('https://registry-1.docker.io/v2/' + repository + '/blobs/sha256:' + digest, {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(720_000),
  });
  if (!layer.ok || !layer.body) throw new Error('GROWI release download failed: HTTP ' + layer.status);
  await pipeline(Readable.fromWeb(layer.body), createWriteStream(path, { flags: 'wx' }));
}

await mkdir(assets, { recursive: true });
if (!await matches(target, digest)) {
  const temporary = target + '.partial-' + process.pid;
  try {
    const localArchive = process.env.GROWI_RELEASE_ARCHIVE;
    if (localArchive) await copyFile(localArchive, temporary);
    else await download(temporary);
    if (!await matches(temporary, digest)) throw new Error('GROWI release layer does not match the pinned SHA-256.');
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
    const response = await fetch('https://deb.debian.org/debian/pool/main/o/openssl/' + opensslPackage, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error('OpenSSL dependency download failed: HTTP ' + response.status);
    await writeFile(temporary, Buffer.from(await response.arrayBuffer()));
    if (!await matches(temporary, opensslHash)) throw new Error('OpenSSL package does not match the pinned SHA-256.');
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

await copyFile(join(root, 'src', 'window.js'), join(assets, 'dopame-window.js'));
await copyFile(join(root, 'src', 'unix-listen.cjs'), join(assets, 'unix-listen.cjs'));
await copyFile(join(root, 'src', 'review.js'), join(assets, 'review.js'));
await copyFile(join(root, 'src', 'actions.js'), join(assets, 'actions.js'));
console.log('Verified GROWI v8.0.13 Linux x86_64 release.');
