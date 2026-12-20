-- HISTORICAL: independent Proje 2 identity migration; NOT for hb_identity.
-- Do not run this file on the shared three-project installation.
-- Additive migration: existing Auth UIDs, passwords, stats and XP are preserved.
create or replace function public.room_document_compare_apply(p_expected jsonb, p_changes jsonb)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_path text; v_row record;
begin
  if jsonb_typeof(p_expected) <> 'object' or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'expected objects';
  end if;
  -- Lock every affected bucket in the same order across all room processes.
  for v_path in
    select distinct public.room_document_bucket(key) from (
      select jsonb_object_keys(p_expected) as key union select jsonb_object_keys(p_changes) as key
    ) paths order by 1
  loop
    if v_path = '' then raise exception 'empty document path'; end if;
    perform pg_advisory_xact_lock(hashtextextended(v_path, 0));
  end loop;
  for v_row in select key, value from jsonb_each(p_expected) loop
    if coalesce(public.room_document_get(v_row.key), 'null'::jsonb) is distinct from v_row.value then
      return false;
    end if;
  end loop;
  perform public.room_document_apply(p_changes);
  return true;
end;
$$;
revoke all on function public.room_document_compare_apply(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.room_document_compare_apply(jsonb, jsonb) to service_role;

-- Legacy auths may own more than one nick. Bind the most recently used profile;
-- the others remain accessible with their original nickname and password.
insert into public.room_documents(path, value)
select 'authIndex/' || auth_hash, jsonb_build_object('uid', uid)
from (
  select distinct on (auth_hash) auth_hash, uid from (
    select encode(sha256(convert_to(value #>> '{profile,auth}', 'UTF8')), 'hex') as auth_hash,
      split_part(path, '/', 2) as uid,
      coalesce((value #>> '{profile,lastLoginAt}')::numeric, 0) as last_login
    from public.room_documents
    where path like 'users/%' and split_part(path, '/', 3) = ''
      and coalesce(value #>> '{profile,auth}', '') <> ''
  ) profiles order by auth_hash, last_login desc, uid
) bindings on conflict(path) do nothing;

insert into public.room_documents(path, value)
select 'accountIndex/' || uid, value from (
  select distinct on (value->>'uid') value->>'uid' as uid, value
  from public.room_documents where path like 'nicknameIndex/%' and coalesce(value->>'uid', '') <> ''
  order by value->>'uid', coalesce((value->>'statsRevision')::numeric, 0) desc, path
) accounts on conflict(path) do nothing;

notify pgrst, 'reload schema';
