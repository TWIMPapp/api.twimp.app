// Man in a Box: shared types for AI "agent" steps.
// A trail step only ever says { "type": "agent", "agent": "<id>" }. Everything
// secret (story, backstory, persona) lives server-side and is resolved by
// trail ref + agent id.

export interface AgentContentEntry {
    /** Stable id, e.g. "check_window". The classifier returns one of these. */
    id: string;
    /** Precise action-and-object check in plain English, e.g. "look through the window". */
    check: string;
    /** Optional example phrasings of the same intent (also used for the exact-match fast path). */
    examples?: string[];
    /** Returned to the player VERBATIM. */
    text: string;
    /** All of these flags must be set on the session for the entry to resolve. */
    requires?: string[];
    /** The entry is unavailable (as if absent) once ANY of these flags is set. With `requires`/`sets` this makes a step-by-step chain: step N requires flag N-1, sets flag N, and stops once flag N is set. */
    unless?: string[];
    /** Flags added to the session when the entry resolves. */
    sets?: string[];
    /** Optional text when the check matches but `requires` isn't met. Sent verbatim as Rory's only reply. Without it a locked entry reads as a miss. */
    locked_text?: string;
    /** Examine/remember entries: stays locked until this many minutes have passed since the chat started (combines with `requires`). */
    unlock_after_minutes?: number;
    /** Timeline entries only: fire this many minutes after the chat started. Rory texts it unprompted, once. */
    after_minutes?: number;
    /** Timeline entries only: send `text` word for word (no model call), e.g. a phone warning. */
    verbatim?: boolean;
    /** Optional fixed pause (seconds) before the reply when this entry is hit, on top of the typing delay (e.g. he is checking something). */
    delay_seconds?: number;
}

/** Per-message typing delay: min(max_ms, base_ms + per_char_ms * length). */
export interface TypingConfig { base_ms: number; per_char_ms: number; max_ms: number }

export interface AgentContentFile {
    /** Marks sample/placeholder files so nobody ships them by mistake. */
    placeholder?: boolean;
    note?: string;
    entries: AgentContentEntry[];
}

/** Editable persona file: src/data/agent-personas/<agent>.json */
export interface AgentPersonaFile {
    displayName: string;
    systemPrompt: string;
    opening: string[];
    examineMiss: string;
    rememberMiss: string;
    /** Typing-delay constants for this character. */
    typing?: TypingConfig;
}

export interface AgentDefinition {
    id: string;
    displayName: string;
    systemPrompt: string;
    /** Opening line(s) shown when the chat starts. Shown verbatim, no model call. */
    opening: string[];
    /** What examine/remember return on a miss (verbatim). */
    examineMiss: string;
    rememberMiss: string;
    /** Prototype safety cap: player messages per agent step. */
    maxPlayerTurns: number;
    /** Shown as a system line when the turn cap ends the chat. */
    endMessage: string;
    typing: TypingConfig;
    model: string;
}

/** One line in the chat transcript as the player sees it. */
export interface ChatEvent {
    id: string;
    kind: 'player' | 'agent' | 'narration' | 'system';
    text: string;
    created: number;
    /** For narration lines: which tool produced it. */
    tool?: 'examine' | 'remember';
    tool_input?: string;
    /** Agent messages: how long the UI should show a typing indicator before revealing the text (typing time plus any entry delay). */
    delay_ms?: number;
}

export interface AgentChatState {
    userId: string;
    trailRef: string;
    agentId: string;
    /** session.task position of the agent step this chat belongs to. */
    position: number;
    events: ChatEvent[];
    /** Raw Anthropic-format message history (server-only, includes tool calls). */
    modelMessages: any[];
    playerTurns: number;
    startedAt: number;
    endedAt?: number;
    endReason?: EndReason;
    /** Timeline entry ids that have already fired (never fire twice). */
    firedTimeline?: string[];
    /** Editor sandbox only: minutes skipped forward for testing (ms). Never set for players. */
    clockOffsetMs?: number;
    /** Editor sandbox only: flags kept on the chat instead of a game session. */
    flags?: string[];
    /** Hidden tool calls + matches, for the editor debug strip. Never sent to players. */
    debug?: ToolDebug[];
}

export interface ToolDebug {
    turn: number;
    tool: 'examine' | 'remember';
    action: string;
    method: 'exact' | 'classifier' | 'none';
    matched_id: string | null;
    outcome: 'hit' | 'locked' | 'miss';
    sets: string[];
    flags_after: string[];
    classifier_ms?: number;
    /** What examine/remember returned (editor debug only; remember results are never shown to players). */
    result?: string;
}

export type EndReason = 'turn_cap' | 'air_timer' | 'battery' | 'gps_arrival' | 'manual';
