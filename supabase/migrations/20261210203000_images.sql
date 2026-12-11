-- Screenshot and icon of each seeded Builder Day project, for the cards.
alter table public.fights add column if not exists image_url text;
alter table public.fights add column if not exists icon_url text;
