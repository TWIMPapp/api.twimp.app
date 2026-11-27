// Clean extension points for later Man in a Box phases. The prototype only
// implements the per-step turn cap; the rest are deliberate no-ops.
import { AgentChatState, AgentDefinition, EndReason } from './types';
import { GameSession } from '../services/SessionService';

export interface EndCheckContext {
    agent: AgentDefinition;
    chat: AgentChatState;
    session: GameSession;
    /** Optional live position sent with the message (for the GPS ending). */
    position?: { lat: number; lng: number; accuracy?: number };
}

export interface EndResult {
    reason: EndReason;
    /** Shown verbatim as a system line when the chat ends. */
    message: string;
}

type EndChecker = (ctx: EndCheckContext) => EndResult | null;

const turnCap: EndChecker = ({ agent, chat }) =>
    chat.playerTurns >= agent.maxPlayerTurns
        ? { reason: 'turn_cap', message: 'The line goes quiet. The phone shows: CALL ENDED.' }
        : null;

// LATER: air timer. Real-time limit from chat.startedAt (per-trail config).
const airTimer: EndChecker = () => null;
// LATER: battery. Usage cap (tokens/turns) shown as the phone battery.
const battery: EndChecker = () => null;
// LATER: GPS arrival. Player reaches the next location -> rescue ending.
const gpsArrival: EndChecker = () => null;

const END_CHECKERS: EndChecker[] = [airTimer, battery, gpsArrival, turnCap];

export function checkEnd(ctx: EndCheckContext): EndResult | null {
    for (const c of END_CHECKERS) {
        const r = c(ctx);
        if (r) return r;
    }
    return null;
}

// LATER: moderation (input classifier, 18+ screen, abuse handling).
// Prototype: length limit only; the persona handles steering in character.
export function moderatePlayerInput(text: string): { allow: boolean; text: string; reason?: string } {
    const trimmed = String(text ?? '').trim().slice(0, 300);
    if (!trimmed) return { allow: false, text: '', reason: 'empty' };
    return { allow: true, text: trimmed };
}

// LATER: output moderation before the reply reaches the player.
export function moderateAgentOutput(text: string): string {
    return text;
}
