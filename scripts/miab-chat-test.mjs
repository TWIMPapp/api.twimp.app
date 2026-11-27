// Drives a local /agent-chat conversation end to end and writes a transcript.
// Usage: node scripts/miab-chat-test.mjs <user_id> <out.md> "msg1" "msg2" ...
// Needs the local harness on :3001 (see docs/man-in-a-box README).
import fs from 'fs';
const API = process.env.API || 'http://localhost:3001';
const TRAIL = process.env.TRAIL || 'miab-rory-local-test';
const [user, out, ...msgs] = process.argv.slice(2);
const post = async (p, body) => (await (await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trail_ref: TRAIL, user_id: user, ...body }) })).json()).body;

await post('/next', { action: 'restart' });
const play = await post('/play', {});
const arrive = await post('/awty', { lat: 50.7166, lng: -1.8757, accuracy: 5 }); // arrive at the pier (task 0)
let n = await post('/next', {}); // information -> agent
if (n?.task?.type !== 'agent') { console.error('did not reach agent step', JSON.stringify(play), JSON.stringify(arrive), JSON.stringify(n)); process.exit(1); }
const label = { player: 'PLAYER', agent: 'RORY', narration: 'NARRATION', system: 'SYSTEM' };
const fmt = e => `**${label[e.kind]}${e.tool ? ` (${e.tool}: "${e.tool_input}")` : ''}:** ${e.text}`;
const h = await post('/agent-chat', { action: 'history' });
const lines = [`# Transcript: ${user}`, '', `Trail: \`${TRAIL}\``, '', ...h.events.map(fmt)];
let meta = '';
const stats = [];
for (const m of msgs) {
  const r = await post('/agent-chat', { action: 'send', message: m });
  if (!r.ok) { lines.push(`**ERROR:** ${r.message}`); continue; }
  meta = `${r.provider} / ${r.model}`;
  lines.push(...r.new_events.map(fmt));
  if (r.usage) { lines.push(`<sub>${r.latency_ms} ms, ${r.usage.model_calls} call(s), in ${r.usage.input_tokens} / out ${r.usage.output_tokens} tokens</sub>`); stats.push([r.latency_ms, r.usage.input_tokens, r.usage.output_tokens]); }
}
const again = await post('/agent-chat', { action: 'history' });
lines.push('', `---`, `Model: ${meta}. History after reload: ${again.events.length} events (same as live: ${again.events.length === lines.filter(l => l.startsWith('**') && !l.startsWith('**ERROR')).length}). Turns left: ${again.turns_left}.`);
if (stats.length) { const avg = i => Math.round(stats.reduce((a, s) => a + s[i], 0) / stats.length); lines.push(`Per turn (n=${stats.length}): avg ${avg(0)} ms (max ${Math.max(...stats.map(s => s[0]))}), avg in ${avg(1)} / out ${avg(2)} tokens.`); }
fs.writeFileSync(out, lines.join('\n\n') + '\n');
console.log(lines.join('\n'));
