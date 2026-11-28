// Seed the Supabase agent store from the JSON files (personas, per-trail content,
// and optionally chat history). Safe to re-run: only rows that don't exist yet are
// written, unless --overwrite (content/persona) is given.
//   npx tsx scripts/agent-store-seed.ts [--chats] [--overwrite] [--dry-run]
// Needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (or AGENT_STORE_SUPABASE_URL + AGENT_STORE_SUPABASE_KEY).
import fs from 'fs';
import path from 'path';
import { AgentStore, agentStoreMode } from '../src/services/AgentStore';
import { CONTENT_DIR } from '../src/services/AgentContentService';
import { PERSONA_DIR } from '../src/agents/registry';

const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry-run'), OVERWRITE = args.has('--overwrite'), CHATS = args.has('--chats');
const SESSIONS_DIR = process.env.AGENT_SESSIONS_DIR || path.join(process.cwd(), 'src/data/agent-sessions');

async function main() {
    if (agentStoreMode() !== 'supabase') { console.error('Agent store not configured'); process.exit(1); }
    const out: string[] = [];
    for (const f of fs.readdirSync(PERSONA_DIR).filter(f => f.endsWith('.json'))) {
        const id = f.replace(/\.json$/, '');
        const persona = JSON.parse(fs.readFileSync(path.join(PERSONA_DIR, f), 'utf8'));
        const cur = await AgentStore.getPersona(id);
        if (cur.error) throw new Error(cur.error);
        if (cur.found && !OVERWRITE) { out.push(`persona ${id}: exists, skipped`); continue; }
        if (!DRY) await AgentStore.savePersona(id, persona);
        out.push(`persona ${id}: ${cur.found ? 'overwritten' : 'inserted'}`);
    }
    for (const trail of fs.readdirSync(CONTENT_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)) {
        for (const f of fs.readdirSync(path.join(CONTENT_DIR, trail)).filter(f => /^[a-z0-9_-]+\.(story|backstory|timeline)\.json$/i.test(f))) {
            const [agent, kind] = f.split('.');
            const content = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, trail, f), 'utf8'));
            const cur = await AgentStore.getContent(trail, agent, kind);
            if (cur.error) throw new Error(cur.error);
            if (cur.found && !OVERWRITE) { out.push(`content ${trail}/${agent}/${kind}: exists, skipped`); continue; }
            if (!DRY) await AgentStore.saveContent(trail, agent, kind, content);
            out.push(`content ${trail}/${agent}/${kind}: ${cur.found ? 'overwritten' : 'inserted'} (${content.entries?.length ?? 0} entries)`);
        }
    }
    if (CHATS && fs.existsSync(SESSIONS_DIR)) {
        let ins = 0, skip = 0, bad = 0;
        for (const f of fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json'))) {
            let st: any;
            try { st = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, f), 'utf8')); } catch { bad++; continue; }
            if (!st?.userId || !st?.trailRef || typeof st.position !== 'number' || !st.agentId) { bad++; continue; }
            const cur = await AgentStore.getChat(st.userId, st.trailRef, st.position);
            if (cur.error) throw new Error(cur.error);
            if (cur.found) { skip++; continue; } // never overwrite a chat that already lives in Supabase
            if (!DRY) await AgentStore.saveChat(st);
            ins++;
        }
        out.push(`chats: ${ins} inserted, ${skip} already in Supabase, ${bad} unreadable/skipped`);
    }
    console.log((DRY ? '[dry run] ' : '') + out.join('\n'));
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
