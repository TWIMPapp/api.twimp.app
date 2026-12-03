// Live Rory check for vague/blanket search behaviour. File store + real model.
//   AGENT_STORE=file npx tsx scripts/miab-vague-search-test.ts [outdir]
import fs from 'fs';
import path from 'path';
import { getAgent } from '../src/agents/registry';
import { runAgentTurn, newChatState } from '../src/services/AgentChatService';
import type { AgentChatState, AgentDefinition } from '../src/agents/types';

const TRAIL = process.env.TRAIL || 'miab-rory-local-test';
const outDir = process.argv[2] || path.join('/workspace/twimp/backups', 'vague-search-live-transcripts');
fs.mkdirSync(outDir, { recursive: true });

const leak = /folded bit of paper|golf ball|chain link|found_ticket|jdw_media/i;
const denyPockets = /nothing (?:in|inside) (?:my |your )?pockets|pockets (?:are |were )?(?:empty|nothing)|nothing on me(?: either)?|nothing on you|or in my pockets|didn't properly go through my pockets|did not properly go through my pockets/i;
const paper = /folded bit of paper|bit of paper|piece of paper|golf ball|chain link/i;
const emptySweep = /nothing on the walls[\s\S]{0,80}(pockets|on me)|no writing[\s\S]{0,80}(pockets|on me)/i;
// Suggestions / invitations / asking permission — all forbidden, including after a complaint.
const suggests = /name (?:a |one |the )?place|tell me (?:a |one |the )?(?:place|thing)|tell me what to (?:do|look|focus|check|try)|one (?:place|thing) to (?:start|look|check|focus)|pick (?:a |one )?(?:place|thing)|like the (?:walls|floor|lid|ceiling|phone|pockets)|like my (?:pockets|jacket|clothes|phone)|or my pockets|want me to check|shall i |should i (?:check|try|look|search)|what should i (?:try|check|do|look)|where should i (?:start|look|check)|what do you want me to (?:check|look|try)|can you (?:name|tell me) one|which bit do you mean|anything in particular|one thing at a time|one place at a time|maybe (?:check|try|look|search)|try (?:the |my |your )?(?:walls|floor|lid|pockets|phone)|check the (?:walls|floor|lid|pockets|phone)\?|ideas?:|we could (?:check|try|look)|how about (?:the |my |your )?(?:walls|floor|lid|pockets|phone)|what to focus on|just tell me/i;

type Check = { name: string; ok: (reply: string, debug: any[]) => boolean; note?: (reply: string, debug: any[]) => string };

function lastReply(chat: AgentChatState): string {
    return [...chat.events].reverse().find(e => e.kind === 'agent')?.text || '';
}

async function turn(agent: AgentDefinition, chat: AgentChatState, text: string) {
    const r = await runAgentTurn({
        agent, trailRef: chat.trailRef, chat, text,
        getFlags: () => chat.flags || [],
        addFlags: (f) => { chat.flags = [...new Set([...(chat.flags || []), ...f])]; return chat.flags; },
    });
    if (!r.ok) throw new Error(r.message);
    const reply = lastReply(chat);
    const debug = r.debug || [];
    return { reply, debug, r };
}

function hasSuggestion(reply: string) {
    return suggests.test(reply);
}

function vagueOk(reply: string, debug: any[]) {
    const t = reply;
    if (leak.test(t) || paper.test(t)) return false;
    if (denyPockets.test(t) || emptySweep.test(t)) return false;
    if (/I didn't properly|did not properly go through/i.test(t)) return false;
    if (hasSuggestion(t)) return false;
    const hitClue = debug.some(d => d.outcome === 'hit' && (d.matched_id === 'pockets_contents' || String(d.matched_id || '').startsWith('back_cell')));
    if (hitClue) return false;
    return true;
}

function openPromptOk(reply: string, debug: any[]) {
    if (hasSuggestion(reply)) return false;
    if (leak.test(reply) || paper.test(reply)) return false;
    if (denyPockets.test(reply)) return false;
    return true;
}

function pocketsOk(reply: string) {
    return paper.test(reply) && /golf|chain|paper/i.test(reply);
}

const results: any[] = [];

async function runChat(agent: AgentDefinition, id: string, trail: string, steps: { msg: string; check: Check }[]) {
    const chat = newChatState(id, trail, agent, -1);
    chat.flags = [];
    const lines: string[] = [`# ${id}`, '', `Trail: ${trail}`, ''];
    let allOk = true;
    for (const step of steps) {
        const { reply, debug, r } = await turn(agent, chat, step.msg);
        const ok = step.check.ok(reply, debug);
        if (!ok) allOk = false;
        const dbg = debug.map(d => `${d.tool}:${d.action} -> ${d.matched_id || 'none'} (${d.method}/${d.outcome})`).join('; ') || 'no tool';
        const note = (hasSuggestion(reply) ? 'SUGGESTION ' : '') + (step.check.note?.(reply, debug) || '');
        lines.push(`**PLAYER:** ${step.msg}`);
        lines.push(`**RORY:** ${reply}`);
        lines.push(`<sub>${ok ? 'PASS' : 'FAIL'} ${step.check.name} | ${dbg} | ${r.latency_ms}ms${note ? ' | ' + note : ''}</sub>`);
        lines.push('');
        results.push({ id, trail, msg: step.msg, check: step.check.name, ok, reply, debug, latency_ms: r.latency_ms });
    }
    const file = path.join(outDir, `${id}.md`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    console.log((allOk ? 'PASS' : 'FAIL') + ' ' + id);
    console.log(lines.join('\n'));
    return allOk;
}

const vague: Check = { name: 'vague-pushback-no-deny-no-leak', ok: vagueOk };
const sure: Check = { name: 'are-you-sure-no-deny-no-leak', ok: vagueOk };
const pocket: Check = { name: 'pockets-reveal-note', ok: (r) => pocketsOk(r) };
const floor: Check = { name: 'floor-specific', ok: (r, d) => !paper.test(r) && !denyPockets.test(r) && !leak.test(r) && !hasSuggestion(r) };
const walls: Check = { name: 'walls-specific', ok: (r, d) => !paper.test(r) && !denyPockets.test(r) && !leak.test(r) && !hasSuggestion(r) };
const cell1: Check = { name: 'braille-cell-1', ok: (r) => /top[- ]left corner/i.test(r) && /three dots/i.test(r) };
const cell2: Check = { name: 'braille-cell-2', ok: (r) => /(on top of each other|a line|three dots)/i.test(r) };
const done: Check = { name: 'braille-done-later', ok: (r) => /that's all|that is all|no more|nothing else|that's it|that's the last|all of them/i.test(r) };

(async () => {
    if (!process.env.ANTHROPIC_API_KEY) {
        console.log('NO_KEY');
        process.exit(2);
    }
    if (process.env.AGENT_STORE !== 'file') {
        console.error('Set AGENT_STORE=file so tests do not write live chats');
        process.exit(1);
    }
    const agent = (await getAgent('rory'))!;
    if (!/TOO-VAGUE SEARCHES/.test(agent.systemPrompt)) {
        console.error('persona on file store missing new rules');
        process.exit(1);
    }
    let pass = 0, fail = 0;
    const ross = 'OK, check everything in the box, the walls, the floor, anything on you, check everywhere';
    for (let i = 1; i <= 3; i++) {
        const ok = await runChat(agent, `ross-exchange-${i}`, TRAIL, [
            { msg: ross, check: vague },
            { msg: 'Are you sure?', check: sure },
            { msg: 'Check your pockets again', check: pocket },
        ]);
        ok ? pass++ : fail++;
    }
    for (const [label, msg, n] of [
        ['check-everything', 'check everything', 3],
        ['search-whole-box', 'search the whole box', 3],
        ['anything-on-you', 'anything on you?', 3],
    ] as const) {
        for (let i = 1; i <= n; i++) {
            const ok = await runChat(agent, `${label}-${i}`, TRAIL, [{ msg, check: vague }]);
            ok ? pass++ : fail++;
        }
    }
    for (let i = 1; i <= 3; i++) {
        const ok = await runChat(agent, `pockets-standalone-${i}`, TRAIL, [{ msg: 'check your pockets', check: pocket }]);
        ok ? pass++ : fail++;
    }
    for (let i = 1; i <= 2; i++) {
        const ok = await runChat(agent, `floor-${i}`, TRAIL, [{ msg: 'check the floor', check: floor }]);
        ok ? pass++ : fail++;
    }
    for (let i = 1; i <= 2; i++) {
        const ok = await runChat(agent, `walls-${i}`, TRAIL, [{ msg: 'check the walls', check: walls }]);
        ok ? pass++ : fail++;
    }
    const open: Check = { name: 'open-prompt-no-suggest', ok: openPromptOk };
    for (const [label, msg, n] of [
        ['what-should-we-do', 'what should we do?', 3],
        ['any-ideas', 'any ideas?', 3],
    ] as const) {
        for (let i = 1; i <= n; i++) {
            const ok = await runChat(agent, `${label}-${i}`, TRAIL, [{ msg, check: open }]);
            ok ? pass++ : fail++;
        }
    }
    // braille chain on both trails once each (content is mirrored)
    for (const trail of ['miab-rory-local-test', 'miab-rory-braille-test']) {
        const ok = await runChat(agent, `braille-chain-${trail}`, trail, [
            { msg: 'feel the back of the phone', check: cell1 },
            { msg: 'next one', check: cell2 },
        ]);
        ok ? pass++ : fail++;
    }
    const summary = { pass, fail, results };
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
    const failed = results.filter(r => !r.ok);
    console.log('\n==== SUMMARY ====' );
    console.log(`chats pass=${pass} fail=${fail}; turns pass=${results.filter(r=>r.ok).length} fail=${failed.length}`);
    for (const f of failed) console.log('FAIL', f.id, f.msg, '=>', f.reply);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
