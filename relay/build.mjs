// Copies the phone remote page into public/ for the relay. The desktop app serves the same
// files itself on the home network.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SOURCES = {
  'index.html': '../renderer/remote/index.html', 'app.js': '../renderer/remote/app.js', 'app.css': '../renderer/remote/app.css',
  'manifest.json': '../renderer/remote/manifest.json', 'icon.svg': '../renderer/remote/icon.svg',
  'icon-180.png': '../renderer/remote/icon-180.png', 'icon-512.png': '../renderer/remote/icon-512.png',
  'logos.js': '../renderer/logos.js', 'markdown.js': '../renderer/markdown.js',
};
const HEADERS = `/*
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Cache-Control: no-cache
`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.join(here, 'public');
  fs.mkdirSync(out, { recursive: true });
  for (const [name, src] of Object.entries(SOURCES)) fs.copyFileSync(path.join(here, src), path.join(out, name));
  fs.writeFileSync(path.join(out, '_headers'), HEADERS);
  console.log(`Copied ${Object.keys(SOURCES).length} files to public/`);
}
