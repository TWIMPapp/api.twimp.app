-- Man in a Box (LATER PHASE, NOT APPLIED). Server-side agent chat history and
-- private per-trail agent content. Service-role only: no anon policies.
create table if not exists agent_chat_sessions (
    user_id      text        not null,
    trail_ref    text        not null,
    position     integer     not null,  -- game_sessions.task of the agent step
    agent_id     text        not null,
    events       jsonb       not null default '[]'::jsonb,  -- what the player saw
    model_messages jsonb     not null default '[]'::jsonb,  -- raw model history incl. tool calls
    player_turns integer     not null default 0,
    started_at   bigint      not null,
    ended_at     bigint,
    end_reason   text,
    updated_at   timestamptz not null default now(),
    primary key (user_id, trail_ref, position)
);
alter table agent_chat_sessions enable row level security;

create table if not exists agent_content (
    trail_ref  text  not null,
    agent_id   text  not null,
    kind       text  not null check (kind in ('story', 'backstory')),
    content    jsonb not null,  -- AgentContentFile: { entries: [...] }
    updated_at timestamptz not null default now(),
    primary key (trail_ref, agent_id, kind)
);
alter table agent_content enable row level security;
