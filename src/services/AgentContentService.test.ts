import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
process.env.AGENT_CONTENT_DIR = path.join(process.cwd(), 'src/data/agent-content');
process.env.AGENT_MODEL_PROVIDER = 'stub'; // never call the classifier from unit tests
const { AgentContentService: S } = await import('./AgentContentService.ts');

S.classify = async () => ({ id: null, ms: 0 });
// Use the Grok Bot sample control trail: miab-rory-local-test is Ross's to edit freely.
const T = 'miab-rory-writing-control';
const story = S.loadFile(T, 'rory', 'story');
const back = S.loadFile(T, 'rory', 'backstory');
const byId = (f: any, id: string) => f.entries.find((e: any) => e.id === id);

test('normalise strips case, spacing, punctuation and leading articles', () => {
    assert.equal(S.normalise('  The   LID! '), 'lid');
    assert.equal(S.normalise('a latch'), 'latch');
});

test('ids are unique and every entry has check + text', () => {
    for (const f of [story, back]) {
        const ids = f!.entries.map((e: any) => e.id);
        assert.equal(new Set(ids).size, ids.length);
        for (const e of f!.entries) assert.ok(e.check && e.text, e.id);
    }
});

test('exact fast path matches check or example only', () => {
    assert.equal(S.exactMatch(story, 'Can you see anything?')?.id, 'look_around');
    assert.equal(S.exactMatch(story, 'check your pockets')?.id, 'pockets_contents');
    assert.equal(S.exactMatch(story, 'what are you wearing')?.id, 'clothing');
    assert.equal(S.exactMatch(story, 'is there anything written on the back of your phone')?.id, 'phone_back');
    assert.equal(S.exactMatch(story, 'ceiling fan'), undefined);
});

test('gated chain: tapping -> latch -> van memory', () => {
    assert.equal(S.gate(byId(story, 'latch'), [], 'nothing there').locked, true);
    assert.equal(S.gate(byId(back, 'van'), [], "I can't remember").locked, true);
    assert.deepEqual(S.gate(byId(story, 'tapping'), [], 'nothing there').setFlags, ['heard_tap']);
    const latch = S.gate(byId(story, 'latch'), ['heard_tap'], 'nothing there');
    assert.equal(latch.hit, true);
    assert.deepEqual(latch.setFlags, ['latch_open']);
    assert.ok(S.gate(byId(back, 'van'), ['heard_tap', 'latch_open'], "I can't remember").text.startsWith('A white van'));
});

test('empty response counts as a miss', () => {
    const r = S.gate({ id: 'x', check: 'c', text: '  ' } as any, [], 'nothing there');
    assert.equal(r.hit, false);
    assert.equal(r.text, 'nothing there');
    const l = S.gate({ id: 'y', check: 'c', text: 'ok', requires: ['f'], locked_text: '' } as any, [], 'nothing there');
    assert.equal(l.locked, false);
    assert.equal(l.text, 'nothing there');
});

test('miss returns the miss text', async () => {
    const r = await S.lookup(back, 'remember my family', [], "I can't remember", { trailRef: 't', agentId: 'rory', kind: 'backstory' });
    assert.equal(r.text, "I can't remember");
    assert.equal(r.hit, false);
});

test('step-by-step chain: only the next step is ever a candidate (requires + sets + unless)', () => {
    const step = (n: number): any => ({ id: `s${n}`, check: 'feel the next one', text: `cell ${n}`, ...(n > 1 ? { requires: [`d${n - 1}`] } : {}), unless: [`d${n}`], sets: [`d${n}`] });
    const file: any = { entries: [step(1), step(2), step(3), { id: 'done', check: 'feel the next one', text: 'that is all', requires: ['d3'] }] };
    const ids = (flags: string[]) => S.candidates(file, flags)!.entries.map((e: any) => e.id);
    assert.deepEqual(ids([]), ['s1']);
    assert.deepEqual(ids(['d1']), ['s2']);
    assert.deepEqual(ids(['d1', 'd2']), ['s3']);
    assert.deepEqual(ids(['d1', 'd2', 'd3']), ['done']);
    assert.equal(S.gate(file.entries[0], ['d1'], 'miss').hit, false); // switched off once done
});

test('locked entries with locked_text stay matchable; locked without it are dropped', () => {
    const file: any = { entries: [
        { id: 'a', check: 'c', text: 't', requires: ['f'], locked_text: 'not yet' },
        { id: 'b', check: 'c', text: 't', requires: ['f'] },
        { id: 'c', check: 'c', text: 't' },
    ] };
    assert.deepEqual(S.candidates(file, [])!.entries.map((e: any) => e.id), ['a', 'c']);
    assert.deepEqual(S.candidates(file, ['f'])!.entries.map((e: any) => e.id), ['a', 'b', 'c']);
});

test('isVagueSearch catches blanket searches but not a single named place', () => {
    const yes = [
        'check everywhere',
        'check everything',
        'search the whole box',
        'search the entire box',
        'look all over',
        'anything on you?',
        'anything on you',
        'OK, check everything in the box, the walls, the floor, anything on you, check everywhere',
        'check the walls, the floor and the lid',
        'check everything in the box',
    ];
    const no = [
        'check your pockets',
        'is there anything in your pockets',
        'check everything in your pockets',
        'search inside my pockets for anything',
        'check the floor',
        'feel the walls',
        'feel the floor of the box beneath me',
        'look around',
        'can you see anything',
        "what's under you",
        'are you sure?',
        'check the walls and the floor',
        'look at the back of my phone',
        'feel what I am wearing',
    ];
    for (const s of yes) assert.equal(S.isVagueSearch(s), true, s);
    for (const s of no) assert.equal(S.isVagueSearch(s), false, s);
});

test('lookup does not match or deny a blanket search, even if an entry could exact-match a listed place', async () => {
    // local-test seed includes pockets, walls and floor
    const local = S.loadFile('miab-rory-local-test', 'rory', 'story');
    const braille = S.loadFile('miab-rory-braille-test', 'rory', 'story');
    assert.ok(local && braille);
    const classified: string[] = [];
    S.classify = async (action: string) => { classified.push(action); return { id: 'pockets_contents', ms: 0 }; };
    const cases = [
        'check everywhere',
        'check everything',
        'search the whole box',
        'OK, check everything in the box, the walls, the floor, anything on you, check everywhere',
        'anything on you?',
    ];
    for (const trail of [local, braille]) {
        for (const action of cases) {
            const r = await S.lookup(trail, action, [], 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' });
            assert.equal(r.method, 'vague', action);
            assert.equal(r.vague, true, action);
            assert.equal(r.hit, false, action);
            assert.equal(r.locked, false, action);
            assert.equal(r.entry, undefined, action);
            assert.deepEqual(r.setFlags, []);
            assert.equal(r.text, 'The request is too vague to check.');
            assert.notEqual(r.text, 'nothing there');
        }
        // player's blanket message still blocks a narrowed action
        const r = await S.lookup(trail, 'search inside my pockets for anything', [], 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' }, { player: 'check everywhere' });
        assert.equal(r.method, 'vague');
        assert.equal(r.hit, false);
        assert.deepEqual(r.setFlags, []);
    }
    assert.equal(classified.length, 0, 'classifier must not be called for a vague search');
    S.classify = async () => ({ id: null, ms: 0 });
});

test('a specific place still matches after vague-search handling', async () => {
    const local = S.loadFile('miab-rory-local-test', 'rory', 'story');
    const pockets = await S.lookup(local, 'check your pockets', [], 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' });
    assert.equal(pockets.method, 'exact');
    assert.equal(pockets.hit, true);
    assert.equal(pockets.entry, 'pockets_contents');
    assert.deepEqual(pockets.setFlags, ['found_ticket']);
    assert.match(pockets.text, /folded bit of paper/);

    const floor = await S.lookup(local, 'check the floor', [], 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' });
    // "check the floor" may not exact-match (example is "feel the floor"); that's fine if not vague
    assert.notEqual(floor.method, 'vague');

    const walls = await S.lookup(local, 'feel the walls', [], 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' });
    assert.equal(walls.method, 'exact');
    assert.equal(walls.hit, true);
    assert.equal(walls.entry, 'walls');

    const back = await S.lookup(local, 'look at or feel the back or outside case of my phone', [], 'nothing there', { trailRef: 't', agentId: 'rory', kind: 'story' });
    assert.equal(back.method, 'exact');
    assert.equal(back.entry, 'back_cell_1');
    assert.equal(back.hit, true);
});

test('isChainAdvance and isChainRepeat recognise Ross\'s phrasing', () => {
    const yes = ['L. Next', 'Next', 'next', 'OK, what did you find?', 'what did you find?', 'Move on to the next one', 'move on', "what's next", 'keep going', 'keep feeling', 'go on', 'what have you found', 'the next one along'];
    const no = ['look at the back of my phone', 'check your pockets', 'are you sure?', 'next to the wall', 'feel the floor'];
    for (const s of yes) assert.equal(S.isChainAdvance(s), true, s);
    for (const s of no) assert.equal(S.isChainAdvance(s), false, s);
    assert.equal(S.isChainRepeat('say that again'), true);
    assert.equal(S.isChainRepeat('what was the last one'), true);
    assert.equal(S.isChainRepeat('L. Next'), false);
});

test('braille chain: next/move on/what did you find always advance, never re-serve a given cell', async () => {
    const story = S.loadFile('miab-rory-local-test', 'rory', 'story');
    assert.ok(story);
    // Hostile classifier always re-picks cell 2 if it is still a candidate — the bug Ross hit.
    S.classify = async () => ({ id: 'back_cell_2', ms: 0 });
    const log = { trailRef: 't', agentId: 'rory', kind: 'story' as const };
    let flags: string[] = [];
    let revealed: string[] = [];
    const run = async (action: string, player?: string) => {
        const r = await S.lookup(story, action, flags, 'nothing there', log, { player: player || action }, Infinity, revealed);
        if (r.hit) {
            flags = [...new Set([...flags, ...r.setFlags])];
            if (r.entry && r.method !== 'repeat') revealed = [...new Set([...revealed, r.entry])];
        }
        return r;
    };
    const r1 = await run('look at or feel the back or outside case of my phone');
    assert.equal(r1.entry, 'back_cell_1');
    assert.equal(r1.hit, true);

    const prompts: [string, string][] = [
        ['feel the next raised dot pattern along on the back of my phone', "That could be the letter F, what's the next one along?"],
        ['feel the next raised dot pattern along on the back of my phone', 'L. Next'],
        ['feel around', 'OK, what did you find?'],
        ['feel the next raised dot pattern after the second one on the back of my phone', 'Move on to the next one'],
        ['x', "what's next"],
        ['x', 'keep going'],
        ['x', 'next one'],
    ];
    const wantIds = ['back_cell_2', 'back_cell_3', 'back_cell_4', 'back_cell_5', 'back_cell_6', 'back_cell_7', 'back_cells_done'];
    const wantSnips = ['a line', 'just one', 'top right corner', 'the top row, then a gap', 'top row and bottom row', 'another one of those', "That's all of them."];
    for (let i = 0; i < wantIds.length; i++) {
        const r = await run(prompts[i][0], prompts[i][1]);
        assert.equal(r.entry, wantIds[i], `step ${wantIds[i]} from "${prompts[i][1]}" got ${r.entry} (${r.method}): ${r.text}`);
        assert.equal(r.hit, true, wantIds[i]);
        assert.ok(r.text.includes(wantSnips[i]), r.text);
    }
    const again = await run('next one', 'next');
    assert.equal(again.entry, 'back_cells_done');
    assert.notEqual(again.entry, 'back_cell_2');
    const rep = await run('say that again', 'say that again');
    assert.equal(rep.entry, 'back_cell_7');
    assert.equal(rep.method, 'repeat');
    assert.deepEqual(rep.setFlags, []);
    S.classify = async () => ({ id: null, ms: 0 });
});

test('flagsFromHits recovers a missing cell flag so the next cell opens', async () => {
    const story = S.loadFile('miab-rory-local-test', 'rory', 'story');
    const rec = S.flagsFromHits(['back_cell_1_felt'], [
        { outcome: 'hit', matched_id: 'back_cell_1', sets: ['back_cell_1_felt'], flags_after: ['back_cell_1_felt'] },
        { outcome: 'hit', matched_id: 'back_cell_2', sets: ['back_cell_2_felt'], flags_after: ['back_cell_1_felt', 'back_cell_2_felt'] },
    ]);
    assert.ok(rec.flags.includes('back_cell_2_felt'));
    assert.deepEqual(rec.revealedIds, ['back_cell_1', 'back_cell_2']);
    S.classify = async () => ({ id: 'back_cell_2', ms: 0 });
    const r = await S.lookup(
        story,
        'feel the next raised dot pattern along on the back of my phone',
        rec.flags,
        'nothing there',
        { trailRef: 't', agentId: 'rory', kind: 'story' },
        { player: 'L. Next' },
        Infinity,
        rec.revealedIds
    );
    assert.equal(r.entry, 'back_cell_3');
    assert.equal(r.hit, true);
    assert.ok(r.text.includes('just one'));
    assert.notEqual(r.entry, 'back_cell_2');
    S.classify = async () => ({ id: null, ms: 0 });
});
