import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
process.env.AGENT_CONTENT_DIR = path.join(process.cwd(), 'src/data/agent-content');
const { AgentContentService: S } = await import('./AgentContentService.ts');

const story = S.load('miab-rory-local-test', 'rory', 'story');
const back = S.load('miab-rory-local-test', 'rory', 'backstory');

test('normalise strips case, spacing, punctuation and leading articles', () => {
    assert.equal(S.normalise('  The   LID! '), 'lid');
    assert.equal(S.normalise('a latch'), 'latch');
});

test('examine hit returns text verbatim, alias works, miss says nothing there', () => {
    const r = S.lookup(story, 'the walls', [], 'nothing there');
    assert.equal(r.hit, true);
    assert.ok(r.text.startsWith('Rough planks'));
    assert.equal(S.lookup(story, 'Ceiling', [], 'nothing there').entry, 'lid');
    assert.deepEqual(S.lookup(story, 'ceiling fan', [], 'nothing there'), { hit: false, locked: false, text: 'nothing there', setFlags: [] });
});

test('gated chain: tapping -> latch -> van memory', () => {
    assert.equal(S.lookup(story, 'latch', [], 'nothing there').locked, true);
    assert.equal(S.lookup(back, 'van', [], "I can't remember").locked, true);
    const tap = S.lookup(story, 'tapping', [], 'nothing there');
    assert.deepEqual(tap.setFlags, ['heard_tap']);
    const latch = S.lookup(story, 'latch', ['heard_tap'], 'nothing there');
    assert.equal(latch.hit, true);
    assert.deepEqual(latch.setFlags, ['latch_open']);
    const van = S.lookup(back, 'van', ['heard_tap', 'latch_open'], "I can't remember");
    assert.equal(van.hit, true);
    assert.ok(van.text.startsWith('A white van'));
});

test('remember miss', () => {
    assert.equal(S.lookup(back, 'family', [], "I can't remember").text, "I can't remember");
});
