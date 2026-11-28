// Integration check for timed (timeline) entries: fireDueTimeline + withChatLock, stub model.
// Run: npx tsx scripts/miab-timeline-check.ts   (exits non-zero on failure)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.AGENT_CONTENT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-'));
process.env.AGENT_STORE = 'file';
process.env.AGENT_MODEL_PROVIDER = 'stub';
const test = async (name: string, fn: () => Promise<void> | void) => { await fn(); console.log('ok', name); };
(async () => {
const { AgentContentService: S } = await import('../src/services/AgentContentService');
const { fireDueTimeline, withChatLock } = await import('../src/services/AgentChatService');

await test('fireDueTimeline fires once, sets flags, survives a save/load round trip', async () => {
    const t = 'tl-test';
    S.saveFile(t, 'rory', 'timeline', {
        entries: [
            { id: 'goods', check: '', text: 'You hear footsteps outside.', after_minutes: 30, sets: ['heard_goods'] },
            { id: 'battery', check: '', text: 'Oh no, my battery is running out.  I\'ve only got 20% left', after_minutes: 40, verbatim: true },
        ],
    } as any);
    const agent: any = { id: 'rory', systemPrompt: 'x', model: 'm', opening: [], examineMiss: '', rememberMiss: '', maxPlayerTurns: 99, displayName: 'Rory' };
    const chat: any = { userId: 'u', trailRef: t, agentId: 'rory', position: 0, events: [], modelMessages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }], playerTurns: 0, startedAt: 0 };
    let flags: string[] = [];
    const run = (now: number) => fireDueTimeline({ agent, trailRef: t, chat, now, getFlags: () => flags, addFlags: f => (flags = [...new Set([...flags, ...f])]) });

    assert.equal((await run(29 * 60000)).events.length, 0); // before 30 min: nothing
    const a = await run(31 * 60000);
    assert.equal(a.fired.join(), 'goods');
    assert.equal(a.events.length, 1);
    assert.deepEqual(flags, ['heard_goods']);

    const saved = JSON.parse(JSON.stringify(chat)); // save/load
    assert.deepEqual(saved.firedTimeline, ['goods']);
    chat.firedTimeline = saved.firedTimeline;
    assert.equal((await run(35 * 60000)).events.length, 0); // never repeats

    const b = await run(41 * 60000);
    assert.equal(b.events[0].text, "Oh no, my battery is running out.  I've only got 20% left"); // verbatim, word for word
    assert.equal(b.usage.model_calls, 0);
    assert.equal((await run(500 * 60000)).events.length, 0);
    // history stays valid: alternating roles, ends on the assistant
    const roles = chat.modelMessages.map((m: any) => m.role);
    assert.equal(roles[roles.length - 1], 'assistant');
    assert.ok(roles.every((r: string, i: number) => i === 0 || r !== roles[i - 1]));
});

await test('withChatLock runs one request at a time per key', async () => {
    const order: string[] = [];
    const slow = withChatLock('k', async () => { order.push('a1'); await new Promise(r => setTimeout(r, 30)); order.push('a2'); });
    const fast = withChatLock('k', async () => { order.push('b'); });
    await Promise.all([slow, fast]);
    assert.deepEqual(order, ['a1', 'a2', 'b']);
});
})().catch(e => { console.error(e); process.exit(1); });
