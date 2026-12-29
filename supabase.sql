-- Einmalig im SQL Editor eines eigenen Supabase-Projekts ausführen.
-- Dieser Code enthält KEINEN privaten Einladungscode.
begin;

create schema if not exists meal_private;
revoke all on schema meal_private from public, anon, authenticated;

create table if not exists meal_private.settings (
  singleton boolean primary key default true check (singleton),
  access_hash bytea,
  intro text not null,
  notes text not null default ''
);

create table if not exists meal_private.wishes (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 150),
  detail text not null check (char_length(btrim(detail)) between 1 and 1000),
  sort_order integer not null default 0
);

create table if not exists meal_private.contributions (
  id uuid primary key default gen_random_uuid(),
  given_name text not null check (char_length(btrim(given_name)) between 1 and 60),
  dish text not null check (char_length(btrim(dish)) between 1 and 150),
  meal_date date,
  portions integer check (portions between 1 and 30),
  message text check (char_length(message) <= 400),
  created_at timestamptz not null default now()
);

alter table meal_private.settings enable row level security;
alter table meal_private.wishes enable row level security;
alter table meal_private.contributions enable row level security;
revoke all on all tables in schema meal_private from public, anon, authenticated;

insert into meal_private.settings(singleton, intro, notes)
values (
  true,
  'Wir freuen uns sehr über eure Unterstützung in der ersten Zeit. Danke fürs Mitkochen!',
  ''
)
on conflict (singleton) do nothing;

-- Absichtlich nur kontrollierte RPC-Funktionen öffentlich erreichbar.
-- Ohne richtigen Einladungscode gibt es keine Einträge und keine persönlichen Daten.
create or replace function meal_private.check_code(p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_code is null or char_length(p_code) not between 16 and 200 or
    not exists (
      select 1 from meal_private.settings as s
      where s.singleton
        and s.access_hash is not null
        and s.access_hash = pg_catalog.sha256(pg_catalog.convert_to(p_code, 'UTF8'))
    )
  then
    raise exception 'Invalid invitation code' using errcode = '28000';
  end if;
end;
$$;
revoke all on function meal_private.check_code(text) from public, anon, authenticated;

create or replace function public.meal_get(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform meal_private.check_code(p_code);
  select pg_catalog.jsonb_build_object(
    'intro', s.intro,
    'notes', s.notes,
    'wishes', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object('title', w.title, 'detail', w.detail)
          order by w.sort_order, w.title, w.id
        ) from meal_private.wishes w
      ), '[]'::jsonb
    ),
    'contributions', coalesce(
      (
        select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'given_name', c.given_name, 'dish', c.dish,
            'meal_date', c.meal_date, 'portions', c.portions,
            'message', c.message, 'created_at', c.created_at
          ) order by c.meal_date nulls last, c.created_at
        )
        from (
          select given_name, dish, meal_date, portions, message, created_at
          from meal_private.contributions
          order by meal_date nulls last, created_at
          limit 500
        ) as c
      ), '[]'::jsonb
    )
  )
  into result
  from meal_private.settings s where s.singleton;
  return result;
end;
$$;

create or replace function public.meal_add(
  p_code text, p_given_name text, p_dish text,
  p_meal_date date, p_portions integer, p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform meal_private.check_code(p_code);
  if p_given_name is null or char_length(btrim(p_given_name)) not between 1 and 60
     or p_dish is null or char_length(btrim(p_dish)) not between 1 and 150
     or (p_portions is not null and p_portions not between 1 and 30)
     or (p_message is not null and char_length(p_message) > 400)
  then
    raise exception 'Invalid contribution' using errcode = '22023';
  end if;

  -- Kleine private Gruppe: eine feste Kapazitätsgrenze verhindert unbeschränktes Wachstum.
  lock table meal_private.contributions in share row exclusive mode;
  if (select count(*) from meal_private.contributions) >= 500 then
    raise exception 'Contribution limit reached' using errcode = '22023';
  end if;

  insert into meal_private.contributions(given_name, dish, meal_date, portions, message)
  values (btrim(p_given_name), btrim(p_dish), p_meal_date, p_portions, nullif(btrim(p_message), ''));
  return public.meal_get(p_code);
end;
$$;

revoke all on function public.meal_get(text) from public, anon, authenticated;
revoke all on function public.meal_add(text,text,text,date,integer,text) from public, anon, authenticated;
grant execute on function public.meal_get(text) to anon, authenticated;
grant execute on function public.meal_add(text,text,text,date,integer,text) to anon, authenticated;

commit;
