-- Man in a Box: a third content kind, 'timeline' (timed entries Rory brings up himself).
-- Applied to the Game project 28 Nov 2026 (relaxes a check on the new agent_content table only).
alter table public.agent_content drop constraint if exists agent_content_kind_check;
alter table public.agent_content add constraint agent_content_kind_check check (kind in ('story', 'backstory', 'timeline'));
