import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-'));
process.env.AGENT_CONTENT_DIR = dir;
process.env.AGENT_STORE = 'file';
process.env.AGENT_MODEL_PROVIDER = 'stub';
const { elapsedMinutes, dueTimeline } = await import('./AgentTimeline.ts');
const { AgentContentService: S } = await import('./AgentContentService.ts');

const file = {
    entries: [
        { id: 'late', check: '', text: 'late one', after_minutes: 45 },
        { id: 'goods', check: '', text: 'footsteps', after_minutes: 30, sets: ['heard_goods'] },
        { id: 'gated', check: '', text: 'needs flag', after_minutes: 10, requires: ['f'] },
        { id: 'empty', check: '', text: '  ', after_minutes: 1 },
        { id: 'nominutes', check: '', text: 'no time' },
        { id: 'zero', check: '', text: 'at once', after_minutes: 0 },
    ],
} as any;

test('elapsed minutes counts from startedAt and honours the editor offset', () => {
    assert.equal(elapsedMinutes({ startedAt: 0 }, 90_000), 1.5);
    assert.equal(elapsedMinutes({ startedAt: 0, clockOffsetMs: 30 * 60000 }, 60_000), 31);
    assert.equal(elapsedMinutes({ startedAt: 1000 }, 0), 0); // never negative
});

test('due timeline: nothing before the time, due after, earliest first', () => {
    assert.deepEqual(dueTimeline(file, [], [], 29.9).map(e => e.id), ['zero']);
    assert.deepEqual(dueTimeline(file, [], [], 30).map(e => e.id), ['zero', 'goods']);
    assert.deepEqual(dueTimeline(file, [], [], 60).map(e => e.id), ['zero', 'goods', 'late']);
});

test('fired entries never come back; flags gate; empty text and missing minutes never fire', () => {
    assert.deepEqual(dueTimeline(file, ['zero', 'goods'], [], 60).map(e => e.id), ['late']);
    assert.deepEqual(dueTimeline(file, [], ['f'], 11).map(e => e.id), ['zero', 'gated']);
    assert.equal(dueTimeline(file, [], [], 999).some(e => e.id === 'empty' || e.id === 'nominutes'), false);
    assert.deepEqual(dueTimeline(null, [], [], 99), []);
});

test('unlock_after_minutes gates examine/remember entries and combines with requires', () => {
    const e: any = { id: 'x', check: 'c', text: 'ok', unlock_after_minutes: 30, locked_text: 'not yet' };
    assert.equal(S.gate(e, [], 'miss', 29).locked, true);
    assert.equal(S.gate(e, [], 'miss', 29).text, 'not yet');
    assert.equal(S.gate(e, [], 'miss', 30).hit, true);
    const both: any = { ...e, requires: ['f'] };
    assert.equal(S.gate(both, [], 'miss', 99).locked, true); // time ok, flag missing
    assert.equal(S.gate(both, ['f'], 'miss', 29).locked, true); // flag ok, too early
    assert.equal(S.gate(both, ['f'], 'miss', 30).hit, true);
    assert.equal(S.gate({ ...e, locked_text: '' }, [], 'miss', 1).text, 'miss'); // no locked text -> a miss
    assert.equal(S.gate({ id: 'y', check: 'c', text: 'ok' } as any, [], 'miss', 0).hit, true); // no time condition
});
