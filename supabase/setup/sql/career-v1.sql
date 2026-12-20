-- Additive UFEG V11 career migration. No accounts, SP, XP or history are reset.
-- Run with the installation owner (not anon/authenticated) before enabling career queries.
BEGIN;
alter table public.room_documents enable row level security;
revoke all on public.room_documents from public, anon, authenticated;
grant all on public.room_documents to service_role;

-- The permanent receipt key is SHA256(uid:matchId); this extra constraint also
-- prevents a second physical receipt for the same logical player/match pair.
create unique index if not exists room_career_uid_match_unique
  on public.room_documents ((value->>'uid'), (value->>'matchId'))
  where path like 'careerResults/%';
create index if not exists room_career_uid_time_idx
  on public.room_documents ((value->>'uid'), ((value->'performance'->>'playedAt')::numeric))
  where path like 'careerResults/%' and value->'performance' <> 'null'::jsonb;
create index if not exists room_career_time_idx
  on public.room_documents (((value->'performance'->>'playedAt')::numeric))
  where path like 'careerResults/%' and value->'performance' <> 'null'::jsonb;
create index if not exists room_market_value_idx
  on public.room_documents (((value->'career'->>'marketValue')::numeric) desc)
  where path like 'accountIndex/%';
-- No public write policy: only the trusted room server uses service_role or
-- the installation's SECURITY DEFINER CAS functions. No browser credentials.
COMMIT;
