// Man in a Box: server side of a { "type": "agent" } step.
// The client only ever sends the player's text. The agent id, trail content,
// flags and history are all resolved here from the session.
import { getAgent } from '../agents/registry';
import { AgentChatState, AgentDefinition, ChatEvent } from '../agents/types';
import { checkEnd, moderateAgentOutput, moderatePlayerInput } from '../agents/hooks';
import { runModelTurn } from '../agents/model';
import { AgentContentService } from './AgentContentService';
import { AgentChatStore } from './AgentChatStore';
import { SessionService, GameSession } from './SessionService';
import { TrailService } from './TrailService';
import { addFlags, getFlags } from '../utils/sessionFlags';

const MAX_TOOL_ROUNDS = 3;
const MAX_TOKENS = 300;

const TOOLS = [
    {
        name: 'examine',
        description: 'Feel, touch, listen to, smell or check something in or around the box. Returns exactly what Rory senses. Use the short name of the thing the player asked about.',
        input_schema: {
            type: 'object',
            properties: { target: { type: 'string', description: 'The thing to examine, 1-3 words, e.g. "lid", "walls", "pocket".' } },
            required: ['target'],
        },
    },
    {
        name: 'remember',
        description: "Try to remember something from Rory's past. Returns exactly what he recalls, or that he can't remember.",
        input_schema: {
            type: 'object',
            properties: { topic: { type: 'string', description: 'The memory topic, 1-3 words, e.g. "last night", "van", "work".' } },
            required: ['topic'],
        },
    },
];

const newId = () => Math.random().toString(36).slice(2, 11);
const event = (kind: ChatEvent['kind'], text: string, extra: Partial<ChatEvent> = {}): ChatEvent =>
    ({ id: newId(), kind, text, created: Date.now(), ...extra });

interface Located {
    session: GameSession;
    agent: AgentDefinition;
    position: number;
    task: any;
}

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
        const agent = getAgent(task.agent);
        if (!agent) return { error: `Unknown agent: ${task.agent}` };
        return { session, agent, position: session.task, task };
    }

    private static async loadOrStart(userId: string, trailRef: string, loc: Located): Promise<AgentChatState> {
        const existing = await AgentChatStore.get(userId, trailRef, loc.position);
        if (existing) return existing;
        const chat: AgentChatState = {
            userId, trailRef, agentId: loc.agent.id, position: loc.position,
            events: loc.agent.opening.map(t => event('agent', t)),
            // Seed the model history with the opening so it knows what it already said.
            modelMessages: [
                { role: 'user', content: '[The player has just picked up the phone.]' },
                { role: 'assistant', content: loc.agent.opening.join('\n') },
            ],
            playerTurns: 0,
            startedAt: Date.now(),
        };
        await AgentChatStore.save(chat);
        return chat;
    }

    private static view(loc: Located, chat: AgentChatState, newEvents: ChatEvent[] = [], meta: any = {}): AgentChatResponse {
        return {
            ok: true,
            agent: { id: loc.agent.id, name: loc.agent.displayName },
            events: chat.events,
            new_events: newEvents,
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
        const { agent, session } = loc;
        const chat = await this.loadOrStart(userId, trailRef, loc);
        if (chat.endedAt) return this.view(loc, chat);

        const mod = moderatePlayerInput(rawText);
        if (!mod.allow) return { ...this.view(loc, chat), ok: false, message: mod.reason };

        const newEvents: ChatEvent[] = [event('player', mod.text)];
        chat.playerTurns += 1;
        const messages = [...chat.modelMessages, { role: 'user', content: mod.text }];

        const story = AgentContentService.load(trailRef, agent.id, 'story');
        const backstory = AgentContentService.load(trailRef, agent.id, 'backstory');
        let flags = getFlags(session);
        let provider = '';
        let model = '';
        let sessionDirty = false;
        const t0 = Date.now();
        const usage = { input_tokens: 0, output_tokens: 0, model_calls: 0 };

        try {
            for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
                const r = await runModelTurn({ model: agent.model, system: agent.systemPrompt, messages, tools: TOOLS, maxTokens: MAX_TOKENS });
                provider = r.provider; model = r.model;
                usage.model_calls += 1;
                usage.input_tokens += r.usage?.input_tokens || 0;
                usage.output_tokens += r.usage?.output_tokens || 0;
                messages.push({ role: 'assistant', content: r.content });

                const toolResults: any[] = [];
                for (const block of r.content) {
                    if (block.type === 'text' && block.text?.trim()) {
                        newEvents.push(event('agent', moderateAgentOutput(block.text.trim())));
                    } else if (block.type === 'tool_use') {
                        const isExamine = block.name === 'examine';
                        const query = String(isExamine ? block.input?.target : block.input?.topic ?? '');
                        const res = isExamine
                            ? AgentContentService.lookup(story, query, flags, agent.examineMiss)
                            : AgentContentService.lookup(backstory, query, flags, agent.rememberMiss);
                        if (res.setFlags.length) { flags = addFlags(session, res.setFlags); sessionDirty = true; }
                        newEvents.push(event('narration', res.text, { tool: isExamine ? 'examine' : 'remember', tool_input: query }));
                        console.log(`[AgentChat] ${block.name}("${query}") -> ${res.hit ? 'HIT ' + res.entry : res.locked ? 'LOCKED ' + res.entry : 'MISS'}${res.setFlags.length ? ' sets ' + res.setFlags.join(',') : ''}`);
                        // The model sees the text plus a reminder that the player has already read it,
                        // which stops Rory restating the narration line by line.
                        toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: `${res.text}\n\n(The player has just read this as narration. React briefly in character, under 30 words. Do not repeat or paraphrase the details. Add no new facts.)` });
                    }
                }
                if (!toolResults.length || r.stop_reason !== 'tool_use') break;
                messages.push({ role: 'user', content: toolResults });
            }
        } catch (e: any) {
            console.error('[AgentChat] model error:', e?.status || '', e?.message || e);
            // Don't burn the turn or keep a dangling user message on failure.
            chat.playerTurns -= 1;
            return { ...this.view(loc, chat), ok: false, message: 'Rory went quiet. Try again in a moment.' };
        }

        // History must end on an assistant turn for the next request.
        const tail = messages[messages.length - 1];
        if (tail?.role === 'user') messages.push({ role: 'assistant', content: '...' });
        chat.modelMessages = messages;
        chat.events.push(...newEvents);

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
        const latency_ms = Date.now() - t0;
        console.log(`[AgentChat] turn ${chat.playerTurns}: ${latency_ms}ms, ${usage.model_calls} call(s), in ${usage.input_tokens} / out ${usage.output_tokens} tokens`);
        return this.view(loc, chat, newEvents, { provider, model, usage, latency_ms });
    }

    /** Engine hook: an agent step may only advance once its chat has ended. */
    static async isEnded(userId: string, trailRef: string, position: number): Promise<boolean> {
        const chat = await AgentChatStore.get(userId, trailRef, position);
        return !!chat?.endedAt;
    }
}
