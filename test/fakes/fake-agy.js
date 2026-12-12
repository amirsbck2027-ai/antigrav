#!/usr/bin/env node
// Mimics `agy --input-format stream-json --output-format stream-json`.
const args = process.argv.slice(2);
let buf = '';
let delay = 0;
const slow = +process.env.FAKE_SLOW || 0;
const out = (o) => { if (!slow) return process.stdout.write(JSON.stringify(o) + '\n'); delay += slow; setTimeout(() => process.stdout.write(JSON.stringify(o) + '\n'), delay); };
process.stdin.on('data', (d) => {
  buf += d;
  const i = buf.indexOf('\n');
  if (i < 0) return;
  const msg = JSON.parse(buf.slice(0, i));
  buf = buf.slice(i + 1);
  const prompt = String(msg.message.content);
  const resumed = args.includes('--conversation');
  out({ event: 'init', conversation_id: 'conv-9', init: { cwd: process.cwd(), model: 'gemini-4' } });
  out({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Anti' } });
  out({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: `gravity ok sawBrain=${prompt.includes('SHARED BRAIN')} resumed=${resumed} mode=${args.includes('--mode') ? args[args.indexOf('--mode') + 1] : 'none'}` } });
  out({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_info: { name: 'run_command', parameters: { CommandLine: 'git status' } } } });
  out({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_info: { name: 'run_command', parameters: { CommandLine: 'git status' }, output: 'clean' } } });
  out({ event: 'step_update', step_update: { step_index: 3, state: 'DONE', step_type: 'tool', tool_info: { name: 'write_to_file', parameters: { path: 'a.txt' }, output: 'ok' } } });
  out({ event: 'result', result: { conversation_id: 'conv-9', status: 'SUCCESS', usage: { input_tokens: 40, output_tokens: 8, thinking_tokens: 2 } } });
});
// Stream mode: the session ends when stdin closes.
process.stdin.on('end', () => setTimeout(() => process.exit(0), 50));
