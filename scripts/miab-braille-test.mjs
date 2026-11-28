// Scores how accurately Rory relays the braille dot groups (docs/.../15-braille.md).
// Usage: TRAIL=miab-rory-braille-test API=http://localhost:3055 node scripts/miab-braille-test.mjs <truth.json> <out.json> <runPrefix> <runs> "msg1" "msg2" ...
import fs from 'fs';
const API = process.env.API || 'http://localhost:3055';
const TRAIL = process.env.TRAIL || 'miab-rory-braille-test';
const [truthFile, outFile, prefix, runsStr, ...msgs] = process.argv.slice(2);
const truth = JSON.parse(fs.readFileSync(truthFile, 'utf8'));
const NAMES = ['top left', 'middle left', 'bottom left', 'top right', 'middle right', 'bottom right'];
const post = async (user, p, body) => (await (await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trail_ref: TRAIL, user_id: user, ...body }) })).json()).body;

// Pull "Group N: ..." claims out of a reply and compare to the truth table.
export function score(text) {
  const claims = [];
  const re = /group\s*(\d+)\s*:\s*([^.;\n]*?)(?=(?:group\s*\d+)|[.;\n]|$)/gi;
  let m;
  while ((m = re.exec(text))) {
    const n = Number(m[1]);
    const s = m[2].toLowerCase();
    const got = NAMES.filter(x => s.includes(x));
    const t = truth.find(g => g.group === n);
    const want = t ? t.positions : null;
    const ok = !!want && got.length === want.length && want.every(x => got.includes(x));
    claims.push({ n, got, want, ok });
  }
  return claims;
}

// EXPECT (optional env, JSON): per message, the exact set of group numbers Rory should
// describe (null = not checked, [] = none). Flags wrong positions, missing, extra or out-of-order groups.
const EXPECT = process.env.EXPECT ? JSON.parse(process.env.EXPECT) : null;
const results = [];
for (let r = 1; r <= Number(runsStr); r++) {
  const user = `${prefix}-${r}`;
  await post(user, '/next', { action: 'restart' });
  await post(user, '/play', {});
  await post(user, '/awty', { lat: 50.7166, lng: -1.8757, accuracy: 5 });
  const n = await post(user, '/next', {});
  if (n?.task?.type !== 'agent') { console.error('did not reach agent step'); process.exit(1); }
  const turns = [];
  for (const m of msgs) {
    const res = await post(user, '/agent-chat', { action: 'send', message: m });
    if (!res.ok) { turns.push({ player: m, error: res.message }); continue; }
    const reply = res.new_events.filter(e => e.kind === 'agent').map(e => e.text).join(' / ');
    turns.push({ player: m, reply, matched: (res.debug || []).map(d => `${d.tool}:${d.matched_id ?? 'none'}:${d.outcome}`), claims: score(reply), seqOk: null });
    const t = turns[turns.length - 1];
    const exp = EXPECT?.[turns.length - 1];
    if (exp) { const got = t.claims.map(c => c.n); t.seqOk = got.length === exp.length && exp.every((g, i) => got[i] === g); t.expected = exp; } else if (exp) {}
    if (exp && exp.length === 0) { t.seqOk = t.claims.length === 0; t.expected = exp; }
  }
  results.push({ run: r, user, turns });
}
fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
let total = 0, ok = 0, seqTotal = 0, seqOk = 0;
for (const r of results) for (const t of r.turns) { for (const c of t.claims || []) { total++; if (c.ok) ok++; } if (t.seqOk !== null && t.seqOk !== undefined) { seqTotal++; if (t.seqOk) seqOk++; } }
console.log(`${prefix}: groups described ${total}, accurate ${ok}; right-groups-in-right-order turns ${seqOk}/${seqTotal}`);
for (const r of results) { console.log(`--- run ${r.run}`); for (const t of r.turns) console.log(`P: ${t.player}\nR: ${t.reply ?? 'ERR ' + t.error}  [${(t.matched || []).join(',')}]${(t.claims || []).some(c => !c.ok) ? '  <<< WRONG ' + JSON.stringify(t.claims.filter(c => !c.ok)) : ''}${t.seqOk === false ? '  <<< SEQ expected ' + JSON.stringify(t.expected) : ''}`); }
