import { writeFileSync } from 'node:fs';

const emit = data => process.stdout.write(`${JSON.stringify(data)}\n`);
writeFileSync(process.env.SPIKE_CAPTURE, JSON.stringify({args: process.argv.slice(2), envKeys: Object.keys(process.env)}));
process.stdin.resume();
process.stdin.on('end', () => {
  emit({type: 'thread.started', thread_id: '22222222-2222-4222-8222-222222222222'});
  emit({type: 'turn.started'});
  if (process.env.SPIKE_MODE === 'hang') { setInterval(() => {}, 1000); return; }
  if (process.env.SPIKE_MODE === 'fail') { emit({type: 'turn.failed', error: {message: 'Synthetic failure'}}); return; }
  emit({type: 'item.completed', item: {id: 'example-message', type: 'agent_message', text: 'Offline reply'}});
  emit({type: 'turn.completed', usage: {input_tokens: 1, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 2, reasoning_output_tokens: 0}});
});
