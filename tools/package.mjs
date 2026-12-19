// Build dist/balloon-patrol.tar.gz: the game, its assets, only the Three.js files it
// imports, and the Raspberry Pi launcher. Usage: node tools/package.mjs
import { readFileSync, existsSync, mkdirSync, readdirSync, statSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const three = join(root, 'node_modules', 'three');

function resolveImport(spec, from) {
  if (spec === 'three') return join(three, 'build', 'three.module.js');
  if (spec.startsWith('three/addons/')) return join(three, 'examples', 'jsm', spec.slice('three/addons/'.length));
  if (spec.startsWith('.')) return resolve(dirname(from), spec);
  throw new Error(`cannot resolve import '${spec}' in ${relative(root, from)}`);
}

// Walk static imports from the game's entry point.
const seen = new Set();
const stack = [join(root, 'src', 'main.js')];
const importRe = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]/g;
while (stack.length) {
  const file = stack.pop();
  if (seen.has(file)) continue;
  if (!existsSync(file)) throw new Error(`missing ${relative(root, file)}`);
  seen.add(file);
  for (const m of readFileSync(file, 'utf8').matchAll(importRe)) stack.push(resolveImport(m[1] ?? m[2], file));
}

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const assets = walk(join(root, 'assets')).filter((p) => !p.includes(`${join('assets', 'dials')}`));
const files = [
  join(root, 'index.html'),
  ...[...seen],
  ...assets,
].map((p) => relative(root, p)).sort();
for (const f of files) {
  if (f.startsWith('..')) throw new Error(`file outside the project: ${f}`);
}

const dist = join(root, 'dist');
const stage = join(dist, 'stage');
const top = join(stage, 'balloon-patrol');
rmSync(stage, { recursive: true, force: true });
for (const f of files) {
  mkdirSync(dirname(join(top, f)), { recursive: true });
  copyFileSync(join(root, f), join(top, f));
}
const piFiles = ['start.sh', 'install.sh', 'icon.png', 'README-PI.txt'];
for (const f of piFiles) copyFileSync(join(root, 'tools', 'pi', f), join(top, f));
copyFileSync(join(root, 'tools', 'serve.py'), join(top, 'serve.py'));
for (const f of ['start.sh', 'install.sh']) chmodSync(join(top, f), 0o755);

const out = join(dist, 'balloon-patrol.tar.gz');
execFileSync('tar', ['-czf', out, '-C', stage, 'balloon-patrol'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
rmSync(stage, { recursive: true, force: true });
console.log(`${files.length + piFiles.length + 1} files, ${(statSync(out).size / 1e6).toFixed(1)} MB -> ${relative(root, out)}`);
