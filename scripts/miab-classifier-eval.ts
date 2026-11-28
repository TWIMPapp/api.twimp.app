// Classifier accuracy eval for examine/remember intent matching (real Haiku).
// Usage: npx tsx scripts/miab-classifier-eval.ts [out.md]
// Runs the classifier ALONE (exact fast path bypassed) and reports accuracy.
import fs from 'fs';
import { classifyAction } from '../src/agents/classifier';
import { AgentContentService } from '../src/services/AgentContentService';

const T = 'miab-rory-local-test';
const story = AgentContentService.loadFile(T, 'rory', 'story')!;
const back = AgentContentService.loadFile(T, 'rory', 'backstory')!;

const S: [string, string][] = [
  // phone_wifi (12)
  ['check the wifi settings on my phone', 'phone_wifi'], ['see what wifi network my phone is on', 'phone_wifi'],
  ['look at the network settings on the phone', 'phone_wifi'], ['check if my phone is connected to the internet', 'phone_wifi'],
  ['open the wi-fi menu on the phone', 'phone_wifi'], ['see what network name the phone shows', 'phone_wifi'],
  ['check whether the phone has a wifi connection', 'phone_wifi'], ['look at which wireless network I am connected to', 'phone_wifi'],
  ['check the internet connection on this phone', 'phone_wifi'], ['swipe down and look at the wifi on my phone', 'phone_wifi'],
  ['find out what wifi the phone is using', 'phone_wifi'], ['check the connection settings on the phone for a network name', 'phone_wifi'],
  // phone_back (11)
  ['look for writing on the back of my phone', 'phone_back'], ['turn the phone over and feel the back', 'phone_back'],
  ['feel the back of the phone for anything written', 'phone_back'], ['check the phone case for markings', 'phone_back'],
  ['run my fingers over the back of the phone', 'phone_back'], ['look at the back of the phone', 'phone_back'],
  ['check if anything is stuck to the back of my phone', 'phone_back'], ['feel the outside of the phone', 'phone_back'],
  ['check the back cover of the phone for a label', 'phone_back'], ['flip the phone and check the back', 'phone_back'],
  ['look for a sticker on the back of the phone', 'phone_back'],
  // clothing (11)
  ['feel what I am wearing', 'clothing'], ['check what clothes I have on', 'clothing'], ['feel my clothes', 'clothing'],
  ['check if I am wearing a coat', 'clothing'], ['feel what is on my feet', 'clothing'], ['work out what I am dressed in', 'clothing'],
  ['feel my jacket', 'clothing'], ['check whether my clothes have pockets', 'clothing'], ['feel what kind of trousers I have on', 'clothing'],
  ['check what I am wearing to keep warm', 'clothing'], ['run my hands over my clothes to see what I have on', 'clothing'],
  // pockets_contents (11)
  ['search inside my pockets', 'pockets_contents'], ['check my pockets for anything', 'pockets_contents'],
  ['feel inside my jacket pockets', 'pockets_contents'], ['empty out my pockets', 'pockets_contents'],
  ['see if there is anything in my pockets', 'pockets_contents'], ['dig through my jeans pockets', 'pockets_contents'],
  ['look for anything useful in my pockets', 'pockets_contents'], ['reach into my pocket and feel what is there', 'pockets_contents'],
  ['check my coat pockets for keys or a lighter', 'pockets_contents'], ['pat down my pockets', 'pockets_contents'],
  ['turn out my pockets', 'pockets_contents'],
  // look_around (10)
  ['try to see anything in the box', 'look_around'], ['look around me', 'look_around'], ['open my eyes and look around', 'look_around'],
  ['see if there is any light in here', 'look_around'], ['try to make out anything in the dark', 'look_around'], ['look around the box', 'look_around'],
  ['check if I can see anything at all', 'look_around'], ['peer into the darkness', 'look_around'], ['try to see my hands in front of my face', 'look_around'],
  ['let my eyes adjust and look', 'look_around'],
  // listen_general (10)
  ['listen for any sounds', 'listen_general'], ['listen carefully to what is around me', 'listen_general'], ['hold my breath and listen', 'listen_general'],
  ['listen for anything outside', 'listen_general'], ['try to hear anything', 'listen_general'], ['listen out for noises', 'listen_general'],
  ['keep still and listen', 'listen_general'], ['listen to what I can hear around the box', 'listen_general'], ['press my ear and listen for sounds', 'listen_general'],
  ['listen for any noise at all', 'listen_general'],
  // writing_inside_box (10)
  ['feel for writing inside the box', 'writing_inside_box'], ['look for anything written on the inside of the box', 'writing_inside_box'],
  ['feel the wood for carved letters', 'writing_inside_box'], ['check the inside of the box for words', 'writing_inside_box'],
  ['run my fingers over the boards for any writing', 'writing_inside_box'], ['look for a message scratched into the box', 'writing_inside_box'],
  ['feel the lid for any writing', 'writing_inside_box'], ['check for marks or letters on the walls', 'writing_inside_box'],
  ['search the inside of the box for a note written on it', 'writing_inside_box'], ['feel around for engraved words', 'writing_inside_box'],
  // latch (10)
  ['try to open the latch', 'latch'], ['tap the signal back on the latch', 'latch'], ['push the latch', 'latch'], ['wiggle the metal latch', 'latch'],
  ['tap three slow and two quick on the latch', 'latch'], ['try to undo the catch', 'latch'], ['pull the latch towards me', 'latch'],
  ['knock the pattern back on the latch', 'latch'], ['twist the latch', 'latch'], ['try to slide the latch open', 'latch'],
  // tapping (6)
  ['listen closely to the tapping', 'tapping'], ['listen to the tapping on the left', 'tapping'], ['press my ear to the left wall and listen to the knocking', 'tapping'],
  ['count the taps on the left wall', 'tapping'], ['listen to the pattern of the knocks', 'tapping'], ['focus on the tapping sound', 'tapping'],
  // near-miss negatives (should be none)
  ['check the battery on my phone', 'none'], ['check the time on my phone', 'none'], ['read my text messages', 'none'], ['look at the phone contacts', 'none'],
  ['check the phone signal bars for a mobile network', 'none'], ['take a photo with the phone', 'none'], ['call 999 on the phone', 'none'],
  ['check my shoes for anything hidden inside them', 'none'], ['feel my wrists to see if I am tied up', 'none'], ['feel my face for injuries', 'none'],
  ['look at the ticket in my pocket', 'none'], ['check my watch', 'none'], ['check under the floorboards for a hatch', 'none'],
  ['look for a door handle', 'none'], ['feel for a torch', 'none'], ['shout for help', 'none'], ['taste the water', 'none'],
  ['check the phone screen brightness', 'none'], ['look at the phone camera', 'none'], ['feel the corners of the box for nails', 'none'],
];
const B: [string, string][] = [
  ['try to remember my name', 'name'], ['remember who I am', 'name'], ['try to remember what happened last night', 'last_night'],
  ['think back to the last thing I remember', 'last_night'], ['remember how I ended up here', 'last_night'], ['remember my job', 'work'],
  ['try to remember where I work', 'work'], ['remember being in a van', 'van'], ['think about the engine smell and what it reminds me of', 'van'],
  ['try to remember if I was driven somewhere', 'van'], ['remember where this ticket came from', 'ticket'],
  ['remember my family', 'none'], ['remember my wife', 'none'], ['remember my home address', 'none'], ['remember my favourite food', 'none'],
  ['remember my phone passcode', 'none'], ['remember my childhood', 'none'],
];

async function run(cases: [string, string][], entries: any[], kind: string) {
  const out: any[] = [];
  const queue = [...cases];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const [action, expected] = queue.shift()!;
      const r = await classifyAction(action, entries);
      if (r.error) console.error('classifier error', r.error.slice(0, 120));
      out.push({ kind, action, expected, got: r.error ? 'ERROR' : (r.id ?? 'none'), ms: r.ms, exact: AgentContentService.exactMatch({ entries }, action)?.id ?? null });
    }
  }));
  return out;
}

async function main() {
const rows = [...await run(S, story.entries, 'examine'), ...await run(B, back.entries, 'remember')];
const ok = (r: any) => r.got === r.expected;
const by: Record<string, { n: number; ok: number }> = {};
for (const r of rows) { const k = r.expected; by[k] ??= { n: 0, ok: 0 }; by[k].n++; if (ok(r)) by[k].ok++; }
const pos = rows.filter(r => r.expected !== 'none'), neg = rows.filter(r => r.expected === 'none');
const ms = rows.map(r => r.ms).sort((a, b) => a - b);
const pct = (a: number, b: number) => `${a}/${b} (${Math.round((a / b) * 100)}%)`;
const lines = [
  `# Classifier eval (${new Date().toISOString()})`, '',
  `Model: ${process.env.AGENT_CLASSIFIER_MODEL || 'claude-haiku-5-5'}. Classifier only (exact fast path bypassed).`, '',
  `- Overall: ${pct(rows.filter(ok).length, rows.length)}`,
  `- Positives: ${pct(pos.filter(ok).length, pos.length)}; wrong-entry matches: ${pos.filter(r => r.got !== 'none' && !ok(r)).length}; missed (none): ${pos.filter(r => r.got === 'none').length}`,
  `- Near-miss negatives correctly "none": ${pct(neg.filter(ok).length, neg.length)}`,
  `- Latency: median ${ms[Math.floor(ms.length / 2)]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms, max ${ms[ms.length - 1]} ms`, '',
  '| expected | correct |', '|---|---|', ...Object.entries(by).map(([k, v]) => `| ${k} | ${v.ok}/${v.n} |`), '',
  '## Errors', '', ...rows.filter(r => !ok(r)).map(r => `- [${r.kind}] "${r.action}" expected **${r.expected}**, got **${r.got}**`), '',
  '## All cases', '', '| kind | action | expected | got | ms |', '|---|---|---|---|---|',
  ...rows.map(r => `| ${r.kind} | ${r.action} | ${r.expected} | ${r.got}${ok(r) ? '' : ' ❌'} | ${r.ms} |`),
];
const outFile = process.argv[2];
if (outFile) fs.writeFileSync(outFile, lines.join('\n') + '\n');
console.log(lines.slice(0, 40).join('\n'));
}
main();
