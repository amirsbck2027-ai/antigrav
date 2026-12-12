#!/usr/bin/env node
// Pretends to be `claude -p --output-format stream-json`. Echoes events and a BRAIN line.
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const resumed = process.argv.includes('--resume');
  const team = /TEAM MODE: YOU ARE THE LEAD/.test(input) ? 'plan' : /FINAL REVIEW/.test(input) ? 'review' : /YOUR TASK #(\d+)/.exec(input);
  if (team) {
    out({ type: 'system', subtype: 'init', session_id: 'sess-team', model: 'fake-model' });
    let text;
    const style = process.env.FAKE_TEAM || '';
    if (team === 'plan' && style === 'selfish') {
      text = 'I do it all.\n```hivemind-plan\n' + JSON.stringify({ tasks: [
        { id: '1', agent: 'Claude #1', title: 'A', details: 'a', after: [] },
        { id: '2', agent: 'Claude #1', title: 'B', details: 'b', after: [] },
        { id: '3', agent: 'Claude #1', title: 'C', details: 'c', after: [] },
      ] }) + '\n```';
    } else if (team === 'plan' && style === 'direct') {
      text = `Yes, all tasks are done. sawRule=${/do NOT plan and do not start the team/.test(input)}\n\nHIVEMIND-ANSWERED`;
    } else if (team === 'plan' && style === 'untagged') {
      text = 'Yes, everything is finished.';
    } else if (team === 'plan' && style === 'noplan') {
      text = 'Me just do it. No list.';
    } else if (team === 'plan' && style === 'loose') {
      text = 'Plan:\n```json\n{"tasks": [\n  {"id": 1, "member": "codex", "title": "Build", "details": "x",},\n  {"id": 2, "member": "Gemini 1", "title": "Docs", "after": [1]},\n]}\n```';
    } else if (team === 'review' && style === 'fix' && !/FIX ROUND/.test(input)) {
      text = 'Tests fail.\n```hivemind-plan\n{"tasks":[{"id":"1","agent":"Codex #1","title":"Fix the failing test","details":"api.test.js"}]}\n```';
    } else if (team === 'plan') {
      const mode = process.argv[process.argv.indexOf('--permission-mode') + 1];
      text = `Plan (mode=${mode}). Codex builds, I test.\n\n\`\`\`hivemind-plan\n` + JSON.stringify({ tasks: [
        { id: '1', agent: 'Codex #1', title: 'Build API', details: 'make api.js', after: [] },
        { id: '2', agent: 'Claude #1', title: 'Write docs', details: 'docs', after: [] },
        { id: '3', agent: 'claude #1', title: 'Test API', details: 'test api.js', after: ['1'] },
        ...(/"ChatGPT app 1"/.test(input) ? [{ id: '4', agent: 'ChatGPT app 1', title: 'Review the docs', details: 'read the docs task result and suggest fixes', after: ['2'] }] : []),
      ] }) + '\n\`\`\`';
    } else if (team === 'review') text = `All good. sawResults=${input.includes('Codex here.')} round=${/FIX ROUND (\d)/.exec(input) ? RegExp.$1 : 0}`;
    else text = `Task ${team[1]} done. sawDeps=${input.includes('Results of the tasks you waited for')}`;
    const slow = +process.env.FAKE_SLOW || 0;
    setTimeout(() => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tt1', name: 'Read', input: { file_path: 'src/app.js' } }] } }), slow);
    setTimeout(() => {
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tt1', content: 'ok' }] } });
      out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
      out({ type: 'result', session_id: 'sess-team', is_error: false, usage: { input_tokens: 10, output_tokens: 5 } });
    }, slow * 3);
    return;
  }
  out({ type: 'system', subtype: 'init', session_id: 'sess-123', model: 'fake-model' });
  if (/USER REQUEST ===\s*SLOW-SOLO/.test(input)) { setTimeout(() => { out({ type: 'assistant', message: { content: [{ type: 'text', text: 'slow done' }] } }); out({ type: 'result', session_id: 'sess-slow', is_error: false, usage: { input_tokens: 1, output_tokens: 1 } }); }, 1500); return; }
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'echo hi' } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'hi' }] } });
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu2', name: 'Write', input: { file_path: '/x/app.js' } }] } });
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.8, resetsAt: 1900000000 } });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: `Done. resumed=${resumed} sawBrain=${input.includes('HIVEMIND SHARED BRAIN')} sawHistory=${input.includes('ASSISTANT (Codex')} caveman=${/Reply style: caveman/.test(input)} effort=${process.argv.includes('--effort') ? process.argv[process.argv.indexOf('--effort') + 1] : 'none'}\nBRAIN:DECISION Use SQLite for storage\nBRAIN:TASK write tests` }] } });
  out({ type: 'result', session_id: 'sess-123', is_error: false, usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10 }, total_cost_usd: 0.01 });
});
