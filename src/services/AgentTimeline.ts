// Man in a Box: timed content. Pure helpers (no I/O) so they can be unit tested.
//
// Clock: minutes since chat.startedAt, i.e. when the player reached the agent step
// (editor: when the chat was last reset), NOT the first player message. The editor can
// skip forward for testing by adding to chat.clockOffsetMs; players never have an offset.
//
// A "timeline" content file has the same shape as story/backstory, but its entries are
// things Rory brings up himself: { id, after_minutes, text, requires?, sets?, verbatim? }.
// Each fires once, when it is due and its `requires` flags are set; the fired ids are
// kept on the chat (firedTimeline), so they survive save/load and never repeat.
import type { AgentContentEntry, AgentContentFile } from '../agents/types';

export const elapsedMinutes = (chat: { startedAt: number; clockOffsetMs?: number }, now: number = Date.now()): number =>
    Math.max(0, (now + (chat.clockOffsetMs || 0) - chat.startedAt) / 60000);

/** Timeline entries that are due now, not yet fired and whose flags are set, earliest first. */
export function dueTimeline(file: AgentContentFile | null | undefined, fired: string[] | undefined, flags: string[], elapsedMin: number): AgentContentEntry[] {
    if (!file?.entries?.length) return [];
    const done = new Set(fired || []);
    const have = new Set(flags);
    return file.entries
        .map((e, i) => ({ e, i }))
        .filter(({ e }) => {
            const after = Number(e.after_minutes);
            return Number.isFinite(after) && after >= 0
                && elapsedMin >= after
                && !done.has(e.id)
                && String(e.text ?? '').trim() !== ''
                && (e.requires || []).every(f => have.has(f));
        })
        .sort((a, b) => Number(a.e.after_minutes) - Number(b.e.after_minutes) || a.i - b.i)
        .map(x => x.e);
}
