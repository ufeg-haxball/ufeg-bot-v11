-- Football game documents. Included in the complete standalone.sql setup.
-- Existing installations must not rerun bootstrap SQL.
-- Run once in the Supabase SQL Editor. Only the room server's secret/service-role
-- key may call these functions; no player or browser can read stored passwords.
create table if not exists public.room_documents (
  path text primary key,
  value jsonb not null
);
alter table public.room_documents disable row level security;
revoke all on public.room_documents from public, anon, authenticated;
grant all on public.room_documents to service_role;

create or replace function public.room_document_bucket(p_path text)
returns text language sql immutable set search_path = '' as $$
  select case when split_part(p_path, '/', 1) = 'playerIdentities'
    then concat_ws('/', nullif(split_part(p_path, '/', 1), ''), nullif(split_part(p_path, '/', 2), ''), nullif(split_part(p_path, '/', 3), ''))
    else concat_ws('/', nullif(split_part(p_path, '/', 1), ''), nullif(split_part(p_path, '/', 2), '')) end;
$$;

create or replace function public.room_jsonb_set_deep(p_document jsonb, p_keys text[], p_value jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare v_result jsonb := coalesce(p_document, '{}'::jsonb); v_index integer;
begin
  for v_index in 1..coalesce(array_length(p_keys, 1), 0) - 1 loop
    if v_result #> p_keys[1:v_index] is null then
      v_result := jsonb_set(v_result, p_keys[1:v_index], '{}'::jsonb, true);
    end if;
  end loop;
  return jsonb_set(v_result, p_keys, p_value, true);
end;
$$;

create or replace function public.room_document_get(p_path text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_bucket text; v_value jsonb; v_row record; v_result jsonb := '{}'::jsonb;
begin
  v_bucket := public.room_document_bucket(p_path);
  if p_path <> '' and v_bucket <> p_path and left(p_path, length(v_bucket) + 1) = v_bucket || '/' then
    select value into v_value from public.room_documents where path = v_bucket;
    return v_value #> string_to_array(substr(p_path, length(v_bucket) + 2), '/');
  end if;
  select value into v_value from public.room_documents where path = p_path;
  if found then return v_value; end if;
  for v_row in select path, value from public.room_documents
      where p_path = '' or left(path, length(p_path) + 1) = p_path || '/' loop
    v_result := public.room_jsonb_set_deep(v_result,
      string_to_array(substr(v_row.path, case when p_path = '' then 1 else length(p_path) + 2 end), '/'),
      v_row.value);
  end loop;
  if v_result = '{}'::jsonb then return null; end if;
  return v_result;
end;
$$;

create or replace function public.room_document_write(p_path text, p_value jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_bucket text; v_value jsonb; v_tail text[];
begin
  if p_path = '' then raise exception 'empty document path'; end if;
  v_bucket := public.room_document_bucket(p_path);
  perform pg_advisory_xact_lock(hashtextextended(v_bucket, 0));
  if p_path = v_bucket then
    if p_value is null or p_value = 'null'::jsonb then
      delete from public.room_documents where path = v_bucket;
    else
      insert into public.room_documents(path, value) values(v_bucket, p_value)
        on conflict(path) do update set value = excluded.value;
    end if;
    return;
  end if;
  select value into v_value from public.room_documents where path = v_bucket for update;
  v_value := coalesce(v_value, '{}'::jsonb);
  v_tail := string_to_array(substr(p_path, length(v_bucket) + 2), '/');
  if p_value is null or p_value = 'null'::jsonb then
    v_value := v_value #- v_tail;
  else
    v_value := public.room_jsonb_set_deep(v_value, v_tail, p_value);
  end if;
  insert into public.room_documents(path, value) values(v_bucket, v_value)
    on conflict(path) do update set value = excluded.value;
end;
$$;

create or replace function public.room_document_apply(p_changes jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_row record;
begin
  for v_row in select key, value from jsonb_each(p_changes) order by key loop
    perform public.room_document_write(v_row.key, v_row.value);
  end loop;
end;
$$;

create or replace function public.room_document_cas(p_path text, p_expected jsonb, p_value jsonb)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_bucket text;
begin
  v_bucket := public.room_document_bucket(p_path);
  perform pg_advisory_xact_lock(hashtextextended(v_bucket, 0));
  if public.room_document_get(p_path) is distinct from p_expected then return false; end if;
  perform public.room_document_write(p_path, p_value);
  return true;
end;
$$;

revoke all on function public.room_document_bucket(text) from public, anon, authenticated;
revoke all on function public.room_jsonb_set_deep(jsonb, text[], jsonb) from public, anon, authenticated;
revoke all on function public.room_document_get(text) from public, anon, authenticated;
revoke all on function public.room_document_write(text, jsonb) from public, anon, authenticated;
revoke all on function public.room_document_apply(jsonb) from public, anon, authenticated;
revoke all on function public.room_document_cas(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.room_document_bucket(text) to service_role;
grant execute on function public.room_jsonb_set_deep(jsonb, text[], jsonb) to service_role;
grant execute on function public.room_document_get(text) to service_role;
grant execute on function public.room_document_write(text, jsonb) to service_role;
grant execute on function public.room_document_apply(jsonb) to service_role;
grant execute on function public.room_document_cas(text, jsonb, jsonb) to service_role;


-- Run in the Supabase SQL Editor before starting the updated room.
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

notify pgrst, 'reload schema';
