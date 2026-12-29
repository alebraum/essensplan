-- Migration für die bereits laufende Essensplan-Datenbank.
-- Erst dieses Skript vollständig im Supabase SQL Editor ausführen.
-- Bestehende Wünsche, Beiträge und Einladungscodes bleiben erhalten.
begin;

alter table meal_private.contributions
  add column if not exists reminder_email text,
  add column if not exists reminder_consent boolean not null default false;

alter table meal_private.settings
  add column if not exists agent_access_hash bytea,
  add column if not exists plan_start date,
  add column if not exists plan_end date;

-- E-Mail-Adressen gehören ausschließlich in das private Schema.
-- Bestehende Beiträge ohne Erinnerungsadresse bleiben gültig.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'meal_private.contributions'::regclass
      and conname = 'meal_reminder_contact_valid'
  ) then
    alter table meal_private.contributions
      add constraint meal_reminder_contact_valid check (
        (not reminder_consent and reminder_email is null)
        or (
          reminder_consent and meal_date is not null and reminder_email is not null
          and char_length(reminder_email) between 3 and 254
          and reminder_email ~ '^[^[:space:]@<>(),;:"]+@[^[:space:]@<>(),;:"]+[.][^[:space:]@<>(),;:"]+$'
        )
      );
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'meal_private.settings'::regclass
      and conname = 'meal_plan_dates_valid'
  ) then
    alter table meal_private.settings
      add constraint meal_plan_dates_valid check (
        (plan_start is null and plan_end is null)
        or (plan_start is not null and plan_end is not null and plan_end >= plan_start)
      );
  end if;
end;
$$;

create table if not exists meal_private.notification_log (
  job_key text primary key,
  kind text not null check (kind in ('reminder', 'owner_digest')),
  reference_date date not null,
  sent_at timestamptz not null default now()
);
alter table meal_private.notification_log enable row level security;
revoke all on meal_private.notification_log from public, anon, authenticated;
revoke all on meal_private.contributions from public, anon, authenticated;
revoke all on meal_private.settings from public, anon, authenticated;

-- Neuer Endpunkt für das Formular. Die alte meal_add-Signatur bleibt kompatibel.
-- Die bestehende meal_get-Funktion gibt weiterhin KEINE E-Mail-Adresse zurück.
create or replace function public.meal_add_with_reminder(
  p_code text, p_given_name text, p_dish text,
  p_meal_date date, p_portions integer, p_message text,
  p_reminder_email text, p_reminder_consent boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := nullif(btrim(p_reminder_email), '');
  v_consent boolean := coalesce(p_reminder_consent, false);
begin
  perform meal_private.check_code(p_code);

  if p_given_name is null or char_length(btrim(p_given_name)) not between 1 and 60
     or p_dish is null or char_length(btrim(p_dish)) not between 1 and 150
     or (p_portions is not null and p_portions not between 1 and 30)
     or (p_message is not null and char_length(p_message) > 400)
     or (not v_consent and v_email is not null)
     or (v_consent and (v_email is null or p_meal_date is null
          or char_length(v_email) > 254
          or v_email !~ '^[^[:space:]@<>(),;:"]+@[^[:space:]@<>(),;:"]+[.][^[:space:]@<>(),;:"]+$'))
  then
    raise exception 'Invalid contribution' using errcode = '22023';
  end if;

  lock table meal_private.contributions in share row exclusive mode;
  if (select count(*) from meal_private.contributions) >= 500 then
    raise exception 'Contribution limit reached' using errcode = '22023';
  end if;

  insert into meal_private.contributions(
    given_name, dish, meal_date, portions, message, reminder_email, reminder_consent
  ) values (
    btrim(p_given_name), btrim(p_dish), p_meal_date, p_portions,
    nullif(btrim(p_message), ''), v_email, v_consent
  );

  return public.meal_get(p_code);
end;
$$;

-- Die ursprüngliche Funktion bleibt für ältere Frontend-Versionen verfügbar.
create or replace function public.meal_add(
  p_code text, p_given_name text, p_dish text,
  p_meal_date date, p_portions integer, p_message text
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  return public.meal_add_with_reminder(
    p_code, p_given_name, p_dish, p_meal_date, p_portions, p_message, null, false
  );
end;
$$;

revoke all on function public.meal_add_with_reminder(text,text,text,date,integer,text,text,boolean)
  from public, anon, authenticated;
grant execute on function public.meal_add_with_reminder(text,text,text,date,integer,text,text,boolean)
  to anon, authenticated;
revoke all on function public.meal_add(text,text,text,date,integer,text) from public, anon, authenticated;
grant execute on function public.meal_add(text,text,text,date,integer,text) to anon, authenticated;

-- Ein eigener Agenten-Schlüssel: Der Einladungscode reicht NICHT aus.
-- Der Agent hat über diese RPCs nur eng begrenzten Zugriff.
create or replace function meal_private.check_agent_token(p_token text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_token is null or char_length(p_token) not between 32 and 200
     or not exists (
       select 1 from meal_private.settings s
       where s.singleton and s.agent_access_hash is not null
         and s.agent_access_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token,'UTF8'))
     )
  then
    raise exception 'Invalid automation token' using errcode = '28000';
  end if;
end;
$$;
revoke all on function meal_private.check_agent_token(text) from public, anon, authenticated;

-- Liefert die fälligen Erinnerungen und einen eventuell fälligen Tagesbericht.
-- Ein lokales Datum in Europe/Berlin ist maßgeblich; geschlossene Termine werden nicht erinnert.
create or replace function public.meal_agent_get_jobs(p_token text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_today date := (pg_catalog.now() at time zone 'Europe/Berlin')::date;
  v_since date;
  v_reminders jsonb;
  v_new jsonb;
  v_upcoming jsonb;
  v_gaps jsonb;
  v_undated integer;
  v_owner jsonb := null;
  v_plan_start date;
  v_plan_end date;
begin
  perform meal_private.check_agent_token(p_token);

  select plan_start, plan_end into v_plan_start, v_plan_end
  from meal_private.settings where singleton;

  -- Normalfall: genau zwei Kalendertage vorher.
  -- Wenn ein Termin kurzfristig eingetragen oder ein Lauf verpasst wurde:
  -- Nachholen nur bis einschließlich Liefertag, niemals danach.
  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'job_key', 'reminder:' || c.id::text || ':' || c.meal_date::text,
      'reference_date', c.meal_date, 'given_name', c.given_name,
      'dish', c.dish, 'email', c.reminder_email, 'portions', c.portions
    ) order by c.meal_date, c.created_at
  ), '[]'::jsonb) into v_reminders
  from meal_private.contributions c
  where c.reminder_consent and c.reminder_email is not null
    and c.meal_date between v_today and v_today + 2
    and not exists (
      select 1 from meal_private.notification_log log
      where log.job_key = 'reminder:' || c.id::text || ':' || c.meal_date::text
    );

  -- Ein Tagesbericht pro Datum. Neue Beiträge: die vollständigen lokalen
  -- Kalendertage seit dem letzten bestätigten Bericht bis gestern.
  select coalesce(max(reference_date), v_today - 7) into v_since
  from meal_private.notification_log
  where kind = 'owner_digest';

  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('given_name', c.given_name, 'dish', c.dish,
      'meal_date', c.meal_date, 'portions', c.portions)
    order by c.created_at
  ), '[]'::jsonb) into v_new
  from meal_private.contributions c
  where c.created_at >= (v_since::timestamp at time zone 'Europe/Berlin')
    and c.created_at < (v_today::timestamp at time zone 'Europe/Berlin');

  select coalesce(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('given_name', c.given_name, 'dish', c.dish,
      'meal_date', c.meal_date, 'portions', c.portions)
    order by c.meal_date, c.created_at
  ), '[]'::jsonb) into v_upcoming
  from meal_private.contributions c
  where c.meal_date between v_today and v_today + 6;

  select count(*) into v_undated from meal_private.contributions
  where meal_date is null;

  select coalesce(pg_catalog.jsonb_agg(g.daytime::date order by g.daytime), '[]'::jsonb) into v_gaps
  from pg_catalog.generate_series(v_today::timestamp, (v_today+6)::timestamp, interval '1 day') as g(daytime)
  where v_plan_start is not null and v_plan_end is not null
    and g.daytime::date between v_plan_start and v_plan_end
    and not exists (select 1 from meal_private.contributions c where c.meal_date = g.daytime::date);

  if not exists (
    select 1 from meal_private.notification_log
    where job_key = 'digest:' || v_today::text
  ) and (
    pg_catalog.jsonb_array_length(v_new) > 0
    or pg_catalog.jsonb_array_length(v_upcoming) > 0
    or pg_catalog.jsonb_array_length(v_gaps) > 0
  ) then
    v_owner := pg_catalog.jsonb_build_object(
      'job_key','digest:' || v_today::text, 'reference_date',v_today,
      'new_contributions',v_new,'upcoming',v_upcoming,'open_days',v_gaps,
      'undated_count',v_undated,'planning_window_configured',v_plan_start is not null,
      'since_date',v_since
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'today',v_today, 'reminders',v_reminders, 'owner_digest',v_owner
  );
end;
$$;

-- Nur erfolgreich an den SMTP-Server übergebene Nachrichten quittieren.
-- Der Schlüssel verhindert im Normalbetrieb einen weiteren Versand desselben Auftrags.
create or replace function public.meal_agent_mark_sent(
  p_token text, p_job_key text, p_kind text, p_reference_date date
)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  perform meal_private.check_agent_token(p_token);

  if p_reference_date is null or p_job_key is null
     or p_kind is null or p_kind not in ('reminder', 'owner_digest')
     or (p_kind = 'owner_digest' and p_job_key <> 'digest:' || p_reference_date::text)
     or (p_kind = 'reminder' and not exists (
         select 1 from meal_private.contributions c
         where c.meal_date = p_reference_date
           and p_job_key = 'reminder:' || c.id::text || ':' || c.meal_date::text
     ))
  then
    raise exception 'Invalid notification key' using errcode = '22023';
  end if;

  insert into meal_private.notification_log(job_key,kind,reference_date)
  values (p_job_key,p_kind,p_reference_date)
  on conflict (job_key) do nothing;
  return true;
end;
$$;

revoke all on function public.meal_agent_get_jobs(text) from public, anon, authenticated;
revoke all on function public.meal_agent_mark_sent(text,text,text,date) from public, anon, authenticated;
grant execute on function public.meal_agent_get_jobs(text) to anon, authenticated;
grant execute on function public.meal_agent_mark_sent(text,text,text,date) to anon, authenticated;

commit;
