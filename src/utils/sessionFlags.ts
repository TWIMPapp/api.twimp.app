// Story flags live on the game session alongside the single `state` value.
// Stored inside session.input under a reserved key so the existing
// game_sessions schema (input jsonb) needs no migration for the prototype.
import { GameSession } from '../services/SessionService';

export const FLAGS_KEY = '__flags';

export function getFlags(session: GameSession): string[] {
    const raw = session.input?.[FLAGS_KEY];
    if (!raw) return [];
    try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? v.map(String) : [];
    } catch {
        return [];
    }
}

export function addFlags(session: GameSession, add: string[]): string[] {
    const set = new Set(getFlags(session));
    add.forEach(f => set.add(f));
    const out = [...set];
    session.input = session.input || {};
    session.input[FLAGS_KEY] = JSON.stringify(out);
    return out;
}
