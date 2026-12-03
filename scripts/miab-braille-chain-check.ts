// Deterministic check (no model, exact-match path only) that the braille examine chain serves one cell per
// examine, in order, and that remember entries resolve. Run: npx tsx scripts/miab-braille-chain-check.ts
import assert from 'node:assert/strict';
process.env.AGENT_STORE = 'file';
process.env.AGENT_MODEL_PROVIDER = 'stub';
(async () => {
    const { AgentContentService: S } = await import('../src/services/AgentContentService');
    const { applyBraille } = await import('./miab-braille-content');
    S.classify = async () => ({ id: null, ms: 0 });
    const base = { entries: [{ id: 'phone_back', check: 'x', text: 'old' }, { id: 'phone_back_dots', check: 'y', text: 'old dots' }, { id: 'clothing', check: 'feel clothes', text: 'jeans' }] };
    const { story, backstory } = applyBraille(base, { entries: [{ id: 'name', check: 'remember my name', text: 'Rory.' }] });
    assert.ok(!story.entries.some((e: any) => e.id === 'phone_back_dots' || e.id === 'phone_back'));
    let flags: string[] = [];
    const run = async (a: string) => { const r = await S.lookup(story, a, flags, 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' }); if (r.hit) flags = [...new Set([...flags, ...r.setFlags])]; return r; };
    const want = ['top left corner of a box', 'a line', 'just one', 'top right corner', 'the top row, then a gap', 'top row and bottom row', 'another one of those'];
    assert.equal((await run('feel the back of the phone')).entry, 'back_cell_1');
    for (let i = 1; i < 7; i++) { const r = await run(['next one', 'go on', "what's next"][i % 3]); assert.equal(r.entry, `back_cell_${i + 1}`, `cell ${i + 1}`); assert.ok(r.text.includes(want[i]), r.text); }
    const done = await run('next one'); assert.equal(done.entry, 'back_cells_done');
    assert.equal((await run('next one')).entry, 'back_cells_done'); // stays "done"
    // groups 1 / 3 / 2 / 1 : the bigger space comes before cells 2, 5 and 7 only
    const gap = story.entries.filter((e: any) => /bigger space/.test(e.text)).map((e: any) => e.id);
    assert.deepEqual(gap, ['back_cell_2', 'back_cell_5', 'back_cell_7']);
    // remember
    const rem = async (a: string) => (await S.lookup(backstory, a, [], "I can't remember", { trailRef: 't', agentId: 'rory', kind: 'backstory' })).text;
    assert.match(await rem('do you know braille'), /three rows of two dots.*same symbols.*A, L and R/);
    assert.match(await rem('what does R look like in braille'), /Tetris/);
    assert.match(await rem('are numbers different from letters in braille'), /A shape is also 1/);
    assert.equal(await rem('what does B look like in braille'), "I can't remember");
    // Ross's stuck session: a classifier that always returns back_cell_2 must not stall the chain.
    S.classify = async () => ({ id: 'back_cell_2', ms: 0 });
    flags = [];
    let revealed: string[] = [];
    const run2 = async (action: string, player: string) => {
        const r = await S.lookup(story, action, flags, 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' }, { player }, Infinity, revealed);
        if (r.hit) {
            flags = [...new Set([...flags, ...r.setFlags])];
            if (r.entry && r.method !== 'repeat') revealed = [...new Set([...revealed, r.entry])];
        }
        return r;
    };
    assert.equal((await run2('feel the back of the phone', 'feel the back of the phone')).entry, 'back_cell_1');
    const phrases: [string, string][] = [
        ["That could be the letter F, what's the next one along?", 'back_cell_2'],
        ['L. Next', 'back_cell_3'],
        ['OK, what did you find?', 'back_cell_4'],
        ['Move on to the next one', 'back_cell_5'],
        ["what's next", 'back_cell_6'],
        ['keep going', 'back_cell_7'],
        ['next', 'back_cells_done'],
    ];
    for (const [player, id] of phrases) {
        const r = await run2('feel the next raised dot pattern along on the back of my phone', player);
        assert.equal(r.entry, id, `${player} -> ${r.entry} (${r.method}) ${r.text}`);
        assert.ok(r.hit);
    }
    const stuck = await run2('feel the next raised dot pattern after the second one on the back of my phone', 'Move on to the next one');
    assert.equal(stuck.entry, 'back_cells_done');
    console.log('braille chain + remember checks ok');

})().catch(e => { console.error(e); process.exit(1); });
