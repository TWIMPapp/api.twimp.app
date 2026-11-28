// Man in a Box: Supabase store for agent personas, per-trail content and chat history.
// Tables (migrations/006_agent_store.sql): agent_personas, agent_content,
// agent_chat_sessions, agent_store_revisions. RLS on with no policies, so only the
// service-role key can read or write them (clue answers never reach the anon key).
//
// Credentials: AGENT_STORE_SUPABASE_URL / AGENT_STORE_SUPABASE_KEY if set, else
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY. The separate names let local harnesses
// keep the main Supabase client off (file game sessions) while still using this store.
// AGENT_STORE=file forces the old JSON files (unit tests, offline work).
import { createClient, SupabaseClient } from '@supabase/supabase-js';

let client: SupabaseClient | null | undefined;

export function agentStoreClient(): SupabaseClient | null {
    if (client !== undefined) return client;
    const url = process.env.AGENT_STORE_SUPABASE_URL || process.env.SUPABASE_URL;
    const key = process.env.AGENT_STORE_SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    client = process.env.AGENT_STORE === 'file' || !url || !key
        ? null
        : createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    return client;
}

export const agentStoreMode = (): 'supabase' | 'files' => (agentStoreClient() ? 'supabase' : 'files');

async function revision(db: SupabaseClient, table: string, rowKey: string, data: any) {
    const { error } = await db.from('agent_store_revisions').insert({ table_name: table, row_key: rowKey, data });
    if (error) console.error(`[AgentStore] revision insert failed (${table} ${rowKey}): ${error.message}`);
}

export class AgentStore {
    // ---- personas ----
    static async getPersona(agentId: string): Promise<{ found: boolean; persona?: any; error?: string }> {
        const db = agentStoreClient();
        if (!db) return { found: false, error: 'not configured' };
        const { data, error } = await db.from('agent_personas').select('persona').eq('agent_id', agentId).maybeSingle();
        if (error) return { found: false, error: error.message };
        return data ? { found: true, persona: data.persona } : { found: false };
    }

    static async savePersona(agentId: string, persona: any): Promise<void> {
        const db = agentStoreClient();
        if (!db) throw new Error('agent store not configured');
        const prev = await this.getPersona(agentId);
        if (prev.found) await revision(db, 'agent_personas', agentId, prev.persona);
        const { error } = await db.from('agent_personas').upsert({ agent_id: agentId, persona, updated_at: new Date().toISOString() });
        if (error) throw new Error(`save persona: ${error.message}`);
    }

    // ---- content ----
    static async getContent(trailRef: string, agentId: string, kind: string): Promise<{ found: boolean; content?: any; error?: string }> {
        const db = agentStoreClient();
        if (!db) return { found: false, error: 'not configured' };
        const { data, error } = await db.from('agent_content').select('content')
            .eq('trail_ref', trailRef).eq('agent_id', agentId).eq('kind', kind).maybeSingle();
        if (error) return { found: false, error: error.message };
        return data ? { found: true, content: data.content } : { found: false };
    }

    static async saveContent(trailRef: string, agentId: string, kind: string, content: any): Promise<void> {
        const db = agentStoreClient();
        if (!db) throw new Error('agent store not configured');
        const prev = await this.getContent(trailRef, agentId, kind);
        if (prev.found) await revision(db, 'agent_content', `${trailRef}/${agentId}/${kind}`, prev.content);
        const { error } = await db.from('agent_content').upsert({ trail_ref: trailRef, agent_id: agentId, kind, content, updated_at: new Date().toISOString() });
        if (error) throw new Error(`save content: ${error.message}`);
    }

    static async listTrails(agentId?: string): Promise<string[]> {
        const db = agentStoreClient();
        if (!db) return [];
        let q = db.from('agent_content').select('trail_ref');
        if (agentId) q = q.eq('agent_id', agentId);
        const { data, error } = await q;
        if (error) { console.error(`[AgentStore] list trails: ${error.message}`); return []; }
        return [...new Set((data || []).map((r: any) => r.trail_ref as string))];
    }

    // ---- chat sessions ----
    static async getChat(userId: string, trailRef: string, position: number): Promise<{ found: boolean; state?: any; error?: string }> {
        const db = agentStoreClient();
        if (!db) return { found: false, error: 'not configured' };
        const { data, error } = await db.from('agent_chat_sessions').select('state')
            .eq('user_id', userId).eq('trail_ref', trailRef).eq('position', position).maybeSingle();
        if (error) return { found: false, error: error.message };
        return data ? { found: true, state: data.state } : { found: false };
    }

    static async saveChat(state: { userId: string; trailRef: string; position: number; agentId: string }): Promise<void> {
        const db = agentStoreClient();
        if (!db) throw new Error('agent store not configured');
        const { error } = await db.from('agent_chat_sessions').upsert({
            user_id: state.userId, trail_ref: state.trailRef, position: state.position, agent_id: state.agentId,
            state, updated_at: new Date().toISOString(),
        });
        if (error) throw new Error(`save chat: ${error.message}`);
    }

    static async clearChats(userId: string, trailRef: string): Promise<void> {
        const db = agentStoreClient();
        if (!db) return;
        const { error } = await db.from('agent_chat_sessions').delete().eq('user_id', userId).eq('trail_ref', trailRef);
        if (error) console.error(`[AgentStore] clear chats: ${error.message}`);
    }
}
