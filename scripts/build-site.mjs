import {cpSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dest = resolve(root, 'output/site');
// Publish only runtime assets. Keep development files and test output off the site.
rmSync(dest, {force:true, recursive:true});
for (const path of [
  'index.html', 'restore.html', 'css/style.css', 'js/domain.js', 'js/restore.js',
  'js/game.js', 'js/audio.js', 'js/models.js', 'js/scene3d.js',
  'vendor/three.bundle.js', 'vendor/THREE-LICENSE.txt', 'LICENSE'
]) {
  const file = resolve(dest, path);
  mkdirSync(dirname(file), {recursive:true});
  cpSync(resolve(root, path), file);
}
writeFileSync(resolve(dest, '_headers'), `/*
  Cache-Control: no-cache, no-transform
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; connect-src 'self' https://mantledb.sh; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'
  X-Content-Type-Options: nosniff
`);
