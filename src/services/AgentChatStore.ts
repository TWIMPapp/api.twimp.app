// Server-side chat history for agent steps, so a refresh resumes the chat.
// Supabase table agent_chat_sessions (service-role only, see AgentStore.ts) when the
// agent store is configured. JSON files under src/data/agent-sessions/ (gitignored)
// are the offline fallback, and are still read if a chat has no row yet.
import fs from 'fs';
import path from 'path';
import { AgentChatState } from '../agents/types';
import { AgentStore, agentStoreMode } from './AgentStore';

const DIR = process.env.AGENT_SESSIONS_DIR || path.join(process.cwd(), 'src/data/agent-sessions');
const safe = (s: string) => s.replace(/[^a-z0-9_@.-]/gi, '_');

function fileFor(userId: string, trailRef: string, position: number): string {
    return path.join(DIR, `${safe(userId)}__${safe(trailRef)}__${position}.json`);
}

function readFile(userId: string, trailRef: string, position: number): AgentChatState | null {
    const f = fileFor(userId, trailRef, position);
    if (!fs.existsSync(f)) return null;
    try {
        return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
        return null;
    }
}

export class AgentChatStore {
    static async get(userId: string, trailRef: string, position: number): Promise<AgentChatState | null> {
        if (agentStoreMode() === 'supabase') {
            const r = await AgentStore.getChat(userId, trailRef, position);
            if (r.found) return r.state as AgentChatState;
            if (r.error) console.error(`[AgentChatStore] Supabase read failed, using file: ${r.error}`);
        }
        return readFile(userId, trailRef, position);
    }

    static async save(state: AgentChatState): Promise<void> {
        if (agentStoreMode() === 'supabase') return AgentStore.saveChat(state);
        if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(fileFor(state.userId, state.trailRef, state.position), JSON.stringify(state, null, 2));
    }

    static async clear(userId: string, trailRef: string): Promise<void> {
        await AgentStore.clearChats(userId, trailRef);
        if (!fs.existsSync(DIR)) return;
        const prefix = `${safe(userId)}__${safe(trailRef)}__`;
        for (const f of fs.readdirSync(DIR)) if (f.startsWith(prefix)) fs.unlinkSync(path.join(DIR, f));
    }
}
