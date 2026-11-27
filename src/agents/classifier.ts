// Tiny intent classifier for examine/remember. No persona, no history, and it
// never sees the response text: only the action sentence plus the list of
// checks and example phrasings. Returns exactly one valid entry id or null.
import type { AgentContentEntry } from './types';

const MODEL = process.env.AGENT_CLASSIFIER_MODEL || 'claude-haiku-5-5';

const SYSTEM = `You match one action sentence from a text adventure to at most one predefined check.

Each check describes a specific action on a specific object. Choose a check only if the action has the SAME INTENT: the same kind of action on the same thing, so that the check's answer would genuinely answer the action. Paraphrases, synonyms and different wording are fine.

Answer "none" when:
- the action only shares an object or keyword with a check but asks something different (e.g. "look at the back of my phone" is NOT "check the wifi settings on my phone"; "feel what I'm wearing" is NOT "search inside my pockets"; "check my phone battery" is NOT "check the wifi on my phone");
- the action is broader or narrower in a way that changes what would be found;
- you are unsure.
Prefer "none" over a loose match. Pick exactly one id.`;

let client: any = null;
async function anthropic(): Promise<any> {
    if (!client) {
        const { default: Anthropic } = await import('@anthropic-ai/sdk');
        client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    }
    return client;
}

export interface ClassifyResult {
    id: string | null;
    ms: number;
    raw?: string;
    error?: string;
}

export async function classifyAction(action: string, entries: AgentContentEntry[]): Promise<ClassifyResult> {
    const t0 = Date.now();
    const ids = entries.map(e => e.id);
    if (process.env.AGENT_MODEL_PROVIDER === 'stub' || !process.env.ANTHROPIC_API_KEY) {
        return { id: null, ms: 0, error: 'classifier unavailable (stub / no key)' };
    }
    const list = entries.map(e =>
        `- id: ${e.id}\n  check: ${e.check}${e.examples?.length ? `\n  examples: ${e.examples.map(x => JSON.stringify(x)).join('; ')}` : ''}`
    ).join('\n');
    try {
        const c = await anthropic();
        const r = await c.messages.create({
            model: MODEL,
            max_tokens: 60,
            system: SYSTEM,
            tools: [{
                name: 'select_check',
                description: 'Return the single matching check id, or "none".',
                input_schema: {
                    type: 'object',
                    properties: { id: { type: 'string', enum: [...ids, 'none'] } },
                    required: ['id'],
                },
            }],
            tool_choice: { type: 'tool', name: 'select_check' },
            messages: [{ role: 'user', content: `Checks:\n${list}\n\nAction: ${JSON.stringify(action)}` }],
        });
        const block = r.content.find((b: any) => b.type === 'tool_use');
        const raw = String(block?.input?.id ?? '');
        const id = raw !== 'none' && ids.includes(raw) ? raw : null; // validate
        return { id, ms: Date.now() - t0, raw };
    } catch (e: any) {
        console.error('[AgentClassifier] error:', e?.status || '', e?.message || e);
        return { id: null, ms: Date.now() - t0, error: e?.message || String(e) };
    }
}
