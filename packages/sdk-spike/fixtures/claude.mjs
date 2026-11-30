import { createInterface } from 'node:readline';
const emit = data => process.stdout.write(`${JSON.stringify(data)}\n`);
const session = '11111111-1111-4111-8111-111111111111';
const lines = createInterface({input: process.stdin});
lines.on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    emit({type: 'control_response', response: {subtype: 'success', request_id: message.request_id,
      response: {commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: ['default']}}});
  }
  if (message.type === 'user') {
    emit({type: 'stream_event', session_id: session, uuid: crypto.randomUUID(), parent_tool_use_id: null,
      event: {type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: 'Offline reply'}}});
    if (process.env.SPIKE_MODE === 'hang') return;
    emit({type: 'result', subtype: 'success', is_error: false, result: 'Offline reply', session_id: session,
      uuid: crypto.randomUUID(), duration_ms: 1, duration_api_ms: 0, num_turns: 1, total_cost_usd: 0,
      usage: {input_tokens: 1, output_tokens: 2}, modelUsage: {}, permission_denials: []});
  }
});
lines.on('close', () => process.exit(0));
