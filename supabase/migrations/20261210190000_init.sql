-- Roast Me Back: every duel between a human pitch and the AI roaster.
create table if not exists public.fights (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text not null default 'live' check (source in ('live', 'seed')),
  project_name text,
  project_url text,
  pitch text not null,
  roast text not null,
  comeback text,
  verdict text check (verdict in ('survived', 'destroyed')),
  verdict_reason text,
  fire integer not null default 0,
  tomato integer not null default 0
);

create index if not exists fights_created_at_idx on public.fights (created_at desc);
create index if not exists fights_fire_idx on public.fights (fire desc);

alter table public.fights enable row level security;

-- Anyone can read the Pit. Writes only go through the edge function
-- (service role) and the react() function below.
drop policy if exists "pit is public" on public.fights;
create policy "pit is public" on public.fights for select using (true);

-- Throw a fire (the AI won) or a tomato (the human won) at a fight.
create or replace function public.react(fight_id uuid, kind text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if kind = 'fire' then
    update public.fights set fire = fire + 1 where id = fight_id;
  elsif kind = 'tomato' then
    update public.fights set tomato = tomato + 1 where id = fight_id;
  else
    raise exception 'unknown reaction';
  end if;
end;
$$;

grant execute on function public.react(uuid, text) to anon, authenticated;

alter publication supabase_realtime add table public.fights;
