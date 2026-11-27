// Man in a Box: shared types for AI "agent" steps.
// A trail step only ever says { "type": "agent", "agent": "<id>" }. Everything
// secret (story, backstory, persona) lives server-side and is resolved by
// trail ref + agent id.

export interface AgentContentEntry {
    /** Canonical name, e.g. "lid". Matched after normalisation. */
    name: string;
    /** Extra names that resolve to the same entry. */
    aliases?: string[];
    /** Returned to the player VERBATIM. */
    text: string;
    /** All of these flags must be set on the session for the entry to resolve. */
    requires?: string[];
    /** Flags added to the session when the entry resolves. */
    sets?: string[];
    /**
     * Optional verbatim text when the name matches but `requires` isn't met
     * (e.g. "It won't budge."). Without it a locked entry reads as a miss.
     */
    locked_text?: string;
}

export interface AgentContentFile {
    /** Marks sample/placeholder files so nobody ships them by mistake. */
    placeholder?: boolean;
    note?: string;
    entries: AgentContentEntry[];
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
}

export type EndReason = 'turn_cap' | 'air_timer' | 'battery' | 'gps_arrival' | 'manual';
