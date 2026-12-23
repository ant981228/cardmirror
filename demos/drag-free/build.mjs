// Builds the drag-free selection demo into one self-contained HTML
// file: `node demos/drag-free/build.mjs [output.html]`.
//
// The demo imports the app's real modules. The format commands live in
// a module that reaches most of the app, so the bundle is a few
// megabytes; fonts and the spellcheck dictionary are left out (the
// page falls back to system fonts, and nothing in it spellchecks).
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const out = path.resolve(process.argv[2] ?? path.join(here, 'dist', 'CardMirror drag-free demos.html'));

const result = await build({
  entryPoints: [path.join(here, 'main.ts')],
  absWorkingDir: repo,
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  write: false,
  outdir: path.join(here, 'dist'),
  logLevel: 'warning',
  define: {
    'import.meta.env.DEV': 'false',
    'import.meta.env.PROD': 'true',
    'import.meta.env.MODE': '"production"',
    'import.meta.env': '{}',
  },
  loader: {
    '.woff2': 'empty',
    '.woff': 'empty',
    '.ttf': 'empty',
    '.wasm': 'empty',
    '.aff': 'empty',
    '.dic': 'empty',
    '.svg': 'dataurl',
    '.png': 'dataurl',
  },
});

const js = result.outputFiles.find((f) => f.path.endsWith('.js'))?.text ?? '';
const css = result.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
// A closing script tag inside the bundle would end the inline script.
const safeJs = js.replace(/<\/script/gi, '<\\/script');
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CardMirror: selecting and formatting without dragging</title>
<style>${css}</style>
</head>
<body>
<script>${safeJs}</script>
</body>
</html>
`;
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`${out}\n${(html.length / 1e6).toFixed(2)} MB (script ${(js.length / 1e6).toFixed(2)}, styles ${(css.length / 1e6).toFixed(2)})`);
