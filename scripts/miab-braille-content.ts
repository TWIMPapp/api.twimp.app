// Braille clue content for Rory (29 Nov 2026 rework). Persona has NO braille rule; the clue is an
// examine chain (one cell per examine, via requires/sets/unless flags) plus remember entries.
//   npx tsx scripts/miab-braille-content.ts dev  <trail_ref> <out_dir>   write story/backstory JSON from the live rows (read-only on Supabase)
//   npx tsx scripts/miab-braille-content.ts live <trail_ref>             apply to the live Supabase rows (re-reads them first; revisions kept)
// Cells (UEB, no capital/number signs): f(1,2,4) l(1,2,3) a(1) d(1,4,5) m(1,3,4) x(1,3,4,6) x(1,3,4,6), grouped 1 / 3 / 2 / 1.
import fs from 'fs';
import path from 'path';
import { AgentStore } from '../src/services/AgentStore';
import type { AgentContentEntry } from '../src/agents/types';

const CHECK_FIRST = 'look at or feel the back or outside case of my phone';
const CHECK_NEXT = 'feel the next raised dot shape along the back of my phone';
const FIRST_EX = ['is there anything written on the back of your phone', 'turn the phone over', 'what does the phone case look like', 'feel the back of the phone', "what's on the back of the phone", 'feel the dots on the back of the phone'];
const NEXT_EX = ['next one', "what's next", 'go on', 'feel the next one', 'keep feeling', 'what about the next one', 'and the next', 'feel along the dots', 'next', 'move on', 'move on to the next one', 'keep going', 'what did you find', 'what did you find?', "what's the next one", 'the next one along', 'feel further along'];

// Ross's wording (t1825u), close to verbatim. "A bigger space" marks the gaps between the groups 1 / 3 / 2 / 1.
const CELLS = [
    'The back is smooth, cheap plastic. Wait, there are tiny raised dots, like braille. The first one is like the top left corner of a box, three dots.',
    'Then a bigger space. Second is a line, three dots on top of each other.',
    'Next, just one, top left.',
    'Then top right corner of a box.',
    'Then a bigger space... um... the top row, then a gap, and the bottom left.',
    'Then... top row and bottom row.',
    'A bigger space, then another one of those.',
];
const DONE = "That's all of them.";

export function chain(): AgentContentEntry[] {
    const out: AgentContentEntry[] = CELLS.map((text, i) => {
        const n = i + 1;
        const e: AgentContentEntry = {
            id: `back_cell_${n}`, check: n === 1 ? CHECK_FIRST : CHECK_NEXT, examples: n === 1 ? FIRST_EX : NEXT_EX, text,
            unless: [`back_cell_${n}_felt`], sets: [`back_cell_${n}_felt`],
        };
        if (n > 1) e.requires = [`back_cell_${n - 1}_felt`];
        return e;
    });
    out.push({ id: 'back_cells_done', check: CHECK_NEXT, examples: NEXT_EX, text: DONE, requires: [`back_cell_${CELLS.length}_felt`] });
    return out;
}

export function rememberEntries(): AgentContentEntry[] {
    return [
        { id: 'braille_general', check: 'remember what I know about braille', examples: ['do you know braille', 'can you read braille', 'what do you know about braille', 'how does braille work', 'do you know any braille'],
          text: 'Braille comes in cells of three rows of two dots. Letters and numbers use the same symbols. I only remember three letters: A, L and R.' },
        { id: 'braille_a', check: 'remember what the letter A looks like in braille', examples: ['what does A look like in braille', 'do you know the letter A in braille'],
          text: 'A is a single dot, top left.' },
        { id: 'braille_l', check: 'remember what the letter L looks like in braille', examples: ['what does L look like in braille', 'do you know the letter L in braille'],
          text: "L is a line. I can't remember which side, but it looks like an l." },
        { id: 'braille_r', check: 'remember what the letter R looks like in braille', examples: ['what does R look like in braille', 'do you know the letter R in braille'],
          text: 'R is three dots in a line with the middle one on the other side. I only remember it because I once had to write my name and the shape reminded me of Tetris.' },
        { id: 'braille_numbers', check: 'remember whether numbers in braille look different from letters', examples: ['are numbers different from letters in braille', 'how do you write numbers in braille', 'what is the number 1 in braille'],
          text: 'Numbers use the same symbols as letters. The A shape is also 1.' },
    ];
}

const dropIds = new Set(['phone_back', 'phone_back_dots']);
export function applyBraille(story: any, backstory: any) {
    const s = JSON.parse(JSON.stringify(story)), b = JSON.parse(JSON.stringify(backstory));
    const stripOld = (es: any[]) => es.filter(e => !dropIds.has(e.id) && !e.id.startsWith('back_cell') && e.id !== 'back_cells_done');
    const at = Math.max(0, s.entries.findIndex((e: any) => e.id === 'phone_back'));
    const kept = stripOld(s.entries);
    const insertAt = Math.min(at, kept.length);
    s.entries = [...kept.slice(0, insertAt), ...chain(), ...kept.slice(insertAt)];
    b.entries = [...stripOld(b.entries).filter((e: any) => !e.id.startsWith('braille_')), ...rememberEntries()];
    return { story: s, backstory: b };
}

(async () => {
    const [mode, trail, outDir] = process.argv.slice(2);
    if (!mode) return;
    const st = await AgentStore.getContent(trail, 'rory', 'story'), bs = await AgentStore.getContent(trail, 'rory', 'backstory');
    if (!st.found || !bs.found) throw new Error('rows not found');
    const r = applyBraille(st.content, bs.content);
    if (mode === 'dev') {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'rory.story.json'), JSON.stringify(r.story, null, 2));
        fs.writeFileSync(path.join(outDir, 'rory.backstory.json'), JSON.stringify(r.backstory, null, 2));
        console.log('wrote', outDir);
    } else if (mode === 'live') {
        await AgentStore.saveContent(trail, 'rory', 'story', r.story);
        await AgentStore.saveContent(trail, 'rory', 'backstory', r.backstory);
        console.log('applied to', trail, 'story', r.story.entries.length, 'backstory', r.backstory.entries.length);
    }
})().catch(e => { console.error(e); process.exit(1); });
