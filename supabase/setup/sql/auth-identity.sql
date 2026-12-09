-- Auth is the operator/player-facing identity. Supabase UUIDs remain private
-- foreign keys so passwords, career, bans and memberships survive auth rotation.
-- Additive and idempotent: also applied by db:setup to existing installations.
CREATE OR REPLACE FUNCTION hb_identity.require_current_auth(p_auth_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_uid uuid;
BEGIN
  IF p_auth_hash IS NULL OR p_auth_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_auth';
  END IF;
  SELECT uid INTO v_uid FROM hb_identity.auth_links
    WHERE auth_hash=p_auth_hash AND NOT revoked;
  IF v_uid IS NULL THEN RAISE EXCEPTION 'auth_account_not_found'; END IF;
  -- Same lock order as password rebind. Recheck after waiting: a revoked auth
  -- must not grant/revoke membership on its former account.
  PERFORM pg_advisory_xact_lock(hashtextextended('hb-uid:' || v_uid::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('hb-auth:' || p_auth_hash,0));
  IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links
    WHERE auth_hash=p_auth_hash AND uid=v_uid AND NOT revoked) THEN
    RAISE EXCEPTION 'session_binding_changed';
  END IF;
  RETURN v_uid;
END;
$$;
REVOKE ALL ON FUNCTION hb_identity.require_current_auth(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.hb_premium_get_by_auth(p_auth_hashes text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_auth_hashes IS NULL OR cardinality(p_auth_hashes)>100
    OR EXISTS (SELECT 1 FROM unnest(p_auth_hashes) AS h(hash)
      WHERE h.hash IS NULL OR h.hash !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'invalid_auth';
  END IF;
  RETURN coalesce((SELECT jsonb_object_agg(a.auth_hash,
    coalesce(floor(extract(epoch FROM m.expires_at)*1000)::bigint,0))
    FROM hb_identity.auth_links a
    LEFT JOIN hb_identity.premium_memberships m ON m.uid=a.uid
    WHERE a.auth_hash=ANY(p_auth_hashes) AND NOT a.revoked), '{}'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_premium_get_for_auth(p_auth_hash text,p_expected_uid uuid DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_uid uuid; v_expiry bigint;
BEGIN
  IF p_auth_hash IS NULL OR p_auth_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_auth';
  END IF;
  SELECT a.uid,coalesce(floor(extract(epoch FROM m.expires_at)*1000)::bigint,0)
    INTO v_uid,v_expiry FROM hb_identity.auth_links a
    LEFT JOIN hb_identity.premium_memberships m ON m.uid=a.uid
    WHERE a.auth_hash=p_auth_hash AND NOT a.revoked;
  IF p_expected_uid IS NOT NULL AND v_uid IS DISTINCT FROM p_expected_uid THEN
    RAISE EXCEPTION 'session_binding_changed';
  END IF;
  RETURN coalesce(v_expiry,0);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_premium_extend_by_auth(p_auth_hash text,p_days integer)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  RETURN public.hb_premium_extend(hb_identity.require_current_auth(p_auth_hash),p_days);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_premium_revoke_by_auth(p_auth_hash text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  RETURN public.hb_premium_set(hb_identity.require_current_auth(p_auth_hash),'1970-01-01T00:00:00Z');
END;
$$;
-- Replacement is calculated with the database clock, in the same transaction
-- as auth validation. It never adds the previous membership's remaining time.
CREATE OR REPLACE FUNCTION public.hb_premium_set_days_by_auth(p_auth_hash text,p_days integer)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_uid uuid;
BEGIN
  IF p_days IS NULL OR p_days<1 OR p_days>3650 THEN RAISE EXCEPTION 'invalid_days'; END IF;
  v_uid := hb_identity.require_current_auth(p_auth_hash);
  RETURN public.hb_premium_set(v_uid,now()+make_interval(days=>p_days));
END;
$$;
REVOKE ALL ON FUNCTION public.hb_premium_get_by_auth(text[]),public.hb_premium_get_for_auth(text,uuid),
  public.hb_premium_extend_by_auth(text,integer),public.hb_premium_revoke_by_auth(text),
  public.hb_premium_set_days_by_auth(text,integer)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hb_premium_get_by_auth(text[]),public.hb_premium_get_for_auth(text,uuid),
  public.hb_premium_extend_by_auth(text,integer),public.hb_premium_revoke_by_auth(text),
  public.hb_premium_set_days_by_auth(text,integer)
  TO service_role;
NOTIFY pgrst,'reload schema';
