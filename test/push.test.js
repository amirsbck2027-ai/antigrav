// Every channel the window listens to must be allowed in preload.js, or hive.on throws and the rest
// of the window's script (start-up included) never runs.
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const pre = fs.readFileSync(path.join(root, 'src/preload.js'), 'utf8');
const allowed = new Set(JSON.parse(pre.match(/const PUSH = (\[[^\]]*\])/)[1].replace(/'/g, '"')));
const missing = [];
for (const f of fs.readdirSync(path.join(root, 'renderer')).filter((x) => x.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(root, 'renderer', f), 'utf8');
  for (const m of src.matchAll(/hive\.on\(\s*'([^']+)'/g)) if (!allowed.has(m[1])) missing.push(`${f}: ${m[1]}`);
}
const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
for (const m of main.matchAll(/send\(\s*'(push:[^']+)'/g)) if (!allowed.has(m[1])) missing.push(`main.js sends ${m[1]}`);
if (missing.length) { console.error('Channels missing from preload.js PUSH:\n  ' + missing.join('\n  ')); process.exit(1); }
console.log('push channels ok');
