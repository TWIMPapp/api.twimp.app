// Live-ish timeline test against a local API (file-mode chats). Fast-forwards by backdating the saved
// chat's startedAt (players never have an offset). Usage:
//   API=http://localhost:3077 TRAIL=miab-rory-local-test CHATS=/tmp/tl-dev/chats node scripts/miab-timeline-test.mjs <runPrefix> <runs>
import fs from 'fs';
import path from 'path';
const API = process.env.API || 'http://localhost:3077';
const TRAIL = process.env.TRAIL || 'miab-rory-local-test';
const CHATS = process.env.CHATS || '/tmp/tl-dev/chats';
const [prefix, runsStr] = process.argv.slice(2);
const post = async (user, p, body) => (await (await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trail_ref: TRAIL, user_id: user, ...body }) })).json()).body;
const chatFile = u => fs.readdirSync(CHATS).map(f => path.join(CHATS, f)).find(f => path.basename(f).startsWith(`${u}__${TRAIL}__`));
import { execFileSync } from 'child_process';
const setAge = (u, minutes) => { if (process.env.AGE_WITH_STORE) { execFileSync('npx', ['tsx', 'scripts/miab-age-chat.ts', u, TRAIL, String(minutes)], { stdio: 'pipe' }); return; } const f = chatFile(u); const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.startedAt = Date.now() - minutes * 60000; fs.writeFileSync(f, JSON.stringify(c)); };
const agentLines = r => (r.new_events || []).filter(e => e.kind === 'agent').map(e => e.text);
const out = [];
for (let i = 1; i <= Number(runsStr); i++) {
  const u = `${prefix}-${i}`;
  await post(u, '/next', { action: 'restart' }); await post(u, '/play', {}); await post(u, '/awty', { lat: 50.7166, lng: -1.8757, accuracy: 5 });
  await post(u, '/next', {}); await post(u, '/agent-chat', { action: 'history' });
  const step = async (label, fn) => { const r = await fn(); out.push({ run: i, label, lines: agentLines(r) }); console.log(`[${i}] ${label}\n   -> ${agentLines(r).join('\n   -> ') || '(nothing)'}`); return r; };
  const send = (m) => step(`P: ${m}`, () => post(u, '/agent-chat', { action: 'send', message: m }));
  const tick = (l) => step(`TICK ${l}`, () => post(u, '/agent-chat', { action: 'tick' }));
  await send("What's your name?");
  setAge(u, 20); await tick('at 20 min (expect nothing)');
  await send('Are you hurt?');
  setAge(u, 31);
  if (i % 2 === 1) await send('Can you hear anything else?'); else await tick('at 31 min, idle');   // alt: player message vs idle poll
  await send("What's the back of the phone like?");
  await tick('at 31 min again (expect nothing: already fired)');
  setAge(u, 41); await send('Are you hurt?');
  setAge(u, 46); await tick('at 46 min, idle');
  await send('What apps are on your phone?');
  await tick('final (expect nothing)');
}
fs.writeFileSync(`/tmp/tl-dev/${prefix}.json`, JSON.stringify(out, null, 1));
