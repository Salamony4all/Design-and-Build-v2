-- Design & Build: AI keys saved to the signed-in account.
-- Apply once to the Supabase project shared with BOQ Flow (BOQV2), e.g. from
-- the SQL editor or as a migration in BOQ Flow's supabase/migrations. Until it
-- is applied, sign-in works and keys stay in the browser (AI Studio says so).
--
-- AI providers (and their API keys) saved to a signed-in user's account.
--
-- Design & Build signs in with the same accounts as BOQ Flow. A signed-in user's
-- provider settings, keys included, are kept in Supabase Vault (encrypted at
-- rest); this table only maps a user and an app to their Vault secret. Nobody
-- reads the table or Vault directly: the three functions below act on the
-- caller's own row only (auth.uid()), and only signed-in users may call them.

create table if not exists public.user_ai_providers (
  user_id uuid not null references auth.users (id) on delete cascade deferrable initially immediate,
  app text not null check (app in ('design-build', 'boq-flow')),
  secret_id uuid not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, app)
);

comment on table public.user_ai_providers is
  'Which Vault secret holds a signed-in user''s AI provider settings, per app. Read and written only through save_ai_providers / load_ai_providers / delete_ai_providers.';

alter table public.user_ai_providers enable row level security;
revoke all on table public.user_ai_providers from anon, authenticated;

-- Save (create or replace) the caller's provider settings for one app.
create or replace function public.save_ai_providers(p_app text, p_registry jsonb)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_secret uuid;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'Sign in to save your AI providers.' using errcode = '42501';
  end if;
  if p_app is null or p_app not in ('design-build', 'boq-flow') then
    raise exception 'Unknown app.' using errcode = '22023';
  end if;
  if p_registry is null or jsonb_typeof(p_registry) <> 'object' then
    raise exception 'The provider settings are not valid.' using errcode = '22023';
  end if;
  if octet_length(p_registry::text) > 65536 then
    raise exception 'The provider settings are too large.' using errcode = '22023';
  end if;

  select secret_id into v_secret
    from public.user_ai_providers
   where user_id = v_uid and app = p_app
   for update;

  if v_secret is null then
    v_secret := vault.create_secret(p_registry::text, null, 'AI provider settings saved by a signed-in user');
    begin
      insert into public.user_ai_providers (user_id, app, secret_id, updated_at)
      values (v_uid, p_app, v_secret, v_now);
    exception when unique_violation then
      -- Saved at the same moment from another tab: keep that row, update its secret.
      delete from vault.secrets where id = v_secret;
      select secret_id into v_secret
        from public.user_ai_providers
       where user_id = v_uid and app = p_app
       for update;
      perform vault.update_secret(v_secret, p_registry::text);
      update public.user_ai_providers set updated_at = v_now
       where user_id = v_uid and app = p_app;
    end;
  else
    perform vault.update_secret(v_secret, p_registry::text);
    update public.user_ai_providers set updated_at = v_now
     where user_id = v_uid and app = p_app;
  end if;
  return v_now;
end;
$$;

-- The caller's saved provider settings for one app: { registry, updatedAt }, or null.
create or replace function public.load_ai_providers(p_app text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_text text;
  v_at timestamptz;
begin
  if v_uid is null then
    raise exception 'Sign in to load your AI providers.' using errcode = '42501';
  end if;
  select s.decrypted_secret, p.updated_at into v_text, v_at
    from public.user_ai_providers p
    join vault.decrypted_secrets s on s.id = p.secret_id
   where p.user_id = v_uid and p.app = p_app;
  if v_text is null then
    return null;
  end if;
  return jsonb_build_object('registry', v_text::jsonb, 'updatedAt', v_at);
end;
$$;

-- Forget the caller's saved provider settings for one app.
create or replace function public.delete_ai_providers(p_app text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  delete from public.user_ai_providers where user_id = v_uid and app = p_app;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- A removed row (or a removed user, through the cascade) takes its Vault secret with it.
create or replace function public.user_ai_providers_drop_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets where id = old.secret_id;
  return old;
end;
$$;

drop trigger if exists user_ai_providers_drop_secret on public.user_ai_providers;
create trigger user_ai_providers_drop_secret
  after delete on public.user_ai_providers
  for each row execute function public.user_ai_providers_drop_secret();

revoke all on function public.save_ai_providers(text, jsonb) from public, anon;
revoke all on function public.load_ai_providers(text) from public, anon;
revoke all on function public.delete_ai_providers(text) from public, anon;
revoke all on function public.user_ai_providers_drop_secret() from public, anon, authenticated;
grant execute on function public.save_ai_providers(text, jsonb) to authenticated;
grant execute on function public.load_ai_providers(text) to authenticated;
grant execute on function public.delete_ai_providers(text) to authenticated;
