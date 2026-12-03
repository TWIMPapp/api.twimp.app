// Rory: one generic, reusable "man in a box". His persona text lives in an
// editable server-side file (src/data/agent-personas/rory.json) so it can be
// tuned in the local editor without code changes. Per-trail facts come ONLY
// from examine/remember (story + backstory files resolved by trail ref).
export const RORY_ID = 'rory';
export const RORY_DEFAULTS = {
    // Prototype per-step cap. The real limiter will be the battery/air endings.
    maxPlayerTurns: Number(process.env.AGENT_MAX_TURNS) || 25,
    typing: { base_ms: 600, per_char_ms: 30, max_ms: 4000 },
    endMessage: 'The line goes quiet. The phone shows: CALL ENDED.',
    model: process.env.AGENT_MODEL || 'claude-haiku-5-5',
};
