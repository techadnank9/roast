-- Builder Day vote count for seeded projects, so the Pit can rank by most voted.
alter table public.fights add column if not exists votes integer not null default 0;
create index if not exists fights_votes_idx on public.fights (votes desc);
