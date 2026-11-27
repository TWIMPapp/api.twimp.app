// Deterministic lookups for agent tools (examine / remember).
// The model only chooses WHEN to call these; the text returned is fixed,
// written by the story owner, and shown to the player verbatim.
import fs from 'fs';
import path from 'path';
import type { AgentContentEntry, AgentContentFile } from '../agents/types';

export type ContentKind = 'story' | 'backstory';

// Prototype store: server-side JSON files, never served to the client.
//   src/data/agent-content/<trail_ref>/<agent_id>.<kind>.json
// Later phase: a private Supabase table (service-role only), same shape.
const CONTENT_DIR = process.env.AGENT_CONTENT_DIR || path.join(process.cwd(), 'src/data/agent-content');

export interface LookupResult {
    hit: boolean;
    /** True when the name matched but requirements weren't met. */
    locked: boolean;
    text: string;
    entry?: string;
    setFlags: string[];
}

export class AgentContentService {
    static normalise(input: string): string {
        return String(input ?? '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^(the|a|an|my|your|that|this)\s+/, '')
            .trim();
    }

    static load(trailRef: string, agentId: string, kind: ContentKind): AgentContentFile | null {
        const safeTrail = trailRef.replace(/[^a-z0-9_-]/gi, '_');
        const safeAgent = agentId.replace(/[^a-z0-9_-]/gi, '_');
        const file = path.join(CONTENT_DIR, safeTrail, `${safeAgent}.${kind}.json`);
        if (!fs.existsSync(file)) return null;
        try {
            return JSON.parse(fs.readFileSync(file, 'utf8')) as AgentContentFile;
        } catch (e) {
            console.error(`[AgentContent] bad JSON in ${file}:`, e);
            return null;
        }
    }

    static lookup(
        file: AgentContentFile | null,
        query: string,
        flags: string[],
        missText: string
    ): LookupResult {
        const q = this.normalise(query);
        const miss: LookupResult = { hit: false, locked: false, text: missText, setFlags: [] };
        if (!file || !q) return miss;

        const matches = (e: AgentContentEntry) =>
            [e.name, ...(e.aliases || [])].some(n => this.normalise(n) === q);

        // Several entries may share a name with different gates (e.g. "latch"
        // before and after it opens). Prefer the last unlocked one in file order.
        const candidates = file.entries.filter(matches);
        if (!candidates.length) return miss;

        const have = new Set(flags);
        const unlocked = candidates.filter(e => (e.requires || []).every(f => have.has(f)));
        if (unlocked.length) {
            const e = unlocked[unlocked.length - 1];
            return { hit: true, locked: false, text: e.text, entry: e.name, setFlags: e.sets || [] };
        }
        const lockedWithText = candidates.find(e => e.locked_text);
        if (lockedWithText) {
            return { hit: false, locked: true, text: lockedWithText.locked_text!, entry: lockedWithText.name, setFlags: [] };
        }
        return miss;
    }
}
