#!/usr/bin/env node
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  out({ type: 'init', session_id: 'g1', model: 'gemini-x' });
  out({ type: 'message', role: 'assistant', content: 'Gem', delta: true });
  out({ type: 'message', role: 'assistant', content: 'ini ok', delta: true });
  out({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 'r1', parameters: { command: 'dir' } });
  out({ type: 'tool_result', tool_id: 'r1', status: 'success', output: 'files' });
  out({ type: 'result', status: 'success', stats: { input_tokens: 30, output_tokens: 5 } });
});
