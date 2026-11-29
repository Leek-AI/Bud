import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '..');
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const requested = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const targets = requested.length ? requested : ['firefox', 'chrome'];
const validTargets = new Set(['firefox', 'chrome']);

for (const target of targets) {
  if (!validTargets.has(target)) {
    console.error(`Unknown build target: ${target}`);
    process.exit(1);
  }
}

const common = {
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['firefox115', 'chrome116'],
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
};

async function copyStatic(target, outdir) {
  await cp(path.join(root, 'src/popup/index.html'), path.join(outdir, 'popup.html'));
  await cp(path.join(root, 'assets/icons'), path.join(outdir, 'icons'), { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(root, 'manifests', `${target}.json`), 'utf8'));
  manifest.version = packageJson.version;
  await writeFile(path.join(outdir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

async function buildTarget(target) {
  const outdir = path.join(root, 'dist', target);
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });

  await build({
    ...common,
    entryPoints: [path.join(root, 'src/background/index.ts')],
    outfile: path.join(outdir, 'background.js'),
  });
  await build({
    ...common,
    entryPoints: [path.join(root, 'src/popup/main.ts')],
    outfile: path.join(outdir, 'popup.js'),
  });
  await copyStatic(target, outdir);
  console.log(`Built ${target}: ${path.relative(root, outdir)}`);
}

for (const target of targets) {
  await buildTarget(target);
}
