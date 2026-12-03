// Generic message-split delimiter (story-agnostic, no I/O).
/** Generic message-split delimiter: `|` in any entry text means "send each segment as its own chat message". */
export const SEGMENT_DELIMITER = '|';
export function splitSegments(text: string): string[] {
    const parts = String(text ?? '').split(SEGMENT_DELIMITER).map(s => s.trim()).filter(Boolean);
    return parts.length ? parts : [String(text ?? '').trim()];
}

/** Typing time for one message from the character's config (data). */
export function typingDelayMs(text: string, t: { base_ms: number; per_char_ms: number; max_ms: number }): number {
    const n = String(text ?? '').length;
    return Math.round(Math.min(Number(t.max_ms) || 0, (Number(t.base_ms) || 0) + (Number(t.per_char_ms) || 0) * n));
}
