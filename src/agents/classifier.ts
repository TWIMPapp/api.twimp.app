// Tiny intent classifier for examine/remember. No persona and it never sees any
// entry's response text: only the action sentence, the list of checks and
// example phrasings, and (optionally) the player's last message plus the
// character's previous spoken line so it can tell what the action is FOR.
// Returns exactly one valid entry id or null.
import type { AgentContentEntry } from './types';

const MODEL = process.env.AGENT_CLASSIFIER_MODEL || 'claude-haiku-5-5';

const SYSTEM = `You match one action sentence from a text adventure to at most one predefined check.

Each check describes a specific action on a specific object. Choose a check only if the action has the SAME INTENT: the same kind of action on the same thing, so that the check's answer would genuinely answer the action. Paraphrases, synonyms and different wording are fine.

Answer "none" when:
- the action only shares an object or keyword with a check but asks something different (e.g. "look at the back of my phone" is NOT "check the wifi settings on my phone"; "feel what I'm wearing" is NOT "search inside my pockets"; "check my phone battery" is NOT "check the wifi on my phone");
- the action is a vague blanket search (check everywhere, check everything, search the whole box, or a long list of places at once);
- the action is broader or narrower in a way that changes what would be found;
- the action has a PURPOSE (looking for writing, a way out, the source of a sound, a particular object...) and the check does not answer that purpose for that place. A general description of a place does not answer a specific search there: "look for writing on the floor", "feel the bottom for anything engraved" and "search the floor for a hatch" are NOT "feel the floor"; "feel the lid for a way out" is NOT "look for writing inside the box";
- you are unsure.
You may be given the conversation context (the player's last message and the character's previous line). Use it only to understand what the action is for and which place it means; still judge the ACTION. If the context shows a specific purpose that the chosen check would not answer, answer "none".
Prefer "none" over a loose match. Pick exactly one id.`;

let client: any = null;
async function anthropic(): Promise<any> {
    if (!client) {
        const { default: Anthropic } = await import('@anthropic-ai/sdk');
        client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    }
    return client;
}

function contextBlock(ctx: ClassifyContext): string {
    const prev = clip(ctx.previous), player = clip(ctx.player);
    if (!prev && !player) return '';
    return `Context (for purpose only):\n${prev ? `- Character's previous line: ${JSON.stringify(prev)}\n` : ''}${player ? `- Player's last message: ${JSON.stringify(player)}\n` : ''}\n`;
}

export interface ClassifyResult {
    id: string | null;
    ms: number;
    raw?: string;
    /** The classifier's own one-line reading of what the action seeks (debug). */
    seeking?: string;
    error?: string;
}

export interface ClassifyContext {
    /** The player's most recent message. */
    player?: string;
    /** The character's previous spoken line (never entry/response text). */
    previous?: string;
}

const clip = (s?: string) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

export async function classifyAction(action: string, entries: AgentContentEntry[], ctx: ClassifyContext = {}): Promise<ClassifyResult> {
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
            max_tokens: 120,
            system: SYSTEM,
            tools: [{
                name: 'select_check',
                description: 'First state what the action is trying to find out, then return the single matching check id, or "none".',
                input_schema: {
                    type: 'object',
                    properties: {
                        seeking: { type: 'string', description: 'The specific thing the action is searching for (e.g. "writing or engraving", "a way out", "the wifi network name"), or "general" if it just explores what something is like.' },
                        id: { type: 'string', enum: [...ids, 'none'], description: 'The closest check, or "none".' },
                        answers: { type: 'boolean', description: 'True only if that check is about what is sought, in the same place. If seeking is not "general", a check that only describes the place or object in general is false.' },
                    },
                    required: ['seeking', 'id', 'answers'],
                },
            }],
            tool_choice: { type: 'tool', name: 'select_check' },
            messages: [{ role: 'user', content: `Checks:\n${list}\n\n${contextBlock(ctx)}Action: ${JSON.stringify(action)}` }],
        });
        const block = r.content.find((b: any) => b.type === 'tool_use');
        const raw = String(block?.input?.id ?? '');
        const answers = block?.input?.answers !== false;
        const id = raw !== 'none' && ids.includes(raw) && answers ? raw : null; // validate + self-check
        return { id, ms: Date.now() - t0, raw, seeking: String(block?.input?.seeking ?? '').slice(0, 120) };
    } catch (e: any) {
        console.error('[AgentClassifier] error:', e?.status || '', e?.message || e);
        return { id: null, ms: Date.now() - t0, error: e?.message || String(e) };
    }
}
