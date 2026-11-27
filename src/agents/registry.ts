import fs from 'fs';
import path from 'path';
import { AgentDefinition, AgentPersonaFile } from './types';
import { RORY_DEFAULTS, RORY_ID } from './rory';

export const PERSONA_DIR = process.env.AGENT_PERSONA_DIR || path.join(process.cwd(), 'src/data/agent-personas');

const KNOWN: Record<string, { maxPlayerTurns: number; model: string }> = {
    [RORY_ID]: RORY_DEFAULTS,
};

export function personaPath(id: string): string {
    return path.join(PERSONA_DIR, `${id.replace(/[^a-z0-9_-]/gi, '_')}.json`);
}

export function loadPersona(id: string): AgentPersonaFile | null {
    const f = personaPath(id);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
}

/** Read fresh on every call so edits in the local editor apply to the next message. */
export function getAgent(id: string | undefined): AgentDefinition | undefined {
    if (!id) return undefined;
    const key = id.toLowerCase();
    const defaults = KNOWN[key];
    if (!defaults) return undefined;
    const p = loadPersona(key);
    if (!p) return undefined;
    return {
        id: key,
        displayName: p.displayName,
        systemPrompt: p.systemPrompt,
        opening: p.opening,
        examineMiss: p.examineMiss,
        rememberMiss: p.rememberMiss,
        ...defaults,
    };
}
