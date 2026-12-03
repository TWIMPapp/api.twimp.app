// Live Rory replay of the braille examine chain (real model). File store only; does not touch live chats.
// Usage: AGENT_STORE=file npx tsx scripts/miab-braille-live-replay.ts
process.env.AGENT_STORE = 'file';
import assert from 'node:assert/strict';
import { getAgent } from '../src/agents/registry';
import { newChatState, runAgentTurn } from '../src/services/AgentChatService';

const TRAIL = 'miab-rory-local-test';
const prompts = [
    'Feel the back of your phone, is there anything there?',
    "That could be the letter F, what's the next one along?",
    'L. Next',
    'OK, what did you find?',
    'Move on to the next one',
    "what's next",
    'keep going',
    'next',
];
const want = [
    'top left corner of a box',
    'a line',
    'just one',
    'top right corner',
    'the top row, then a gap',
    'top row and bottom row',
    'another one of those',
    "That's all of them.",
];
const wantIds = ['back_cell_1', 'back_cell_2', 'back_cell_3', 'back_cell_4', 'back_cell_5', 'back_cell_6', 'back_cell_7', 'back_cells_done'];

(async () => {
    const agent = await getAgent('rory');
    if (!agent) throw new Error('rory persona not found');
    const chat = newChatState('braille-replay', TRAIL, agent, -1);
    chat.flags = [];
    const seen: string[] = [];
    for (let i = 0; i < prompts.length; i++) {
        const r = await runAgentTurn({
            agent, trailRef: TRAIL, chat, text: prompts[i],
            getFlags: () => chat.flags || [],
            addFlags: (f) => { chat.flags = [...new Set([...(chat.flags || []), ...f])]; return chat.flags; },
        });
        if (!r.ok) throw new Error((r as any).message);
        const examineHits = r.debug.filter(d => d.tool === 'examine' && d.outcome === 'hit');
        const lastHit = examineHits[examineHits.length - 1];
        const agentLine = [...r.newEvents].reverse().find(e => e.kind === 'agent')?.text || '';
        console.log(`\n--- turn ${i + 1}: ${JSON.stringify(prompts[i])} ---`);
        console.log('flags:', chat.flags);
        console.log('debug:', r.debug.map(d => `${d.tool} ${d.method} ${d.matched_id} ${d.outcome}`).join(' | ') || '(none)');
        console.log('Rory:', agentLine);
        assert.ok(lastHit, `turn ${i + 1} had no examine hit`);
        assert.equal(lastHit.matched_id, wantIds[i], `turn ${i + 1} expected ${wantIds[i]}, got ${lastHit.matched_id}`);
        if (i >= 2) assert.notEqual(lastHit.matched_id, 'back_cell_2', 'cell 2 must not be re-served');
        const hay = `${lastHit.result || ''} ${agentLine}`;
        assert.ok(hay.toLowerCase().includes(want[i].toLowerCase()) || (wantIds[i] === 'back_cells_done' && /all of them/i.test(hay)),
            `turn ${i + 1} text missing "${want[i]}": ${hay}`);
        seen.push(lastHit.matched_id!);
    }
    console.log('\nLIVE REPLAY OK:', seen.join(' -> '));
})().catch(e => { console.error(e); process.exit(1); });
