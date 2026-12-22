-- TEST DATABASE ONLY. Never run on production.
-- Creates the Supabase-only pieces our migrations expect, so they run unchanged on plain Postgres.

-- Supabase installs extensions into an `extensions` schema (our migrations say `with schema extensions`).
create schema if not exists extensions;

-- Supabase puts `extensions` on the search path, so names like gin_trgm_ops are found without a prefix.
alter database portfolio_test set search_path = "$user", public, extensions;

-- Supabase's API roles: every migration ends with `revoke all … from anon, authenticated`.
do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$$;

-- Supabase Auth's users table: profiles.id references auth.users (id). Tests only need the id.
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key
);
