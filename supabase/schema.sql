-- Ons Kookboek: database, toegangscode, beveiliging, foto-opslag en Realtime.
-- Plak dit hele script in Supabase → SQL Editor → New query, en klik op Run.
-- Je kunt het veilig nog een keer draaien, ook over een eerdere versie heen.
--
-- Hoe toegang werkt:
--   1. De eigenaar stelt één gezamenlijke code in:  select public.set_access_code('jouw-code');
--   2. Iedereen die de code heeft gekregen, opent de app, vult de code in en kiest zelf een naam.
--   3. De app logt anoniem in (Supabase "anonymous sign-in") en controleert de code.
--      Pas dan bestaat er een profiel, en alleen mensen met een profiel zien de recepten.

-- ============================================================
-- Tabellen
-- ============================================================

-- Weergavenamen (één per persoon, elke naam maar één keer)
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text not null
);
create unique index if not exists profiles_display_name_uniek on public.profiles (lower(display_name));

-- Recepten
create table if not exists public.recipes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text default '',
  meals text[] default '{}',
  tastes text[] default '{}',
  kinds text[] default '{}',       -- soort gerecht: Soep, Taart & cake, …
  mains text[] default '{}',       -- hoofdingrediënt: Vlees, Vis, Vegetarisch, …
  notes text default '',          -- notities: tips, variaties, waar het recept vandaan komt
  minutes int,
  servings int,
  ingredients jsonb default '[]',  -- [{qty, unit, name}]
  steps text[] default '{}',
  photos text[] default '{}',      -- paden in storage-bucket 'recipe-photos'
  created_at timestamptz default now(),
  created_by uuid references auth.users default auth.uid(),
  updated_at timestamptz default now(),
  updated_by uuid references auth.users default auth.uid()
);

-- Toegevoegd na de eerste versie: soort gerecht en hoofdingrediënt (voor bestaande databases).
alter table public.recipes add column if not exists kinds text[] default '{}';
alter table public.recipes add column if not exists mains text[] default '{}';
alter table public.recipes add column if not exists notes text default '';

-- Favorieten per persoon
create table if not exists public.favorites (
  user_id uuid references auth.users on delete cascade default auth.uid(),
  recipe_id uuid references public.recipes on delete cascade,
  primary key (user_id, recipe_id)
);

-- De gezamenlijke toegangscode (precies één rij). Alleen de eigenaar (via de SQL Editor) kan hierbij.
create table if not exists public.access_code (
  id boolean primary key default true check (id),
  code text not null,                 -- opgeslagen in hoofdletters, zonder spaties en streepjes
  updated_at timestamptz default now()
);

-- Mislukte pogingen per apparaat, zodat niemand eindeloos codes kan raden.
create table if not exists public.join_attempts (
  user_id uuid primary key references auth.users on delete cascade,
  failures int not null default 0,
  last_at timestamptz default now()
);

-- Opruimen van de vorige opzet (een losse code per persoon)
drop function if exists public.redeem_invite(text, text);
drop function if exists public.new_invite_code(text);
drop table if exists public.invite_codes;

-- Bij elke wijziging: wie en wanneer automatisch bijwerken
create or replace function public.set_updated()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Tijdens het overzetten van een account naar een nieuw apparaat niets aanpassen.
  if coalesce(current_setting('ons.reassigning', true), '') = 'on' then
    return new;
  end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  new.created_at := old.created_at;  -- aanmaakgegevens blijven altijd gelijk
  new.created_by := old.created_by;
  return new;
end;
$$;

drop trigger if exists recipes_set_updated on public.recipes;
create trigger recipes_set_updated
  before update on public.recipes
  for each row execute function public.set_updated();

-- De naam van wie het recept plaatste (en het laatst wijzigde) staat in het recept zelf.
alter table public.recipes add column if not exists created_by_name text;
alter table public.recipes add column if not exists updated_by_name text;

create or replace function public.set_author_names()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('ons.reassigning', true), '') = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    -- Bij terugzetten uit een back-up kan wie het plaatste hier (nog) geen account hebben: dan blijft de naam uit de back-up staan.
    new.created_by_name := coalesce(
      (select display_name from public.profiles where id = coalesce(new.created_by, auth.uid())), new.created_by_name);
    new.updated_by_name := new.created_by_name;
  else
    new.created_by_name := old.created_by_name;
    new.updated_by_name := (select display_name from public.profiles where id = auth.uid());
  end if;
  return new;
end;
$$;

drop trigger if exists recipes_set_author_names on public.recipes;
create trigger recipes_set_author_names
  before insert or update on public.recipes
  for each row execute function public.set_author_names();

-- Past de eigenaar een naam aan (bijv. een tikfout), dan verandert die ook in de recepten.
create or replace function public.rename_in_recipes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.display_name is distinct from old.display_name then
    perform set_config('ons.reassigning', 'on', true);
    update public.recipes set created_by_name = new.display_name where created_by = new.id;
    update public.recipes set updated_by_name = new.display_name where updated_by = new.id;
    perform set_config('ons.reassigning', 'off', true);
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_rename_in_recipes on public.profiles;
create trigger profiles_rename_in_recipes
  after update of display_name on public.profiles
  for each row execute function public.rename_in_recipes();

-- Bestaande recepten aanvullen met de naam (zonder 'bijgewerkt op' te veranderen)
select set_config('ons.reassigning', 'on', false);
update public.recipes r set created_by_name = p.display_name
  from public.profiles p where p.id = r.created_by and r.created_by_name is distinct from p.display_name;
update public.recipes r set updated_by_name = p.display_name
  from public.profiles p where p.id = r.updated_by and r.updated_by_name is distinct from p.display_name;
select set_config('ons.reassigning', 'off', false);

-- ============================================================
-- Toegang: lid zijn, de code instellen en binnenkomen
-- ============================================================

-- Lid = iemand die de code heeft ingevuld en dus een profiel heeft.
create or replace function public.is_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;

-- Voor de eigenaar: de gezamenlijke code instellen of veranderen.
-- Hoofdletters, spaties en streepjes maken niet uit. Wie al binnen is, blijft binnen.
create or replace function public.set_access_code(p_code text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
begin
  if char_length(clean) < 6 then
    raise exception 'De code moet minstens 6 letters of cijfers hebben.';
  end if;
  insert into public.access_code (id, code) values (true, clean)
  on conflict (id) do update set code = excluded.code, updated_at = now();
  return 'Code ingesteld';
end;
$$;

-- Binnenkomen: code controleren en je voor- en achternaam invullen.
-- Bestaat die naam al (bijvoorbeeld op een nieuw apparaat), dan neem je dat account over,
-- met favorieten en de recepten die op die naam staan.
-- Geeft {ok: true, name} terug, of {ok: false, error}. Na 10 foute codes is dit apparaat geblokkeerd.
create or replace function public.join_cookbook(p_code text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  clean_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  clean_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  existing text;
  old_id uuid;
begin
  if uid is null then
    raise exception 'not_signed_in';
  end if;

  select display_name into existing from public.profiles where id = uid;
  if existing is not null then
    return jsonb_build_object('ok', true, 'name', existing);
  end if;

  if coalesce((select failures from public.join_attempts where user_id = uid), 0) >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;

  if not exists (select 1 from public.access_code where code = clean_code) then
    insert into public.join_attempts (user_id, failures) values (uid, 1)
    on conflict (user_id) do update set failures = public.join_attempts.failures + 1, last_at = now();
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  if char_length(clean_name) < 3 or char_length(clean_name) > 80 then
    return jsonb_build_object('ok', false, 'error', 'invalid_name');
  end if;

  -- Deze naam bestaat al: zet dat account over naar dit apparaat.
  select id into old_id from public.profiles where lower(display_name) = lower(clean_name);
  if old_id is not null then
    perform set_config('ons.reassigning', 'on', true);
    update public.favorites set user_id = uid where user_id = old_id;
    update public.recipes set created_by = uid where created_by = old_id;
    update public.recipes set updated_by = uid where updated_by = old_id;
    update public.profiles set id = uid where id = old_id returning display_name into existing;
    perform set_config('ons.reassigning', 'off', true);
    delete from public.join_attempts where user_id = uid;
    return jsonb_build_object('ok', true, 'name', existing, 'returning', true);
  end if;

  begin
    insert into public.profiles (id, display_name) values (uid, clean_name);
  exception
    -- Twee mensen kozen op hetzelfde moment dezelfde naam.
    when unique_violation then
      return jsonb_build_object('ok', false, 'error', 'name_taken');
  end;
  -- Recepten met deze naam die uit een back-up zijn teruggezet toen dit account er nog niet was, horen weer bij deze persoon.
  perform set_config('ons.reassigning', 'on', true);
  update public.recipes set created_by = uid, updated_by = uid
    where created_by is null and lower(created_by_name) = lower(clean_name);
  perform set_config('ons.reassigning', 'off', true);
  delete from public.join_attempts where user_id = uid;
  return jsonb_build_object('ok', true, 'name', clean_name);
end;
$$;

revoke all on function public.set_access_code(text) from public, anon, authenticated;
revoke all on function public.join_cookbook(text, text) from public, anon;
grant execute on function public.join_cookbook(text, text) to authenticated;
grant execute on function public.is_member() to authenticated;

-- ============================================================
-- Scannen: daglimiet van 100 scans per persoon (de scanfunctie in Vercel roept dit aan)
-- ============================================================

create table if not exists public.scan_usage (
  user_id uuid not null references auth.users on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);
-- Geen regels: alleen de functies hieronder komen erbij.
alter table public.scan_usage enable row level security;

-- Telt één scan voor vandaag. Geeft true als het mag (lid en onder de 100 vandaag), anders false.
create or replace function public.use_scan()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_today date := (now() at time zone 'Europe/Amsterdam')::date;
  used int;
begin
  if uid is null or not exists (select 1 from public.profiles where id = uid) then
    return false;
  end if;
  delete from public.scan_usage where day < v_today - 7;
  insert into public.scan_usage (user_id, day, count) values (uid, v_today, 1)
  on conflict (user_id, day) do update set count = public.scan_usage.count + 1
  returning count into used;
  if used > 100 then
    update public.scan_usage set count = 100 where user_id = uid and day = v_today;
    return false;
  end if;
  return true;
end;
$$;

-- Een scan die mislukte, telt niet mee.
create or replace function public.refund_scan()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.scan_usage set count = greatest(count - 1, 0)
  where user_id = auth.uid() and day = (now() at time zone 'Europe/Amsterdam')::date;
$$;

revoke all on function public.use_scan() from public, anon;
revoke all on function public.refund_scan() from public, anon;
grant execute on function public.use_scan() to authenticated;
grant execute on function public.refund_scan() to authenticated;

-- ============================================================
-- Beveiliging (Row Level Security): alles alleen voor leden
-- ============================================================

alter table public.profiles     enable row level security;
alter table public.recipes      enable row level security;
alter table public.favorites    enable row level security;
alter table public.access_code   enable row level security;  -- geen regels = de app kan er niet bij
alter table public.join_attempts enable row level security;  -- idem

-- recipes: alle leden mogen lezen en toevoegen; alleen wie het recept plaatste, mag het wijzigen of verwijderen
drop policy if exists "recipes lezen"       on public.recipes;
drop policy if exists "recipes toevoegen"   on public.recipes;
drop policy if exists "recipes wijzigen"    on public.recipes;
drop policy if exists "recipes verwijderen" on public.recipes;

create policy "recipes lezen"       on public.recipes for select to authenticated using ((select public.is_member()));
create policy "recipes toevoegen"   on public.recipes for insert to authenticated
  with check ((select public.is_member()) and created_by = (select auth.uid()));
create policy "recipes wijzigen"    on public.recipes for update to authenticated
  using ((select public.is_member()) and created_by = (select auth.uid()))
  with check ((select public.is_member()) and created_by = (select auth.uid()));
create policy "recipes verwijderen" on public.recipes for delete to authenticated
  using ((select public.is_member()) and created_by = (select auth.uid()));

-- favorites: ieder lid alleen zijn eigen rijen
drop policy if exists "favorites eigen lezen"       on public.favorites;
drop policy if exists "favorites eigen toevoegen"   on public.favorites;
drop policy if exists "favorites eigen verwijderen" on public.favorites;

create policy "favorites eigen lezen"       on public.favorites for select to authenticated using (user_id = (select auth.uid()));
create policy "favorites eigen toevoegen"   on public.favorites for insert to authenticated with check (user_id = (select auth.uid()) and (select public.is_member()));
create policy "favorites eigen verwijderen" on public.favorites for delete to authenticated using (user_id = (select auth.uid()));

-- profiles: leden zien elkaars naam, ieder ziet zijn eigen profiel.
-- Aanmaken gaat alleen via join_cookbook; de naam wordt één keer gekozen.
drop policy if exists "profiles lezen"           on public.profiles;
drop policy if exists "profiles eigen toevoegen" on public.profiles;
drop policy if exists "profiles eigen wijzigen"  on public.profiles;

create policy "profiles lezen" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_member()));

-- ============================================================
-- Foto-opslag: bucket 'recipe-photos'
-- Lezen is openbaar (via de exacte link); uploaden en verwijderen alleen voor leden.
-- ============================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recipe-photos', 'recipe-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "foto's lezen ingelogd"       on storage.objects;
drop policy if exists "foto's uploaden ingelogd"    on storage.objects;
drop policy if exists "foto's verwijderen ingelogd" on storage.objects;
drop policy if exists "foto's lezen leden"          on storage.objects;
drop policy if exists "foto's uploaden leden"       on storage.objects;
drop policy if exists "foto's verwijderen leden"    on storage.objects;

-- Lezen is nodig zodat leden foto's ook kunnen verwijderen
create policy "foto's lezen leden"       on storage.objects for select to authenticated using (bucket_id = 'recipe-photos' and (select public.is_member()));
create policy "foto's uploaden leden"    on storage.objects for insert to authenticated with check (bucket_id = 'recipe-photos' and (select public.is_member()));
create policy "foto's verwijderen leden" on storage.objects for delete to authenticated using (bucket_id = 'recipe-photos' and (select public.is_member()));

-- ============================================================
-- Het hele kookboek als PDF: bucket 'kookboek-pdf' (niet openbaar)
-- De wekelijkse functie in Vercel (api/pdf.ts) schrijft het bestand met de geheime sleutel;
-- leden mogen het alleen downloaden.
-- ============================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kookboek-pdf', 'kookboek-pdf', false, 52428800, array['application/pdf'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "kookboek-pdf lezen leden" on storage.objects;
create policy "kookboek-pdf lezen leden" on storage.objects for select to authenticated using (bucket_id = 'kookboek-pdf' and (select public.is_member()));

-- ============================================================
-- Back-up: bucket 'kookboek-backup' (niet openbaar)
-- De wekelijkse functie in Vercel (api/backup.ts) bewaart er met de geheime sleutel alle recepten en foto's in.
-- Leden mogen alleen lezen; niemand kan een back-up vanuit de app wijzigen of weggooien.
-- ============================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kookboek-backup', 'kookboek-backup', false, 52428800, array['application/json', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "kookboek-backup lezen leden" on storage.objects;
create policy "kookboek-backup lezen leden" on storage.objects for select to authenticated using (bucket_id = 'kookboek-backup' and (select public.is_member()));

-- ============================================================
-- Voedingswaarden: NEVO-online (RIVM) en de koppeling per recept
-- De tabel nevo wordt gevuld met scripts/import-nevo.mjs (npm run nevo), ongewijzigd uit NEVO-online.
-- Bron: "Gebaseerd op gegevens van NEVO-online versie 2025/9.0, RIVM, Bilthoven".
-- ============================================================

create extension if not exists pg_trgm with schema extensions;

create table if not exists public.nevo (
  code int primary key,
  naam text not null,
  synoniem text default '',      -- andere namen, bv. "Mariakoekje/kaakje" bij Biscuit
  groep text default '',
  eenheid text default 'g',     -- g of ml: de waarden gelden per 100 g of 100 ml
  kcal numeric,
  eiwit numeric,
  koolh numeric,
  suikers numeric,
  vet numeric,
  verz_vet numeric,
  vezels numeric,
  natrium_mg numeric
);
alter table public.nevo add column if not exists synoniem text default '';
alter table public.nevo enable row level security;
drop policy if exists "nevo lezen leden" on public.nevo;
create policy "nevo lezen leden" on public.nevo for select to authenticated using ((select public.is_member()));

-- Zoekt de NEVO-producten die het best bij een woord passen (voor het koppelen van ingrediënten).
create or replace function public.nevo_zoek(term text, aantal int default 8)
returns setof public.nevo
language sql
stable
set search_path = ''
as $$
  select n.* from public.nevo n
  where (n.naam || ' ' || coalesce(n.synoniem, '')) ilike '%' || term || '%'
     or extensions.word_similarity(term, n.naam || ' ' || coalesce(n.synoniem, '')) > 0.3
  order by (n.naam ilike term || '%') desc,
           extensions.word_similarity(term, n.naam || ' ' || coalesce(n.synoniem, '')) desc,
           length(n.naam)
  limit least(greatest(aantal, 1), 20);
$$;
revoke all on function public.nevo_zoek(text, int) from public, anon;
grant execute on function public.nevo_zoek(text, int) to authenticated;

-- Per recept: welk NEVO-product en hoeveel gram bij elk ingrediënt hoort.
-- Los van het recept zelf, zodat elk lid de koppeling kan aanvullen of verbeteren.
create table if not exists public.recipe_nutrition (
  recipe_id uuid primary key references public.recipes on delete cascade,
  items jsonb not null default '[]',   -- [{qty, unit, name, nevo, g}]
  updated_at timestamptz default now()
);
alter table public.recipe_nutrition enable row level security;
drop policy if exists "voeding lezen leden" on public.recipe_nutrition;
drop policy if exists "voeding toevoegen leden" on public.recipe_nutrition;
drop policy if exists "voeding wijzigen leden" on public.recipe_nutrition;
create policy "voeding lezen leden"     on public.recipe_nutrition for select to authenticated using ((select public.is_member()));
create policy "voeding toevoegen leden" on public.recipe_nutrition for insert to authenticated with check ((select public.is_member()));
create policy "voeding wijzigen leden"  on public.recipe_nutrition for update to authenticated using ((select public.is_member())) with check ((select public.is_member()));

-- ============================================================
-- Fotokeuze na een scan: welke foto's er te zien waren en welke gekozen is.
-- api/scan.ts zet daarmee bij een volgende scan de foto's voorop die bij de smaak van de gebruikers passen.
-- Er staat niet bij wie er koos. Zonder deze tabel werkt het scannen gewoon, alleen zonder dit geheugen.
-- ============================================================

create table if not exists public.photo_choices (
  id bigint generated always as identity primary key,
  dish text not null check (length(dish) between 1 and 100),   -- naam van het gerecht in het Engels, zoals Claude die gaf
  options jsonb not null check (jsonb_typeof(options) = 'array' and length(options::text) < 5000),   -- [{link, shows}], zoals getoond
  chosen int,                                                  -- plek in options (vanaf 0); leeg = "Geen foto"
  created_at timestamptz not null default now()
);
alter table public.photo_choices enable row level security;
drop policy if exists "fotokeuze lezen leden" on public.photo_choices;
drop policy if exists "fotokeuze toevoegen leden" on public.photo_choices;
create policy "fotokeuze lezen leden"     on public.photo_choices for select to authenticated using ((select public.is_member()));
create policy "fotokeuze toevoegen leden" on public.photo_choices for insert to authenticated with check ((select public.is_member()));
grant select, insert on public.photo_choices to authenticated;

-- ============================================================
-- Realtime: wijzigingen in recepten live doorsturen
-- ============================================================

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'recipes'
  ) then
    alter publication supabase_realtime add table public.recipes;
  end if;
end;
$$;
