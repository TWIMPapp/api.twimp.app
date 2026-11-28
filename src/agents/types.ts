// Man in a Box: shared types for AI "agent" steps.
// A trail step only ever says { "type": "agent", "agent": "<id>" }. Everything
// secret (story, backstory, persona) lives server-side and is resolved by
// trail ref + agent id.

export interface AgentContentEntry {
    /** Stable id, e.g. "phone_wifi". The classifier returns one of these. */
    id: string;
    /** Precise action-and-object check in plain English, e.g. "check the Wi-Fi settings on my phone". */
    check: string;
    /** Optional example phrasings of the same intent (also used for the exact-match fast path). */
    examples?: string[];
    /** Returned to the player VERBATIM. */
    text: string;
    /** All of these flags must be set on the session for the entry to resolve. */
    requires?: string[];
    /** Flags added to the session when the entry resolves. */
    sets?: string[];
    /** Optional text when the check matches but `requires` isn't met. Sent verbatim as Rory's only reply. Without it a locked entry reads as a miss. */
    locked_text?: string;
}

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
