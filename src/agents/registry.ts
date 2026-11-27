import { AgentDefinition } from './types';
import { Rory } from './rory';

const AGENTS: Record<string, AgentDefinition> = {
    [Rory.id]: Rory,
};

export function getAgent(id: string | undefined): AgentDefinition | undefined {
    if (!id) return undefined;
    return AGENTS[id.toLowerCase()];
}
