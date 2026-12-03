// Live Rory samples (Supabase content + real model). No chat state is saved.
//   SUPABASE_URL=... npx tsx scripts/miab-live-check.ts [runs]
import { getAgent } from '../src/agents/registry';
import { runAgentTurn, newChatState } from '../src/services/AgentChatService';
const TRAIL = process.env.TRAIL || 'miab-rory-local-test';
const RUNS = Number(process.argv[2] || 4);
const scenarios: Record<string, string[]> = {
    'vague-everywhere': ['check everywhere', 'are you sure?'],
    'vague-everything': ['check everything'],
    'vague-sweep': ['OK, check everything in the box, the walls, the floor, anything on you, check everywhere', 'Are you sure?', 'Check your pockets again'],
    'pockets': ['check your pockets'],
    'braille-full': ['feel the back of the phone', 'what was the third one again?'],
    'remember-braille': ['do you remember anything about braille?', 'what do you remember about the letter L?', 'can you remember how to write an R in braille?'],
};
(async () => {
    const agent = await getAgent('rory'); if (!agent) throw new Error('no agent');
    const only = process.env.ONLY;
    for (const [name, msgs] of Object.entries(scenarios).filter(([n]) => !only || n.startsWith(only))) for (let i = 1; i <= RUNS; i++) {
        const chat = newChatState(`live-${name}-${i}`, TRAIL, agent, -1); chat.flags = [];
        console.log(`\n## ${name} run ${i}`);
        for (const m of msgs) {
            const before = chat.events.length;
            const r = await runAgentTurn({ agent, trailRef: TRAIL, chat, text: m,
                getFlags: () => chat.flags || [], addFlags: (f) => { chat.flags = [...new Set([...(chat.flags || []), ...f])]; return chat.flags; } });
            if (!r.ok) throw new Error((r as any).message);
            console.log(`Me: ${m}`);
            for (const e of chat.events.slice(before).filter(e => e.kind === 'agent')) console.log(`  [Rory msg +${e.delay_ms}ms] ${e.text}`);
            console.log(`  (debug: ${(r.debug || []).map(d => `${d.tool}:${d.matched_id}:${d.outcome}`).join(', ') || 'none'})`);
        }
    }
})().catch(e => { console.error(e); process.exit(1); });
