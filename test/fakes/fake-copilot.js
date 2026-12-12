#!/usr/bin/env node
// Fake GitHub Copilot CLI: the prompt arrives as a file path inside -p.
const fs = require('fs');
const i = process.argv.indexOf('-p');
const ask = (process.argv[i + 1] || '').replace(/^"|"$/g, '');
const m = /instructions are in the file (.+?\.md)\./.exec(ask);
const text = m ? fs.readFileSync(m[1], 'utf8') : '';
process.stdout.write(`Copilot here. sawBrain=${text.includes('HIVEMIND SHARED BRAIN')} sawGithub=${text.includes('linked GitHub as @octo')} token=${process.env.GH_TOKEN === 'tok123'} tools=${process.argv.includes('--allow-tool')}\n`);
