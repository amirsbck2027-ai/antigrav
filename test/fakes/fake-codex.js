#!/usr/bin/env node
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  if (process.env.FAKE_FAIL) { process.stderr.write('ERROR: You have hit your usage limit.\n'); process.exit(1); }
  out({ type: 'thread.started', thread_id: 'th-1' });
  out({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'ls' } });
  out({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'ls', aggregated_output: 'a b', exit_code: 0 } });
  out({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex here. BRAIN:NOTE not-a-marker-midline\nBRAIN:DONE T1' } });
  out({ type: 'turn.completed', usage: { input_tokens: 200, output_tokens: 20 } });
});
