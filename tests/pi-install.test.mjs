// node --test tests/ — the Pi menu installer (tools/pi/install.sh).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('../tools/pi/install.sh', import.meta.url).pathname;

// Copy install.sh into a game folder called `name`, with HOME set to a scratch directory.
function setUp(name) {
  const root = mkdtempSync(join(tmpdir(), 'bp-install-'));
  const game = join(root, name);
  mkdirSync(game);
  copyFileSync(script, join(game, 'install.sh'));
  const env = { ...process.env, HOME: join(root, 'home') };
  delete env.XDG_DATA_HOME;
  const entry = join(root, 'home', '.local', 'share', 'applications', 'balloon-patrol.desktop');
  const run = (...args) => spawnSync('sh', [join(game, 'install.sh'), ...args], { env, encoding: 'utf8' });
  return { root, game, entry, run };
}

test('install writes a menu entry pointing at the folder, quoted for spaces', (t) => {
  const { root, game, entry, run } = setUp('balloon patrol');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(entry, 'utf8');
  assert.match(text, /^\[Desktop Entry\]\n/);
  assert.ok(text.includes(`\nExec="${game}/start.sh"\n`), text);
  assert.ok(text.includes(`\nIcon=${game}/icon.png\n`), text);
  assert.ok(text.includes('\nCategories=Game;\n'), text);
  assert.ok(text.includes('\nTerminal=false\n'), text);
});

test('remove deletes the entry', (t) => {
  const { root, entry, run } = setUp('bp');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run().status, 0);
  assert.ok(existsSync(entry));
  assert.equal(run('remove').status, 0);
  assert.ok(!existsSync(entry));
});

test('a folder name the Exec line cannot carry is refused, writing nothing', (t) => {
  const { root, entry, run } = setUp('bp$x');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Move the folder/);
  assert.ok(!existsSync(entry));
});

test('an unknown argument is a usage error', (t) => {
  const { root, run } = setUp('bp');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run('bogus').status, 2);
});

test('the shell scripts parse', () => {
  for (const f of ['install.sh', 'start.sh']) {
    execFileSync('sh', ['-n', new URL(`../tools/pi/${f}`, import.meta.url).pathname]);
  }
});
