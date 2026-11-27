// Server-side chat history for agent steps, so a refresh resumes the chat.
// Prototype: JSON files under src/data/agent-sessions/ (gitignored).
// LATER: Supabase table agent_chat_sessions (see migrations/006_agent_chat_sessions.sql,
// NOT applied), service-role only.
import fs from 'fs';
import path from 'path';
import { AgentChatState } from '../agents/types';

const DIR = process.env.AGENT_SESSIONS_DIR || path.join(process.cwd(), 'src/data/agent-sessions');

function fileFor(userId: string, trailRef: string, position: number): string {
    const safe = (s: string) => s.replace(/[^a-z0-9_@.-]/gi, '_');
    return path.join(DIR, `${safe(userId)}__${safe(trailRef)}__${position}.json`);
}

export class AgentChatStore {
    static async get(userId: string, trailRef: string, position: number): Promise<AgentChatState | null> {
        const f = fileFor(userId, trailRef, position);
        if (!fs.existsSync(f)) return null;
        try {
            return JSON.parse(fs.readFileSync(f, 'utf8'));
        } catch {
            return null;
        }
    }

    static async save(state: AgentChatState): Promise<void> {
        if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(fileFor(state.userId, state.trailRef, state.position), JSON.stringify(state, null, 2));
    }

    static async clear(userId: string, trailRef: string): Promise<void> {
        if (!fs.existsSync(DIR)) return;
        const safe = (s: string) => s.replace(/[^a-z0-9_@.-]/gi, '_');
        const prefix = `${safe(userId)}__${safe(trailRef)}__`;
        for (const f of fs.readdirSync(DIR)) if (f.startsWith(prefix)) fs.unlinkSync(path.join(DIR, f));
    }
}
