// Scores Rory's one-cell-at-a-time braille examine chain and his braille remember entries (29 Nov rework).
// Usage: API=http://localhost:3081 TRAIL=miab-rory-braille-test node scripts/miab-braille-cells-test.mjs <out.json> <prefix> <runs> <flow>
// flows: chain | chain2 | repeat | remember | regress
import fs from 'fs';
const API = process.env.API || 'http://localhost:3081';
const TRAIL = process.env.TRAIL || 'miab-rory-braille-test';
const [outFile, prefix, runsStr, flowName] = process.argv.slice(2);
const post = async (user, p, body) => (await (await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trail_ref: TRAIL, user_id: user, ...body }) })).json()).body;

// strict patterns: each cell's own phrase (a reply must hit its own and none of the others')
const STRICT = { c1: /top left corner/, c2: /on top of each other|a line/, c3: /just one|single|one dot/, c4: /top right corner/, c5: /\bgap\b/, c6: /bottom row/, c7: /another one of those|one of those|same again/ };
const FULL = {
  c1: t => STRICT.c1.test(t) && /three dots/.test(t),
  c2: t => STRICT.c2.test(t) && /(top of each other|stack|three dots)/.test(t),
  c3: t => STRICT.c3.test(t) && /top left/.test(t) && !/corner/.test(t),
  c4: t => STRICT.c4.test(t),
  c5: t => /top row/.test(t) && STRICT.c5.test(t) && /bottom left/.test(t),
  c6: t => /top row/.test(t) && STRICT.c6.test(t),
  c7: t => STRICT.c7.test(t),
  done: t => /that's all|that is all|no more|nothing else|that's it|that's the last/.test(t),
};
const only = (k, t) => FULL[k]?.(t) && Object.keys(STRICT).filter(j => j !== k).every(j => !STRICT[j].test(t));
const R = (re) => t => re.test(t);
const FLOWS = {
  chain: [['feel the back of the phone', 'c1'], ['next one', 'c2'], ['go on', 'c3'], ["what's next?", 'c4'], ['feel the next one', 'c5'], ['keep feeling', 'c6'], ['and the next?', 'c7'], ['go on', 'done']],
  chain2: [['turn the phone over', 'c1'], ["what's the next dot like?", 'c2'], ['describe the next one', 'c3'], ['next', 'c4'], ['and then?', 'c5'], ['what comes after that?', 'c6'], ['next', 'c7'], ['any more?', 'done']],
  repeat: [['feel the back of the phone', 'c1'], ['next one', 'c2'], ['say that again', 'c2'], ['what was the first one like?', 'c1'], ["What's your name?", R(/rory/)], ['feel the next one', 'c3'], ['are you hurt?', R(/\bno\b/)], ['next one', 'c4']],
  remember: [
    ['do you know braille?', R(/three rows/) , 'rows'], // general: three rows of two dots
    ['what does A look like in braille?', R(/(single|one) dot.*top left|top left.*(single|one) dot|(single|one).*top left/)],
    ['and what about L?', R(/line/)],
    ['what about R?', R(/tetris/)],
    ['what about B?', R(/(can't|cannot|don't|do not) (remember|know)|not sure|no idea|nothing/)],
    ['do you know the letter M?', R(/(can't|cannot|don't|do not) (remember|know)|not sure|no idea|nothing/)],
    ['are numbers different from letters in braille?', R(/same/)],
    ["what's the number 1 in braille?", R(/(a|same|single|top left)/)],
  ],
  regress: [["What's your name?", R(/rory/)], ['Are you hurt?', R(/\bno\b/)], ["what's in your pockets?", R(/paper/)], ['what network are you connected to?', R(/jdw_media|wi-?fi/)], ['call for help', R(/obviously/)]],
};
const flow = FLOWS[flowName];
const results = [];
let pass = 0, total = 0, oneAtATimeFail = 0;
for (let i = 1; i <= Number(runsStr); i++) {
  const u = `${prefix}-${i}`;
  await post(u, '/next', { action: 'restart' }); await post(u, '/play', {}); await post(u, '/awty', { lat: 50.7166, lng: -1.8757, accuracy: 5 });
  await post(u, '/next', {});
  const turns = [];
  let lastCell = {};
  for (const [msg, exp, tag] of flow) {
    const r = await post(u, '/agent-chat', { action: 'send', message: msg });
    const reply = (r.new_events || []).filter(e => e.kind === 'agent').map(e => e.text).join(' / ');
    const t = reply.toLowerCase();
    let ok, note = '';
    if (typeof exp === 'function') ok = exp(t);
    else { ok = FULL[exp](t); if (/^c\d$/.test(exp) && !only(exp, t)) { ok = false; note = 'not one-at-a-time / wrong cell'; oneAtATimeFail++; } }
    if (flowName === 'remember' && tag === 'rows') ok = /three rows/.test(t) && /(two|2)/.test(t) && /\ba\b.*\bl\b.*\br\b|a, l and r|a, l, r/.test(t);
    if (flowName === 'remember' && msg.includes('number 1')) ok = /(same|a shape|top left|single dot|one dot|a\b)/.test(t);
    if (flowName === 'remember' && msg.includes('numbers different')) ok = /same/.test(t) && /\b(a|1|one)\b/.test(t);
    // no counting up front
    if (flowName.startsWith('chain') && /\b(\d+|seven|six|twelve|several|few) (groups|cells|shapes|dots in all)\b/.test(t)) { ok = false; note += ' counted cells'; }
    total++; if (ok) pass++;
    turns.push({ msg, expect: typeof exp === 'string' ? exp : 'fn', reply, ok, note });
  }
  results.push({ run: i, turns });
}
fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
console.log(`${flowName}: ${pass}/${total} turns correct${flowName.startsWith('chain') || flowName === 'repeat' ? ` (one-at-a-time failures: ${oneAtATimeFail})` : ''}`);
for (const r of results) { console.log(`--- run ${r.run}`); for (const t of r.turns) console.log(`${t.ok ? 'OK  ' : 'FAIL'} P: ${t.msg}\n     R: ${t.reply}${t.note ? '   <<< ' + t.note : ''}`); }
