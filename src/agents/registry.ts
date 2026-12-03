import fs from 'fs';
import path from 'path';
import { AgentDefinition, AgentPersonaFile } from './types';
import { RORY_DEFAULTS, RORY_ID } from './rory';
import { AgentStore, agentStoreMode } from '../services/AgentStore';

// Personas live in Supabase (agent_personas, service-role only) when the agent store
// is configured; src/data/agent-personas/<id>.json is the seed/fallback.
export const PERSONA_DIR = process.env.AGENT_PERSONA_DIR || path.join(process.cwd(), 'src/data/agent-personas');

const KNOWN: Record<string, { maxPlayerTurns: number; endMessage: string; typing: any; model: string }> = {
    [RORY_ID]: RORY_DEFAULTS,
};

export function personaPath(id: string): string {
    return path.join(PERSONA_DIR, `${id.replace(/[^a-z0-9_-]/gi, '_')}.json`);
}

export function loadPersonaFile(id: string): AgentPersonaFile | null {
    const f = personaPath(id);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
}

/** Supabase row if present, else the seed file. Read fresh every call. */
export async function loadPersona(id: string): Promise<AgentPersonaFile | null> {
    if (agentStoreMode() === 'supabase') {
        const r = await AgentStore.getPersona(id);
        if (r.found) return r.persona as AgentPersonaFile;
        if (r.error) console.error(`[AgentRegistry] Supabase persona read failed for ${id}, using file: ${r.error}`);
    }
    return loadPersonaFile(id);
}

/** Writes to Supabase when configured (never the file), else to the seed file. */
export async function savePersona(id: string, persona: AgentPersonaFile): Promise<void> {
    if (agentStoreMode() === 'supabase') return AgentStore.savePersona(id, persona);
    fs.writeFileSync(personaPath(id), JSON.stringify(persona, null, 2) + '\n');
}

/** Read fresh on every call so edits in the local editor apply to the next message. */
export async function getAgent(id: string | undefined): Promise<AgentDefinition | undefined> {
    if (!id) return undefined;
    const key = id.toLowerCase();
    const defaults = KNOWN[key];
    if (!defaults) return undefined;
    const p = await loadPersona(key);
    if (!p) return undefined;
    return {
        id: key,
        displayName: p.displayName,
        systemPrompt: p.systemPrompt,
        opening: p.opening,
        examineMiss: p.examineMiss,
        rememberMiss: p.rememberMiss,
        ...defaults,
        typing: p.typing || defaults.typing,
    };
}
