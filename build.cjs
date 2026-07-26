// build.cjs — CommonJS (safe even if package.json adds "type": "module")
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const DIST = 'dist';
const isWatch = process.argv.includes('--watch');

async function build() {
  // Clean output
  fs.rmSync(DIST, { recursive: true, force: true });

  const baseConfig = {
    bundle: true,
    target: ['chrome100'],
    jsx: 'automatic',
    jsxImportSource: 'preact',
  };

  // Network interceptor (MAIN world) — IIFE, no chrome.* imports
  const ctx1 = await esbuild.context({
    ...baseConfig,
    entryPoints: ['src/content-main/network-interceptor.ts'],
    outfile: `${DIST}/network-interceptor.js`,
    format: 'iife',
  });

  // Content script (ISOLATED world) — IIFE
  const ctx2 = await esbuild.context({
    ...baseConfig,
    entryPoints: ['src/content/main.ts'],
    outfile: `${DIST}/content.js`,
    format: 'iife',
    loader: { '.css': 'text' },
  });

  // Background service worker — IIFE (no "type": "module" in manifest)
  const ctx3 = await esbuild.context({
    ...baseConfig,
    entryPoints: ['src/background/main.ts'],
    outfile: `${DIST}/background.js`,
    format: 'iife',
  });

  // Popup — ESM
  const ctx4 = await esbuild.context({
    ...baseConfig,
    entryPoints: ['src/popup/main.ts'],
    outfile: `${DIST}/popup/main.js`,
    format: 'esm',
  });

  // Options — ESM
  const ctx5 = await esbuild.context({
    ...baseConfig,
    entryPoints: ['src/options/main.ts'],
    outfile: `${DIST}/options/main.js`,
    format: 'esm',
    loader: { '.css': 'text' },
  });

  if (isWatch) {
    await Promise.all([ctx1.watch(), ctx2.watch(), ctx3.watch(), ctx4.watch(), ctx5.watch()]);
    console.log('Watching for changes...');
  } else {
    // One-shot build
    await Promise.all([ctx1.rebuild(), ctx2.rebuild(), ctx3.rebuild(), ctx4.rebuild(), ctx5.rebuild()]);
    await Promise.all([ctx1.dispose(), ctx2.dispose(), ctx3.dispose(), ctx4.dispose(), ctx5.dispose()]);
  }

  // Copy static files
  fs.mkdirSync(`${DIST}/popup`, { recursive: true });
  fs.mkdirSync(`${DIST}/options`, { recursive: true });
  fs.cpSync('icons', `${DIST}/icons`, { recursive: true });
  fs.copyFileSync('src/popup/index.html', `${DIST}/popup/index.html`);
  fs.copyFileSync('src/popup/styles.css', `${DIST}/popup/styles.css`);
  fs.copyFileSync('src/options/index.html', `${DIST}/options/index.html`);
  fs.copyFileSync('src/options/styles.css', `${DIST}/options/styles.css`);

  if (!isWatch) {
    console.log('Build complete.');
  }
}

build().catch(err => {
  console.error(err);
  process.exit(1);
});
