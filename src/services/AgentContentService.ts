// examine / remember lookups for agent steps.
//  1. Rory states his intended action as a short sentence.
//  2. Fast path: exact (normalised) match against an entry's check/examples.
//  3. Otherwise a tiny classifier call (no persona, never sees any response
//     text; gets the player's last message + Rory's previous line for purpose)
//     picks exactly one entry id or "none".
//  4. A vague/blanket search (check everywhere, check everything, search the
//     whole box, or a long list of places at once) never matches an entry and
//     never counts as an empty find. Rory is told to push back instead.
//  5. If the player asks to go next / move on / keep going / what did you find,
//     the unique next step of an already-started requires/sets/unless chain is
//     chosen directly (no classifier). An explicit "repeat" / "say that again"
//     re-serves the last revealed step only. Already-given chain steps never
//     re-enter the candidate pool.
//  6. Deterministic flag + time gating (unlock_after_minutes, measured from chat.startedAt). A regular hit is a recommended reply (Rory may send it as is, paraphrase, or adapt). A locked_text hit is sent verbatim as Rory's only reply. An empty text or empty locked_text is treated as a miss.
import fs from 'fs';
import path from 'path';
import type { AgentContentEntry, AgentContentFile } from '../agents/types';
import type { ClassifyResult, ClassifyContext } from '../agents/classifier';

export type ContentKind = 'story' | 'backstory' | 'timeline';

// Store: Supabase table agent_content (service-role only, see AgentStore.ts), never
// served to the client. Seed/fallback JSON files, same shape:
//   src/data/agent-content/<trail_ref>/<agent_id>.<kind>.json
export const CONTENT_DIR = process.env.AGENT_CONTENT_DIR || path.join(process.cwd(), 'src/data/agent-content');
const MATCH_LOG = process.env.AGENT_MATCH_LOG || path.join(process.cwd(), 'src/data/agent-sessions/match-log.jsonl');

export const VAGUE_SEARCH_TEXT = 'The request is too vague to check.';

export interface LookupResult {
    hit: boolean;
    /** True when an entry matched but its requirements weren't met. */
    locked: boolean;
    /** True when the action or the player's message is a blanket/vague search. */
    vague?: boolean;
    text: string;
    entry?: string;
    setFlags: string[];
    method: 'exact' | 'classifier' | 'none' | 'vague' | 'advance' | 'repeat';
    classifier_ms?: number;
}

const safe = (s: string) => s.replace(/[^a-z0-9_-]/gi, '_');

export class AgentContentService {
    /** Wired to agents/classifier by AgentChatService; swappable in unit tests. */
    static classify: (action: string, entries: AgentContentEntry[], ctx?: ClassifyContext) => Promise<ClassifyResult> =
        async () => ({ id: null, ms: 0, error: 'classifier not wired' });

    static normalise(input: string): string {
        return String(input ?? '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^(the|a|an|my|your|that|this)\s+/, '')
            .trim();
    }

    /**
     * True for a blanket search ("check everywhere", "check everything",
     * "search the whole box", "anything on you", or a long list of places at
     * once). A request scoped to one named place is not vague, even if it
     * says "everything in your pockets".
     */
    static isVagueSearch(input: string): boolean {
        const q = this.normalise(input);
        if (!q) return false;
        const placeRe = /\b(walls?|floor|ceiling|lid|roof|pockets?|clothes|clothing|jacket|phone|sides?|bottom|corners?|body|hands?|shoes?|trainers?|jeans)\b/g;
        const places = new Set((q.match(placeRe) || []).map(p => p.replace(/s$/, '')));
        const oneNamedPlace = places.size === 1;
        if (/\b(every\s*where|the whole box|the entire box|all over)\b/.test(q)) return true;
        if (/\bevery\s*thing\b/.test(q)) return !(oneNamedPlace);
        if (/\bany(thing)? on (you|me|myself)\b/.test(q) && !/\bpockets?\b/.test(q)) return true;
        return places.size >= 3;
    }

    static filePath(trailRef: string, agentId: string, kind: ContentKind): string {
        return path.join(CONTENT_DIR, safe(trailRef), `${safe(agentId)}.${kind}.json`);
    }

    /**
     * Supabase store (AgentStore), wired by AgentChatService like `classify` so this
     * file stays importable by the plain-node unit tests. When enabled, Supabase is
     * the source of truth; the JSON files are only a seed/fallback for missing rows.
     */
    static remote: {
        enabled: () => boolean;
        getContent: (trailRef: string, agentId: string, kind: string) => Promise<{ found: boolean; content?: any; error?: string }>;
        saveContent: (trailRef: string, agentId: string, kind: string, content: any) => Promise<void>;
        listTrails: (agentId?: string) => Promise<string[]>;
    } | null = null;

    static storeMode(): 'supabase' | 'files' {
        return this.remote?.enabled() ? 'supabase' : 'files';
    }

    /** Supabase row if present, else the seed JSON file. Read fresh every call. */
    static async load(trailRef: string, agentId: string, kind: ContentKind): Promise<AgentContentFile | null> {
        if (this.remote?.enabled()) {
            const r = await this.remote.getContent(trailRef, agentId, kind);
            if (r.found) return r.content as AgentContentFile;
            if (r.error) console.error(`[AgentContent] Supabase read failed for ${trailRef}/${agentId}/${kind}, using file: ${r.error}`);
        }
        return this.loadFile(trailRef, agentId, kind);
    }

    /** Writes to Supabase when configured (never the files), else to the JSON file. */
    static async save(trailRef: string, agentId: string, kind: ContentKind, data: AgentContentFile): Promise<void> {
        if (this.remote?.enabled()) return this.remote.saveContent(trailRef, agentId, kind, data);
        this.saveFile(trailRef, agentId, kind, data);
    }

    static async listTrails(agentId?: string): Promise<string[]> {
        const remote = this.remote?.enabled() ? await this.remote.listTrails(agentId) : [];
        return [...new Set([...remote, ...this.listFileTrails()])].sort();
    }

    // ---- seed / fallback JSON files ----
    static loadFile(trailRef: string, agentId: string, kind: ContentKind): AgentContentFile | null {
        const file = this.filePath(trailRef, agentId, kind);
        if (!fs.existsSync(file)) return null;
        try {
            return JSON.parse(fs.readFileSync(file, 'utf8')) as AgentContentFile;
        } catch (e) {
            console.error(`[AgentContent] bad JSON in ${file}:`, e);
            return null;
        }
    }

    static saveFile(trailRef: string, agentId: string, kind: ContentKind, data: AgentContentFile): void {
        const file = this.filePath(trailRef, agentId, kind);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    }

    static listFileTrails(): string[] {
        if (!fs.existsSync(CONTENT_DIR)) return [];
        return fs.readdirSync(CONTENT_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    }

    /** Exact (normalised) match on check or examples. */
    static exactMatch(file: AgentContentFile | null, action: string): AgentContentEntry | undefined {
        const q = this.normalise(action);
        if (!file || !q) return undefined;
        return file.entries.find(e => [e.check, ...(e.examples || [])].some(n => this.normalise(n) === q));
    }

    /**
     * The entries that can currently be matched. Dropped, so they never compete with the entry
     * that is actually next in a chain: entries switched off by `unless`, and entries that are
     * locked (flags/time not met) with no `locked_text` (they would only have read as a miss).
     * Locked entries WITH locked_text stay, so their verbatim locked reply still works.
     */
    /** True when the player (or Rory's action) is asking to go on to the next step of a chain already in progress. */
    static isChainAdvance(input: string): boolean {
        const q = this.normalise(input);
        if (!q) return false;
        if (/\b(what('?s| is) next|what about the next|the next one|next one|and the next|keep (going|feeling)|move on|go on|feel further|further along|what did you find|what have you found|what did you get)\b/.test(q)) return true;
        // "next" as a command, including after a decoded letter: "L. Next", "ok next"
        if (/\bnext\b/.test(q) && !/\bnext (to|week|time|door|day|month|year)\b/.test(q)) return true;
        return false;
    }

    /** True when the player is asking to hear the last revealed chain step again. */
    static isChainRepeat(input: string): boolean {
        const q = this.normalise(input);
        if (!q) return false;
        return /\b(say (that|it) again|repeat( that| it| the last)?|what was the (last|previous) one|the last one again|read (that|it|the last one) again)\b/.test(q);
    }

    /**
     * Rebuild effective flags and already-revealed entry ids from prior examine hits
     * (debug log). Recovers a chain if session flags lagged behind a saved hit.
     */
    static flagsFromHits(flags: string[], debug?: Array<{ outcome?: string; sets?: string[]; flags_after?: string[]; matched_id?: string | null }>): { flags: string[]; revealedIds: string[] } {
        const extra: string[] = [];
        const revealedIds: string[] = [];
        for (const d of debug || []) {
            if (d.outcome === 'hit' && d.matched_id) revealedIds.push(d.matched_id);
            if (d.outcome === 'hit' && d.sets?.length) extra.push(...d.sets);
            if (d.flags_after?.length) extra.push(...d.flags_after);
        }
        return { flags: [...new Set([...flags, ...extra])], revealedIds: [...new Set(revealedIds)] };
    }

    /**
     * The unique next step of a requires/sets/unless chain that has already started
     * (a predecessor with the same check has set a required flag).
     */
    static nextInChain(file: AgentContentFile | null, flags: string[], elapsedMin: number = Infinity, revealedIds: string[] = []): AgentContentEntry | undefined {
        if (!file) return undefined;
        const have = new Set(flags);
        const live = this.candidates(file, flags, elapsedMin, revealedIds);
        const linked = (e: AgentContentEntry) => (file.entries.some(prev =>
            prev.id !== e.id && (prev.sets || []).some(f => (e.requires || []).includes(f) && have.has(f))
        ));
        const nexts = (live?.entries || []).filter(e => {
            const req = e.requires || [];
            if (!req.length || revealedIds.includes(e.id)) return false;
            return linked(e);
        });
        if (nexts.length === 1) return nexts[0];
        // Several chains may be open; only auto-pick when a single sibling shares its predecessor's check.
        if (nexts.length > 1) {
            const sameCheck = nexts.filter(e => file.entries.some(prev =>
                prev.id !== e.id
                && this.normalise(prev.check) === this.normalise(e.check)
                && (prev.sets || []).some(f => (e.requires || []).includes(f) && have.has(f))
            ));
            return sameCheck.length === 1 ? sameCheck[0] : undefined;
        }
        return undefined;
    }

    /** The most recently revealed step of a chain (hidden by `unless`), for an explicit repeat. */
    static lastInChain(file: AgentContentFile | null, flags: string[], revealedIds: string[] = []): AgentContentEntry | undefined {
        if (!file) return undefined;
        const have = new Set(flags);
        const done = file.entries.filter(e => {
            const unless = e.unless || [];
            if (!unless.length) return false;
            if (revealedIds.includes(e.id)) return true;
            return unless.some(f => have.has(f)) && (e.sets || []).every(f => have.has(f));
        });
        const last = done.filter(e => !done.some(later => (later.requires || []).some(f => (e.sets || []).includes(f))));
        return last.length === 1 ? last[0] : undefined;
    }

    static candidates(file: AgentContentFile | null, flags: string[], elapsedMin: number = Infinity, revealedIds: string[] = []): AgentContentFile | null {
        if (!file) return file;
        const have = new Set(flags);
        return {
            ...file,
            entries: file.entries.filter(e => {
                if ((e.unless || []).some(f => have.has(f))) return false;
                // A one-shot chain step already given this chat stays out of the candidate pool,
                // even if its unless-flag has not yet shown up in session flags.
                if ((e.unless || []).length && revealedIds.includes(e.id)) return false;
                const open = (Number(e.unlock_after_minutes) > 0 ? elapsedMin >= Number(e.unlock_after_minutes) : true)
                    && (e.requires || []).every(f => have.has(f));
                return open || !!String(e.locked_text ?? '').trim();
            }),
        };
    }

    /** Pure gating step (deterministic, unit-tested). */
    static gate(entry: AgentContentEntry | undefined, flags: string[], missText: string, elapsedMin: number = Infinity): Omit<LookupResult, 'method'> {
        if (!entry) return { hit: false, locked: false, text: missText, setFlags: [] };
        const have = new Set(flags);
        if ((entry.unless || []).some(f => have.has(f))) return { hit: false, locked: false, text: missText, entry: entry.id, setFlags: [] };
        // Time lock (optional) combines with the flag requirements: both must hold.
        const timeOk = !(Number(entry.unlock_after_minutes) > 0) || elapsedMin >= Number(entry.unlock_after_minutes);
        if (timeOk && (entry.requires || []).every(f => have.has(f))) {
            // An empty response is treated as a miss (lets authors stub entries).
            if (!String(entry.text ?? '').trim()) return { hit: false, locked: false, text: missText, entry: entry.id, setFlags: [] };
            return { hit: true, locked: false, text: entry.text, entry: entry.id, setFlags: entry.sets || [] };
        }
        if (String(entry.locked_text ?? '').trim()) return { hit: false, locked: true, text: entry.locked_text!, entry: entry.id, setFlags: [] };
        return { hit: false, locked: false, text: missText, entry: entry.id, setFlags: [] };
    }

    static async lookup(
        file: AgentContentFile | null,
        action: string,
        flags: string[],
        missText: string,
        logCtx: { trailRef: string; agentId: string; kind: ContentKind },
        ctx: ClassifyContext = {},
        elapsedMin: number = Infinity,
        revealedIds: string[] = []
    ): Promise<LookupResult> {
        if (this.isVagueSearch(action) || this.isVagueSearch(ctx.player || '')) {
            const res: LookupResult = { hit: false, locked: false, vague: true, text: VAGUE_SEARCH_TEXT, setFlags: [], method: 'vague' };
            this.log({ ...logCtx, action, method: 'vague', matched_id: null, outcome: 'vague', player: ctx.player || undefined });
            return res;
        }
        const live = this.candidates(file, flags, elapsedMin, revealedIds);
        const player = ctx.player || '';

        if (this.isChainRepeat(action) || this.isChainRepeat(player)) {
            const last = this.lastInChain(file, flags, revealedIds);
            if (last && String(last.text ?? '').trim()) {
                const res: LookupResult = { hit: true, locked: false, text: last.text, entry: last.id, setFlags: [], method: 'repeat' };
                this.log({ ...logCtx, action, method: 'repeat', matched_id: last.id, outcome: 'hit', player: player || undefined });
                return res;
            }
        }

        if (this.isChainAdvance(action) || this.isChainAdvance(player)) {
            const next = this.nextInChain(file, flags, elapsedMin, revealedIds);
            if (next) {
                const res = { ...this.gate(next, flags, missText, elapsedMin), method: 'advance' as const };
                this.log({ ...logCtx, action, method: 'advance', matched_id: next.id, outcome: res.hit ? 'hit' : res.locked ? 'locked' : 'miss', player: player || undefined });
                return res;
            }
        }

        let entry = this.exactMatch(live, action) || (player ? this.exactMatch(live, player) : undefined);
        let method: LookupResult['method'] = entry ? 'exact' : 'none';
        let classifier_ms: number | undefined;
        if (!entry && live?.entries.length && this.normalise(action)) {
            const c = await this.classify(action, live.entries, ctx);
            classifier_ms = c.ms;
            if (c.id) {
                entry = live.entries.find(e => e.id === c.id);
                method = 'classifier';
            } else {
                method = 'none';
            }
        }
        // Never re-serve a one-shot chain step already given; advance instead if we can.
        if (entry && (entry.unless || []).length && revealedIds.includes(entry.id) && !this.isChainRepeat(action) && !this.isChainRepeat(player)) {
            const next = this.nextInChain(file, flags, elapsedMin, revealedIds);
            entry = next;
            method = next ? 'advance' : 'none';
        }
        const res = { ...this.gate(entry, flags, missText, elapsedMin), method, classifier_ms };
        this.log({ ...logCtx, action, method, matched_id: entry?.id ?? null, outcome: res.hit ? 'hit' : res.locked ? 'locked' : 'miss', classifier_ms });
        return res;
    }

    static log(row: Record<string, any>): void {
        const line = { at: new Date().toISOString(), ...row };
        console.log(`[AgentMatch] ${row.kind} "${row.action}" -> ${row.matched_id ?? 'none'} (${row.method}${row.classifier_ms ? `, ${row.classifier_ms}ms` : ''}) ${row.outcome}`);
        try {
            fs.mkdirSync(path.dirname(MATCH_LOG), { recursive: true });
            fs.appendFileSync(MATCH_LOG, JSON.stringify(line) + '\n');
        } catch { /* read-only FS (Vercel): console log only */ }
    }
}
