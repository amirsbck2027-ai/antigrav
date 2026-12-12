#!/usr/bin/env node
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  if (process.env.FAKE_DEAD) {
    process.stderr.write('Warning: 256-color support not detected.\nYOLO mode is enabled. All tool calls will be automatically approved.\nRipgrep is not available. Falling back to GrepTool.\nAn unexpected critical error occurred: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google\n\nIf you are using a Google Cloud or Enterprise account, set GOOGLE_CLOUD_PROJECT and try again. ' + 'x'.repeat(900) + '\n');
    process.exit(1);
  }
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  out({ type: 'init', session_id: 'g1', model: 'gemini-x' });
  out({ type: 'message', role: 'assistant', content: 'Gem', delta: true });
  out({ type: 'message', role: 'assistant', content: 'ini ok', delta: true });
  out({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 'r1', parameters: { command: 'dir' } });
  out({ type: 'tool_result', tool_id: 'r1', status: 'success', output: 'files' });
  out({ type: 'result', status: 'success', stats: { input_tokens: 30, output_tokens: 5 } });
});
