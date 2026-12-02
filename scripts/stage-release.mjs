import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const digest = '536b6f2d02ec30dc30ff95369b745a6a957f6d0ba35a287f4a2a97a112f8cbe8';
const assets = join(root, '.runtime-assets');
const target = join(assets, 'growi-v8.0.13-linux-amd64.tar.gz');

async function matches(path) {
  const hash = createHash('sha256');
  try {
    for await (const data of createReadStream(path)) hash.update(data);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return hash.digest('hex') === digest;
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
if (!await matches(target)) {
  const temporary = target + '.partial-' + process.pid;
  try {
    const localArchive = process.env.GROWI_RELEASE_ARCHIVE;
    if (localArchive) await copyFile(localArchive, temporary);
    else await download(temporary);
    if (!await matches(temporary)) throw new Error('GROWI release layer does not match the pinned SHA-256.');
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
await copyFile(join(root, 'src', 'window.js'), join(assets, 'dopame-window.js'));
await copyFile(join(root, 'src', 'unix-listen.cjs'), join(assets, 'unix-listen.cjs'));
await copyFile(join(root, 'src', 'review.js'), join(assets, 'review.js'));
await copyFile(join(root, 'src', 'actions.js'), join(assets, 'actions.js'));
console.log('Verified GROWI v8.0.13 Linux x86_64 release.');
