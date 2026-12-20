-- Vip membership for this football database only. Included in standalone.sql.
CREATE TABLE IF NOT EXISTS hb_identity.premium_memberships (
  uid uuid PRIMARY KEY REFERENCES hb_identity.profiles(uid) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE hb_identity.premium_memberships DISABLE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.premium_memberships NO FORCE ROW LEVEL SECURITY;
REVOKE ALL ON hb_identity.premium_memberships FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hb_premium_get(p_uids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF cardinality(p_uids) > 100 THEN RAISE EXCEPTION 'too_many_accounts'; END IF;
  RETURN coalesce((SELECT jsonb_object_agg(uid::text, floor(extract(epoch FROM expires_at)*1000)::bigint)
    FROM hb_identity.premium_memberships WHERE uid = ANY(p_uids)), '{}'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_premium_set(p_uid uuid, p_expires_at timestamptz)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_expires_at IS NULL OR NOT isfinite(p_expires_at) THEN RAISE EXCEPTION 'invalid_expiry'; END IF;
  INSERT INTO hb_identity.premium_memberships(uid, expires_at)
    VALUES(p_uid, p_expires_at)
    ON CONFLICT(uid) DO UPDATE SET expires_at=excluded.expires_at, updated_at=now();
  RETURN floor(extract(epoch FROM p_expires_at)*1000)::bigint;
END;
$$;

-- Transactional extension: simultaneous grants cannot lose days.
CREATE OR REPLACE FUNCTION public.hb_premium_extend(p_uid uuid, p_days integer)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE expiry timestamptz;
BEGIN
  IF p_days IS NULL OR p_days < 1 OR p_days > 3650 THEN RAISE EXCEPTION 'invalid_days'; END IF;
  INSERT INTO hb_identity.premium_memberships AS membership(uid, expires_at)
    VALUES(p_uid, now() + make_interval(days => p_days))
    ON CONFLICT(uid) DO UPDATE SET
      expires_at=greatest(membership.expires_at, now()) + make_interval(days => p_days), updated_at=now()
    RETURNING expires_at INTO expiry;
  RETURN floor(extract(epoch FROM expiry)*1000)::bigint;
END;
$$;
REVOKE ALL ON FUNCTION public.hb_premium_get(uuid[]), public.hb_premium_set(uuid,timestamptz),
  public.hb_premium_extend(uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hb_premium_get(uuid[]), public.hb_premium_set(uuid,timestamptz),
  public.hb_premium_extend(uuid,integer) TO service_role;
NOTIFY pgrst, 'reload schema';
