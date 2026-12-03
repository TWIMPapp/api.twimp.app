// Man in a Box: server side of a { "type": "agent" } step.
// The client only ever sends the player's text. The agent id, trail content,
// flags and history are all resolved here from the session.
import { getAgent } from '../agents/registry';
import { AgentChatState, AgentDefinition, ChatEvent, ToolDebug } from '../agents/types';
import { checkEnd, moderateAgentOutput, moderatePlayerInput } from '../agents/hooks';
import { runModelTurn } from '../agents/model';
import { AgentContentService } from './AgentContentService';
import { AgentChatStore } from './AgentChatStore';
import { SessionService, GameSession } from './SessionService';
import { TrailService } from './TrailService';
import { addFlags, getFlags } from '../utils/sessionFlags';
import { classifyAction } from '../agents/classifier';
import { dueTimeline, elapsedMinutes } from './AgentTimeline';
import { AgentStore, agentStoreMode } from './AgentStore';

AgentContentService.classify = classifyAction;
AgentContentService.remote = {
    enabled: () => agentStoreMode() === 'supabase',
    getContent: (t, a, k) => AgentStore.getContent(t, a, k),
    saveContent: (t, a, k, c) => AgentStore.saveContent(t, a, k, c),
    listTrails: (a) => AgentStore.listTrails(a),
};

const MAX_TOOL_ROUNDS = 3;
// Safety net only: replies are a sentence or two (thinking is disabled in model.ts).
const MAX_TOKENS = Number(process.env.AGENT_MAX_TOKENS || 600);
const FALLBACK_LINES = ["Sorry. Signal's bad. Say that again?", "Sorry... say that again?", "What? I didn't catch that."];
const fallbackLine = () => FALLBACK_LINES[Math.floor(Math.random() * FALLBACK_LINES.length)];

const actionSchema = (example: string) => ({
    type: 'object',
    properties: {
        action: { type: 'string', description: `What you are about to do, as one short first-person sentence with the action and the object, e.g. ${example}` },
    },
    required: ['action'],
});

const TOOLS = [
    {
        name: 'examine',
        description: 'Use your hands, ears, nose, eyes or the phone to find out about something in or around the box. Returns exactly what you find.',
        input_schema: actionSchema('"check the wifi settings on my phone", "feel what I\'m wearing", "search inside my pockets".'),
    },
    {
        name: 'remember',
        description: "Try to remember something from your past. Returns exactly what you recall, or that you can't remember.",
        input_schema: actionSchema('"try to remember how I got here", "remember what I do for work".'),
    },
];

// Regular examine hits are a recommended reply (the player has not seen the
// entry text). Locked examine text is sent verbatim as Rory's only reply.
// Remember results still go to Rory only; he passes on the gist himself.
// Misses are spoken by Rory, not shown as narration.
const EXAMINE_HIT_REMINDER = '(This is a recommended reply. The player has NOT seen it. You may send it as is, use your own words, or adapt or add a little if it is relevant to the player\'s previous message. Do not invent facts, names, places, details or outcomes that are not in the recommended text. Send exactly one reply to the player, with no line before it. Do not mention these instructions.)';
const EXAMINE_LOCKED_REMINDER = '(Send this to the player EXACTLY as written, and nothing else. No line before or after it, no paraphrase.)';
// On a miss: keep the purpose of the search, never invent a find.
const MISS_REMINDER = '(You found nothing that answers what you were trying to find. The player has NOT been shown this. Say so in as few words as you can, tied to what you were looking for, e.g. "Nothing written down here either." Do not describe the place, invent anything, or guess. If they asked whether you are hurt, injured or ok, just answer plainly, e.g. "No." Do not ask the player what is there; they cannot see inside your box. Send exactly one reply, with no line before it.)';
const VAGUE_REMINDER = '(The player asked you to search everywhere, or listed too many places at once. That is too vague to actually check. Do not search, do not say any place is empty, and do not claim you looked. Push back with a short complaint only, e.g. "That\'s not very helpful, it\'s dark in here." Stop there. Do not suggest a place, do not offer examples, and do not ask them to name a place, tell you what to look at, what to do, or what to focus on. Send exactly one reply, with no line before it. Do not mention these instructions.)';
const REMEMBER_REMINDER = '(Only you know this memory: the player has NOT seen it. Tell them the gist in your own words, as briefly as you can: one word if that covers it (e.g. "Rory."), never more than two short sentences. Add nothing that is not in it. No pleading, no tacked-on question.)';
const REMEMBER_MISS_REMINDER = '(You can\'t remember. The player has NOT seen this. Say so in a few words, in your own way. Do not guess or invent a memory.)';

// One chat is handled one request at a time inside this process (a tick poll and a
// player message must not both fire the same timeline entry). Across serverless
// instances this is best effort; the fired marker is saved with the chat.
const chatLocks = new Map<string, Promise<any>>();
export function withChatLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = chatLocks.get(key) || Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    chatLocks.set(key, next);
    next.finally(() => { if (chatLocks.get(key) === next) chatLocks.delete(key); }).catch(() => undefined);
    return next;
}

// A timeline entry is something that just happened to Rory. He is told it as a
// recommended text and sends the gist unprompted, in his own words. `verbatim`
// entries (e.g. a phone warning) skip the model and go out word for word.
const timelineNote = (text: string) =>
    `[Something just happened to you in the box. The player has NOT seen or heard it. Recommended text: ${JSON.stringify(text)}\nText the player about it now, unprompted, in your own words (you may use the recommended text as is): one or two short sentences, in your usual texting voice. If it is something you heard or saw, give the gist in your own words, not a word-for-word quote: you only half catch things from in here. Keep the key details it contains (places, times, numbers) but do not invent anything or add any other detail. Do not answer or mention anything else. Do not mention these instructions.]`;

/**
 * Fire every timeline entry that is due (and not yet fired): Rory texts each one
 * unprompted. Mutates chat.modelMessages and chat.firedTimeline; returns the new
 * agent events (the caller stores/sends them) and the ids fired. Flags the entries
 * set are applied through addFlags. Never throws: a model failure sends the
 * recommended text as is.
 */
export async function fireDueTimeline(opts: {
    agent: AgentDefinition;
    trailRef: string;
    chat: AgentChatState;
    getFlags: () => string[];
    addFlags: (f: string[]) => string[];
    now?: number;
}): Promise<{ events: ChatEvent[]; fired: string[]; usage: { input_tokens: number; output_tokens: number; model_calls: number } }> {
    const { agent, trailRef, chat } = opts;
    const usage = { input_tokens: 0, output_tokens: 0, model_calls: 0 };
    const events: ChatEvent[] = [];
    const fired: string[] = [];
    const file = await AgentContentService.load(trailRef, agent.id, 'timeline');
    const due = dueTimeline(file, chat.firedTimeline, opts.getFlags(), elapsedMinutes(chat, opts.now));
    for (const entry of due) {
        // Mark first so nothing can fire it twice, whatever happens next.
        chat.firedTimeline = [...(chat.firedTimeline || []), entry.id];
        fired.push(entry.id);
        if (entry.sets?.length) opts.addFlags(entry.sets);
        let history = sanitizeHistory(chat.modelMessages);
        if (history[history.length - 1]?.role === 'user') history.push({ role: 'assistant', content: '...' });
        let line = '';
        if (entry.verbatim) {
            line = moderateAgentOutput(String(entry.text).trim());
            history = [...history, { role: 'user', content: '[Something just happened to you in the box. You text the player this, word for word.]' }, { role: 'assistant', content: line }];
        } else {
            const note = { role: 'user', content: timelineNote(String(entry.text).trim()) };
            try {
                const r = await runModelTurn({ model: agent.model, system: agent.systemPrompt, messages: [...history, note], tools: [], maxTokens: MAX_TOKENS });
                usage.model_calls += 1;
                usage.input_tokens += r.usage?.input_tokens || 0;
                usage.output_tokens += r.usage?.output_tokens || 0;
                line = (r.content || []).filter((b: any) => b.type === 'text').map((b: any) => String(b.text || '')).join(' ').trim();
                if (line === '...') line = '';
            } catch (e: any) {
                console.error('[AgentChat] timeline model error:', e?.status || '', e?.message || e);
            }
            if (!line) line = String(entry.text).trim(); // never silent, never invented
            line = moderateAgentOutput(line);
            history = [...history, note, { role: 'assistant', content: line }];
        }
        chat.modelMessages = sanitizeHistory(history);
        events.push(event('agent', line));
        console.log(`[AgentChat] timeline "${entry.id}" fired at ${elapsedMinutes(chat, opts.now).toFixed(1)} min`);
    }
    return { events, fired, usage };
}

/**
 * Make a saved model history valid for the next request:
 * - drop thinking blocks (thinking is off; old chats may contain them);
 * - drop any tool_use that has no matching tool_result in the very next user
 *   message (e.g. a reply cut off at max_tokens), and orphan tool_results;
 * - replace emptied messages with a short placeholder, merge same-role runs.
 * Pure; returns a new array.
 */
export function sanitizeHistory(input: any[]): any[] {
    const msgs = (input || []).map(m => ({ ...m, content: Array.isArray(m.content) ? [...m.content] : m.content }));
    for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        if (!Array.isArray(m.content)) continue;
        if (m.role === 'assistant') {
            m.content = m.content.filter((b: any) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
            const next = msgs[i + 1];
            const resultIds = new Set(Array.isArray(next?.content) && next.role === 'user'
                ? next.content.filter((b: any) => b.type === 'tool_result').map((b: any) => b.tool_use_id) : []);
            m.content = m.content.filter((b: any) => b.type !== 'tool_use' || resultIds.has(b.id));
        } else if (m.role === 'user') {
            const prev = msgs[i - 1];
            const useIds = new Set(Array.isArray(prev?.content) ? prev.content.filter((b: any) => b.type === 'tool_use').map((b: any) => b.id) : []);
            m.content = m.content.filter((b: any) => b.type !== 'tool_result' || useIds.has(b.tool_use_id));
        }
    }
    // Second pass: tool_results whose tool_use was removed above.
    for (let i = 1; i < msgs.length; i++) {
        const m = msgs[i], prev = msgs[i - 1];
        if (m.role !== 'user' || !Array.isArray(m.content)) continue;
        const useIds = new Set(Array.isArray(prev?.content) ? prev.content.filter((b: any) => b.type === 'tool_use').map((b: any) => b.id) : []);
        m.content = m.content.filter((b: any) => b.type !== 'tool_result' || useIds.has(b.tool_use_id));
    }
    const out: any[] = [];
    for (const m of msgs) {
        const empty = Array.isArray(m.content) ? !m.content.length : !String(m.content ?? '').trim();
        const msg = empty ? { role: m.role, content: m.role === 'assistant' ? '...' : '(no message)' } : m;
        const last = out[out.length - 1];
        if (last && last.role === msg.role) {
            const asBlocks = (c: any) => Array.isArray(c) ? c : [{ type: 'text', text: String(c) }];
            last.content = [...asBlocks(last.content), ...asBlocks(msg.content)];
        } else out.push(msg);
    }
    return out;
}

const newId = () => Math.random().toString(36).slice(2, 11);
const event = (kind: ChatEvent['kind'], text: string, extra: Partial<ChatEvent> = {}): ChatEvent =>
    ({ id: newId(), kind, text, created: Date.now(), ...extra });

interface Located {
    session: GameSession;
    agent: AgentDefinition;
    position: number;
    task: any;
}

export interface TurnUsage { input_tokens: number; output_tokens: number; model_calls: number; classifier_calls: number; classifier_ms: number }

export interface AgentChatResponse {
    ok: boolean;
    message?: string;
    agent?: { id: string; name: string };
    events?: ChatEvent[];
    new_events?: ChatEvent[];
    turns_left?: number;
    max_turns?: number;
    ended?: boolean;
    end_reason?: string;
    provider?: string;
    model?: string;
    usage?: TurnUsage;
    latency_ms?: number;
    /** Editor sandbox only. Never set on the player endpoint. */
    debug?: ToolDebug[];
}

export function newChatState(userId: string, trailRef: string, agent: AgentDefinition, position: number): AgentChatState {
    return {
        userId, trailRef, agentId: agent.id, position,
        events: agent.opening.map(t => event('agent', t)),
        // Seed the model history with the opening so it knows what it already said.
        modelMessages: [
            { role: 'user', content: '[The player has just picked up the phone.]' },
            { role: 'assistant', content: agent.opening.join('\n') },
        ],
        playerTurns: 0,
        startedAt: Date.now(),
        debug: [],
    };
}

/**
 * One player message -> Rory's reply, with examine/remember resolved.
 * Mutates `chat` (events, modelMessages, playerTurns, debug). Flags are read
 * and written through the callbacks so game sessions and the editor sandbox
 * can store them differently.
 */
export async function runAgentTurn(opts: {
    agent: AgentDefinition;
    trailRef: string;
    chat: AgentChatState;
    text: string;
    getFlags: () => string[];
    addFlags: (f: string[]) => string[];
}): Promise<{ ok: true; newEvents: ChatEvent[]; debug: ToolDebug[]; usage: TurnUsage; provider: string; model: string; latency_ms: number } | { ok: false; message: string }> {
    const { agent, trailRef, chat } = opts;
    const newEvents: ChatEvent[] = [event('player', opts.text)];
    const debug: ToolDebug[] = [];
    chat.playerTurns += 1;
    // Effective flags include sets already recorded on prior examine hits, so a
    // chain cannot stall if session flags lagged behind a saved debug row.
    const allDebug = () => [...(chat.debug || []), ...debug];
    const getFlags = () => AgentContentService.flagsFromHits(opts.getFlags(), allDebug()).flags;
    const revealedIds = () => AgentContentService.flagsFromHits(opts.getFlags(), allDebug()).revealedIds;
    const addFlags = opts.addFlags;
    // Anything due on the timeline is texted first (the player's own line stays on top).
    const tl = await fireDueTimeline({ agent, trailRef, chat, getFlags, addFlags });
    newEvents.push(...tl.events);
    const elapsedMin = elapsedMinutes(chat);
    let base = sanitizeHistory(chat.modelMessages);
    if (base[base.length - 1]?.role === 'user') base.push({ role: 'assistant', content: '...' });
    const messages = [...base, { role: 'user', content: opts.text }];
    const [story, backstory] = await Promise.all([
        AgentContentService.load(trailRef, agent.id, 'story'),
        AgentContentService.load(trailRef, agent.id, 'backstory'),
    ]);
    let provider = '';
    let model = '';
    const t0 = Date.now();
    // Classifier context: the player's message + Rory's previous spoken line
    // (agent text only, never narration/entry text).
    const previousLine = [...chat.events].reverse().find(e => e.kind === 'agent')?.text || '';
    const classifyCtx = { player: opts.text, previous: previousLine };
    const usage: TurnUsage = { input_tokens: 0, output_tokens: 0, model_calls: 0, classifier_calls: 0, classifier_ms: 0 };

    let recommendedReply: string | null = null;
    // If the player asked to go next, resolve the next chain step now so a turn
    // still advances even when Rory does not call examine.
    let pendingAdvance: Awaited<ReturnType<typeof AgentContentService.lookup>> | null = null;
    if (story && AgentContentService.isChainAdvance(opts.text) && !AgentContentService.isVagueSearch(opts.text)) {
        const pre = await AgentContentService.lookup(
            story, opts.text, getFlags(), agent.examineMiss,
            { trailRef, agentId: agent.id, kind: 'story' }, classifyCtx, elapsedMin, revealedIds()
        );
        if (pre.hit) pendingAdvance = pre;
    }
    try {
        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
            const r = await runModelTurn({ model: agent.model, system: agent.systemPrompt, messages, tools: TOOLS, maxTokens: MAX_TOKENS });
            provider = r.provider; model = r.model;
            usage.model_calls += 1;
            usage.input_tokens += r.usage?.input_tokens || 0;
            usage.output_tokens += r.usage?.output_tokens || 0;
            // Never keep thinking, and never keep a tool call from a cut-off reply.
            let content = (r.content || []).filter((b: any) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
            if (r.stop_reason === 'max_tokens') {
                console.warn(`[AgentChat] reply hit max_tokens (${MAX_TOKENS}); dropping incomplete tool calls`);
                content = content.filter((b: any) => b.type !== 'tool_use');
            }
            if (!content.length) content = [{ type: 'text', text: '...' }];
            messages.push({ role: 'assistant', content });

            const hasToolUse = content.some((b: any) => b.type === 'tool_use');
            const toolResults: any[] = [];
            let lockedReply: string | null = null;
            for (const block of content) {
                if (block.type === 'text' && block.text?.trim() && block.text.trim() !== '...') {
                    // Pre-action text stays in the model history only. The player
                    // gets one reply after the result (or this text, if no tool).
                    if (!hasToolUse) {
                        newEvents.push(event('agent', moderateAgentOutput(block.text.trim())));
                    }
                } else if (block.type === 'tool_use') {
                    const isExamine = block.name === 'examine';
                    const kind = isExamine ? 'story' : 'backstory';
                    const action = String(block.input?.action ?? block.input?.target ?? block.input?.topic ?? '').trim().slice(0, 200);
                    if (!action) {
                        // Empty action: don't look anything up or show anything; just close the call.
                        console.warn(`[AgentChat] ${block.name} called with an empty action; skipped`);
                        toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: '(Nothing was tried: no action given. Reply to the player in a few words instead.)' });
                        continue;
                    }
                    const res = await AgentContentService.lookup(
                        isExamine ? story : backstory, action, getFlags(),
                        isExamine ? agent.examineMiss : agent.rememberMiss,
                        { trailRef, agentId: agent.id, kind },
                        classifyCtx,
                        elapsedMin,
                        revealedIds()
                    );
                    if (res.method === 'classifier' || (res.method === 'none' && res.classifier_ms)) {
                        usage.classifier_calls += 1;
                        usage.classifier_ms += res.classifier_ms || 0;
                    }
                    const flagsAfter = res.setFlags.length ? addFlags(res.setFlags) : getFlags();
                    debug.push({
                        turn: chat.playerTurns, tool: isExamine ? 'examine' : 'remember', action,
                        method: res.method, matched_id: res.entry ?? null,
                        outcome: res.hit ? 'hit' : res.locked ? 'locked' : res.vague || res.method === 'vague' ? 'vague' : 'miss',
                        sets: res.setFlags, flags_after: flagsAfter, classifier_ms: res.classifier_ms,
                        result: res.text,
                    });
                    let reminder: string;
                    if (isExamine) {
                        // Not shown as narration. Hit = recommended reply; locked = verbatim.
                        if (res.locked) {
                            reminder = EXAMINE_LOCKED_REMINDER;
                            lockedReply = res.text;
                        } else if (res.hit) {
                            reminder = EXAMINE_HIT_REMINDER;
                            recommendedReply = res.text;
                        } else if (res.vague || res.method === 'vague') {
                            reminder = VAGUE_REMINDER;
                        } else {
                            reminder = MISS_REMINDER;
                        }
                    } else if (res.locked) {
                        // Locked remember text is also sent verbatim as the only reply.
                        reminder = EXAMINE_LOCKED_REMINDER;
                        lockedReply = res.text;
                    } else if (res.vague || res.method === 'vague') {
                        reminder = VAGUE_REMINDER;
                    } else {
                        // remember hit: Rory only; he says the gist in his own words.
                        reminder = res.hit ? REMEMBER_REMINDER : REMEMBER_MISS_REMINDER;
                    }
                    toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: `${res.text}\n\n${reminder}` });
                }
            }
            if (!toolResults.length || r.stop_reason !== 'tool_use') break;
            messages.push({ role: 'user', content: toolResults });
            if (lockedReply !== null) {
                const line = moderateAgentOutput(lockedReply);
                newEvents.push(event('agent', line));
                messages.push({ role: 'assistant', content: line });
                break;
            }
        }
    } catch (e: any) {
        console.error('[AgentChat] model error:', e?.status || '', e?.message || e);
        // Don't burn the turn; keep the history valid; never leave the player in silence.
        chat.playerTurns -= 1;
        const line = fallbackLine();
        const fb: ChatEvent[] = [newEvents[0], ...tl.events, event('agent', line)];
        chat.modelMessages = [...base, { role: 'user', content: opts.text }, { role: 'assistant', content: line }];
        chat.events.push(...fb);
        return { ok: true, newEvents: fb, debug, usage, provider: provider || 'error', model: model || agent.model, latency_ms: Date.now() - t0 };
    }

    // Player asked to go next but Rory didn't examine (or rematched a spent step):
    // serve the pre-resolved next cell so the chain cannot stall.
    const examineHit = debug.find(d => d.tool === 'examine' && d.outcome === 'hit');
    if (pendingAdvance?.hit && (!examineHit || (pendingAdvance.entry && examineHit.matched_id !== pendingAdvance.entry))) {
        const flagsAfter = pendingAdvance.setFlags.length ? addFlags(pendingAdvance.setFlags) : getFlags();
        debug.push({
            turn: chat.playerTurns, tool: 'examine', action: opts.text,
            method: pendingAdvance.method, matched_id: pendingAdvance.entry ?? null,
            outcome: 'hit', sets: pendingAdvance.setFlags, flags_after: flagsAfter,
            result: pendingAdvance.text,
        });
        recommendedReply = pendingAdvance.text;
        const lastAgent = [...newEvents].reverse().find(e => e.kind === 'agent');
        if (lastAgent) lastAgent.text = moderateAgentOutput(pendingAdvance.text);
    }
    // Never silent: if Rory produced no line at all this turn, send the
    // recommended examine text as is, or a short in-character fallback.
    if (!newEvents.some(e => e.kind === 'agent')) {
        const line = recommendedReply ? moderateAgentOutput(recommendedReply) : fallbackLine();
        newEvents.push(event('agent', line));
        if (messages[messages.length - 1]?.role === 'assistant') messages[messages.length - 1] = { role: 'assistant', content: [...(Array.isArray(messages[messages.length - 1].content) ? messages[messages.length - 1].content.filter((b: any) => !(b.type === 'text' && b.text === '...')) : []), { type: 'text', text: line }] };
        else messages.push({ role: 'assistant', content: line });
    }
    // History must end on an assistant turn, and be valid, for the next request.
    if (messages[messages.length - 1]?.role === 'user') messages.push({ role: 'assistant', content: '...' });
    chat.modelMessages = sanitizeHistory(messages);
    chat.events.push(...newEvents);
    chat.debug = [...(chat.debug || []), ...debug];
    const latency_ms = Date.now() - t0;
    console.log(`[AgentChat] turn ${chat.playerTurns}: ${latency_ms}ms, ${usage.model_calls} call(s) + ${usage.classifier_calls} classifier (${usage.classifier_ms}ms), in ${usage.input_tokens} / out ${usage.output_tokens} tokens`);
    return { ok: true, newEvents, debug, usage, provider, model, latency_ms };
}

export class AgentChatService {
    /** Find the agent step the player is currently on (server truth, not the client's). */
    static async locate(userId: string, trailRef: string): Promise<Located | { error: string }> {
        const session = await SessionService.getSession(userId, trailRef);
        const trail = await TrailService.getResolvedTrailAsync(trailRef) || TrailService.getResolvedTrail(trailRef);
        if (!trail) return { error: 'Trail not found' };
        if (session.task < 0) return { error: 'Game not started' };
        const task = (trail as any).steps?.[Math.floor(session.task / 100)]?.tasks?.[session.task % 100];
        if (!task || task.type !== 'agent') return { error: 'Current task is not an agent step' };
        const agent = await getAgent(task.agent);
        if (!agent) return { error: `Unknown agent: ${task.agent}` };
        return { session, agent, position: session.task, task };
    }

    private static async loadOrStart(userId: string, trailRef: string, loc: Located): Promise<AgentChatState> {
        const existing = await AgentChatStore.get(userId, trailRef, loc.position);
        if (existing) return existing;
        const chat = newChatState(userId, trailRef, loc.agent, loc.position);
        await AgentChatStore.save(chat);
        return chat;
    }

    private static view(loc: Located, chat: AgentChatState, newEvents: ChatEvent[] = [], meta: any = {}): AgentChatResponse {
        return {
            ok: true,
            agent: { id: loc.agent.id, name: loc.agent.displayName },
            // Player view: never expose Rory's hidden action sentences.
            events: chat.events.map(({ tool_input, ...e }) => e),
            new_events: newEvents.map(({ tool_input, ...e }) => e),
            turns_left: Math.max(0, loc.agent.maxPlayerTurns - chat.playerTurns),
            max_turns: loc.agent.maxPlayerTurns,
            ended: !!chat.endedAt,
            end_reason: chat.endReason,
            ...meta,
        };
    }

    static async history(userId: string, trailRef: string): Promise<AgentChatResponse> {
        const loc = await this.locate(userId, trailRef);
        if ('error' in loc) return { ok: false, message: loc.error };
        const chat = await this.loadOrStart(userId, trailRef, loc);
        return this.view(loc, chat);
    }

    static async send(userId: string, trailRef: string, rawText: string, position?: { lat: number; lng: number; accuracy?: number }): Promise<AgentChatResponse> {
        const loc = await this.locate(userId, trailRef);
        if ('error' in loc) return { ok: false, message: loc.error };
        return withChatLock(`${userId}|${trailRef}|${loc.position}`, () => this.sendLocked(loc, userId, trailRef, rawText, position));
    }

    private static async sendLocked(loc: Located, userId: string, trailRef: string, rawText: string, position?: { lat: number; lng: number; accuracy?: number }): Promise<AgentChatResponse> {
        const { agent, session } = loc;
        const chat = await this.loadOrStart(userId, trailRef, loc);
        if (chat.endedAt) return this.view(loc, chat);

        const mod = moderatePlayerInput(rawText);
        if (!mod.allow) return { ...this.view(loc, chat), ok: false, message: mod.reason };

        let sessionDirty = false;
        const r = await runAgentTurn({
            agent, trailRef, chat, text: mod.text,
            getFlags: () => getFlags(session),
            addFlags: (f) => { sessionDirty = true; return addFlags(session, f); },
        });
        if (!r.ok) return { ...this.view(loc, chat), ok: false, message: r.message };

        const newEvents = r.newEvents;
        const end = checkEnd({ agent, chat, session, position });
        if (end) {
            chat.endedAt = Date.now();
            chat.endReason = end.reason;
            const sys = event('system', end.message);
            chat.events.push(sys);
            newEvents.push(sys);
        }
        await AgentChatStore.save(chat);
        if (sessionDirty) await SessionService.saveSession(session);
        // Player view: no debug.
        return this.view(loc, chat, newEvents, { provider: r.provider, model: r.model, usage: r.usage, latency_ms: r.latency_ms });
    }

    /**
     * Idle poll (~every 30-60 s from the chat UI): fires any due timeline entries so Rory
     * can text unprompted. Cheap when nothing is due (one content read, no model call).
     */
    static async tick(userId: string, trailRef: string): Promise<AgentChatResponse> {
        const loc = await this.locate(userId, trailRef);
        if ('error' in loc) return { ok: false, message: loc.error };
        const { agent, session } = loc;
        return withChatLock(`${userId}|${trailRef}|${loc.position}`, async () => {
            const chat = await this.loadOrStart(userId, trailRef, loc);
            if (chat.endedAt) return this.view(loc, chat);
            let sessionDirty = false;
            const r = await fireDueTimeline({
                agent, trailRef, chat,
                getFlags: () => getFlags(session),
                addFlags: (f) => { sessionDirty = true; return addFlags(session, f); },
            });
            if (r.events.length) {
                chat.events.push(...r.events);
                await AgentChatStore.save(chat);
                if (sessionDirty) await SessionService.saveSession(session);
            }
            return this.view(loc, chat, r.events);
        });
    }

    /** Engine hook: an agent step may only advance once its chat has ended. */
    static async isEnded(userId: string, trailRef: string, position: number): Promise<boolean> {
        const chat = await AgentChatStore.get(userId, trailRef, position);
        return !!chat?.endedAt;
    }
}
