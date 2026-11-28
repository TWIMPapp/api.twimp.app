-- Man in a Box: private server-side store for AI agent steps (Rory).
-- Applied to the Game project on 2026-11-28 as migration "006_agent_store".
-- Additive only. Service-role only: RLS on, NO policies, and table privileges
-- revoked from anon/authenticated, so the public anon key can't read clue answers.
-- The JSON files under src/data/agent-personas / agent-content are seed + fallback only.

-- Persona per agent (system prompt, openings, miss lines). Shape: AgentPersonaFile.
create table if not exists public.agent_personas (
    agent_id   text        primary key,
    persona    jsonb       not null,
    updated_at timestamptz not null default now()
);

-- Per-trail examine (story) and remember (backstory) entries. Shape: AgentContentFile.
create table if not exists public.agent_content (
    trail_ref  text        not null,
    agent_id   text        not null,
    kind       text        not null check (kind in ('story', 'backstory', 'timeline')),
    content    jsonb       not null,
    updated_at timestamptz not null default now(),
    primary key (trail_ref, agent_id, kind)
);

-- Chat history per player per agent step (editor chats use user_id 'editor', position -1).
-- state is the whole AgentChatState (events, raw model messages incl. tool calls, flags, debug).
create table if not exists public.agent_chat_sessions (
    user_id    text        not null,
    trail_ref  text        not null,
    position   integer     not null,
    agent_id   text        not null,
    state      jsonb       not null,
    updated_at timestamptz not null default now(),
    primary key (user_id, trail_ref, position)
);

-- Previous versions of persona/content rows, written by the server before each save
-- (replaces the editor's file backups).
create table if not exists public.agent_store_revisions (
    id         bigint      generated always as identity primary key,
    table_name text        not null,
    row_key    text        not null,
    data       jsonb       not null,
    saved_at   timestamptz not null default now()
);
create index if not exists agent_store_revisions_key_idx on public.agent_store_revisions (table_name, row_key, saved_at desc);

alter table public.agent_personas        enable row level security;
alter table public.agent_content         enable row level security;
alter table public.agent_chat_sessions   enable row level security;
alter table public.agent_store_revisions enable row level security;

revoke all on public.agent_personas, public.agent_content, public.agent_chat_sessions, public.agent_store_revisions from anon, authenticated;
