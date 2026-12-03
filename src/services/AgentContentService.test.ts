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

const { splitSegments } = await import('../agents/segments.ts');
test('splitSegments splits on | into ordered trimmed messages, generic for any text', () => {
    assert.deepEqual(splitSegments('One. | Two. |Three.'), ['One.', 'Two.', 'Three.']);
    assert.deepEqual(splitSegments('No delimiter here.'), ['No delimiter here.']);
    assert.deepEqual(splitSegments('A || B |'), ['A', 'B']);
    assert.deepEqual(splitSegments(''), ['']);
});

const { typingDelayMs } = await import('../agents/segments.ts');
test('typingDelayMs is base + per-char, capped, from config', () => {
    const t = { base_ms: 600, per_char_ms: 30, max_ms: 4000 };
    assert.equal(typingDelayMs('', t), 600);
    assert.equal(typingDelayMs('x'.repeat(10), t), 900);
    assert.equal(typingDelayMs('x'.repeat(1000), t), 4000);
});
test('gate carries delay_seconds from the entry (hit and locked), generic', () => {
    const hit = S.gate({ id: 'a', check: 'c', text: 't', delay_seconds: 5 } as any, [], 'miss');
    assert.equal(hit.delaySeconds, 5);
    const locked = S.gate({ id: 'a', check: 'c', text: 't', requires: ['f'], locked_text: 'no', delay_seconds: 2 } as any, [], 'miss');
    assert.equal(locked.delaySeconds, 2);
    assert.equal(S.gate({ id: 'a', check: 'c', text: 't' } as any, [], 'miss').delaySeconds, undefined);
});
