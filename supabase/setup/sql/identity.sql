-- Football room account schema. Local to this standalone Supabase project.
-- Installed inside the complete standalone.sql transaction, before credential v2.
BEGIN;
CREATE SCHEMA IF NOT EXISTS hb_identity;
REVOKE ALL ON SCHEMA hb_identity FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA hb_identity TO service_role;

CREATE TABLE IF NOT EXISTS hb_identity.profiles (
  uid                uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
  auth_email         text NOT NULL UNIQUE,
  last_display_name  text NOT NULL,
  language           text NOT NULL DEFAULT 'tr' CHECK (language IN ('tr','en')),
  password_protected boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  last_login_at      timestamptz
);

CREATE TABLE IF NOT EXISTS hb_identity.auth_links (
  auth_hash    text PRIMARY KEY CHECK (auth_hash ~ '^[0-9a-f]{64}$'),
  uid          uuid NOT NULL REFERENCES hb_identity.profiles(uid) ON DELETE RESTRICT,
  revoked      boolean NOT NULL DEFAULT false,
  linked_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS hb_identity_one_active_auth_per_uid
  ON hb_identity.auth_links(uid) WHERE revoked = false;
CREATE INDEX IF NOT EXISTS hb_identity_auth_links_uid
  ON hb_identity.auth_links(uid);

CREATE TABLE IF NOT EXISTS hb_identity.nickname_claims (
  name_key     text PRIMARY KEY,
  uid          uuid NOT NULL UNIQUE REFERENCES hb_identity.profiles(uid) ON DELETE RESTRICT,
  display_name text NOT NULL,
  state        text NOT NULL CHECK (state IN ('pending','active')),
  claim_token  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nickname_pending_token CHECK (
    (state = 'pending' AND claim_token IS NOT NULL) OR
    (state = 'active' AND claim_token IS NULL)
  ),
  CONSTRAINT nonempty_name_key CHECK (length(name_key) > 0)
);

CREATE TABLE IF NOT EXISTS hb_identity.credential_copies (
  uid           uuid PRIMARY KEY REFERENCES hb_identity.profiles(uid) ON DELETE RESTRICT,
  password_copy text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hb_identity.login_throttles (
  scope          text NOT NULL CHECK (scope IN ('auth','nick','conn')),
  scope_hash     text NOT NULL CHECK (scope_hash ~ '^[0-9a-f]{64}$'),
  window_started timestamptz NOT NULL DEFAULT now(),
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  PRIMARY KEY (scope,scope_hash)
);

ALTER TABLE hb_identity.profiles DISABLE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.profiles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.auth_links DISABLE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.auth_links NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.nickname_claims DISABLE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.nickname_claims NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.credential_copies DISABLE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.credential_copies NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.login_throttles DISABLE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.login_throttles NO FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA hb_identity FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA hb_identity TO service_role;

CREATE OR REPLACE FUNCTION public.hb_login_lookup(
  p_auth_hash text, p_name_key text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_link_uid uuid;
  v_claim_uid uuid;
  v_claim_state text;
  v_email text;
  v_lang text;
BEGIN
  IF p_auth_hash !~ '^[0-9a-f]{64}$' OR coalesce(p_name_key,'') = '' THEN
    RAISE EXCEPTION 'invalid_identity';
  END IF;
  SELECT uid INTO v_link_uid FROM hb_identity.auth_links
   WHERE auth_hash=p_auth_hash AND revoked=false;
  SELECT uid, state INTO v_claim_uid, v_claim_state
    FROM hb_identity.nickname_claims WHERE name_key=p_name_key;
  IF v_claim_uid IS NOT NULL THEN
    SELECT auth_email INTO v_email FROM hb_identity.profiles WHERE uid=v_claim_uid;
    IF v_claim_state='pending' THEN
      RETURN jsonb_build_object('status','pending','uid',v_claim_uid);
    END IF;
    IF v_link_uid IS DISTINCT FROM v_claim_uid THEN
      RETURN jsonb_build_object('status','password_required','uid',v_claim_uid,'email',v_email);
    END IF;
  END IF;
  IF v_link_uid IS NOT NULL THEN
    SELECT language INTO v_lang FROM hb_identity.profiles WHERE uid=v_link_uid;
    RETURN jsonb_build_object('status','authenticated','uid',v_link_uid,'language',v_lang);
  END IF;
  RETURN jsonb_build_object('status','unregistered');
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_account_create(
  p_uid uuid, p_email text, p_auth_hash text,
  p_display_name text, p_name_key text, p_language text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing uuid;
  v_claim_uid uuid;
BEGIN
  IF p_uid IS NULL OR p_auth_hash !~ '^[0-9a-f]{64}$' OR
     coalesce(p_display_name,'')='' OR coalesce(p_name_key,'')='' OR
     p_language NOT IN ('tr','en') THEN
    RAISE EXCEPTION 'invalid_account_data';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users
     WHERE id=p_uid AND lower(email)=lower(p_email)
  ) THEN RAISE EXCEPTION 'auth_user_not_found'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('hb-auth:' || p_auth_hash,0));
  SELECT uid INTO v_claim_uid FROM hb_identity.nickname_claims
    WHERE name_key=p_name_key;
  IF v_claim_uid IS NOT NULL THEN
    RETURN jsonb_build_object('status','nickname_taken');
  END IF;
  SELECT uid INTO v_existing FROM hb_identity.auth_links
    WHERE auth_hash=p_auth_hash AND revoked=false;
  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('status','existing','uid',v_existing);
  END IF;
  IF EXISTS (SELECT 1 FROM hb_identity.profiles WHERE uid=p_uid) THEN
    RAISE EXCEPTION 'uid_already_registered';
  END IF;
  INSERT INTO hb_identity.profiles(uid,auth_email,last_display_name,language)
    VALUES(p_uid,p_email,p_display_name,p_language);
  
  
  INSERT INTO hb_identity.auth_links(auth_hash,uid,revoked)
    VALUES(p_auth_hash,p_uid,false)
    ON CONFLICT(auth_hash) DO UPDATE
      SET uid=excluded.uid, revoked=false,
          linked_at=now(), last_seen_at=now();
  RETURN jsonb_build_object('status','created','uid',p_uid);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_account_touch(
  p_uid uuid, p_auth_hash text, p_display_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_language text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links
    WHERE uid=p_uid AND auth_hash=p_auth_hash AND revoked=false) THEN
    RAISE EXCEPTION 'session_binding_changed';
  END IF;
  UPDATE hb_identity.profiles SET
    last_display_name=p_display_name, last_login_at=now(), updated_at=now()
    WHERE uid=p_uid RETURNING language INTO v_language;
  UPDATE hb_identity.auth_links SET last_seen_at=now()
    WHERE uid=p_uid AND auth_hash=p_auth_hash AND revoked=false;
  RETURN jsonb_build_object('uid',p_uid,'language',v_language);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_password_begin(
  p_uid uuid, p_auth_hash text, p_name_key text, p_display_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_token uuid;
BEGIN
  IF coalesce(p_name_key,'')='' OR coalesce(p_display_name,'')='' THEN
    RAISE EXCEPTION 'invalid_nickname';
  END IF;
  PERFORM 1 FROM hb_identity.profiles WHERE uid=p_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account_not_found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links
    WHERE uid=p_uid AND auth_hash=p_auth_hash AND revoked=false) THEN
    RAISE EXCEPTION 'session_binding_changed'; END IF;
  IF EXISTS (SELECT 1 FROM hb_identity.profiles
    WHERE uid=p_uid AND password_protected=true) THEN
    RAISE EXCEPTION 'already_protected'; END IF;
  IF EXISTS (SELECT 1 FROM hb_identity.nickname_claims WHERE uid=p_uid) THEN
    RAISE EXCEPTION 'pending_or_protected'; END IF;
  v_token := gen_random_uuid();
  INSERT INTO hb_identity.nickname_claims(name_key,uid,display_name,state,claim_token)
    VALUES(p_name_key,p_uid,p_display_name,'pending',v_token);
  RETURN jsonb_build_object('token',v_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_password_finish(
  p_uid uuid, p_auth_hash text, p_token uuid, p_password_copy text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_token IS NULL OR coalesce(p_password_copy,'')='' THEN
    RAISE EXCEPTION 'invalid_protection_completion'; END IF;
  PERFORM 1 FROM hb_identity.profiles WHERE uid=p_uid FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links
    WHERE uid=p_uid AND auth_hash=p_auth_hash AND revoked=false) THEN
    RAISE EXCEPTION 'session_binding_changed'; END IF;
  UPDATE hb_identity.nickname_claims SET
    state='active',claim_token=NULL,updated_at=now()
    WHERE uid=p_uid AND state='pending' AND claim_token=p_token;
  IF NOT FOUND THEN RAISE EXCEPTION 'claim_not_pending'; END IF;
  UPDATE hb_identity.profiles SET password_protected=true, updated_at=now()
    WHERE uid=p_uid;
  INSERT INTO hb_identity.credential_copies(uid,password_copy)
    VALUES(p_uid,p_password_copy)
    ON CONFLICT(uid) DO UPDATE
      SET password_copy=excluded.password_copy,updated_at=now();
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_password_cancel(
  p_uid uuid,p_token uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM hb_identity.nickname_claims
    WHERE uid=p_uid AND state='pending' AND claim_token=p_token;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_password_rebind(
  p_uid uuid, p_name_key text, p_new_auth_hash text, p_password_copy text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_other_uid uuid; v_other_protected boolean;
BEGIN
  IF p_new_auth_hash !~ '^[0-9a-f]{64}$' OR coalesce(p_password_copy,'')='' THEN
    RAISE EXCEPTION 'invalid_rebind'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hb-uid:' || p_uid::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('hb-auth:' || p_new_auth_hash,0));
  PERFORM 1 FROM hb_identity.nickname_claims
    WHERE uid=p_uid AND name_key=p_name_key AND state='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'protected_nick_not_found'; END IF;
  SELECT a.uid, p.password_protected INTO v_other_uid,v_other_protected
    FROM hb_identity.auth_links a JOIN hb_identity.profiles p ON p.uid=a.uid
    WHERE a.auth_hash=p_new_auth_hash AND a.revoked=false FOR UPDATE OF a;
  IF v_other_uid IS NOT NULL AND v_other_uid <> p_uid AND v_other_protected THEN
    RAISE EXCEPTION 'auth_bound_to_other_protected_account';
  END IF;
  UPDATE hb_identity.auth_links SET revoked=true
    WHERE uid=p_uid AND auth_hash<>p_new_auth_hash AND revoked=false;
  INSERT INTO hb_identity.auth_links(auth_hash,uid,revoked)
    VALUES(p_new_auth_hash,p_uid,false)
    ON CONFLICT(auth_hash) DO UPDATE
      SET uid=excluded.uid,revoked=false,linked_at=now(),last_seen_at=now();
  UPDATE hb_identity.profiles SET last_login_at=now(),updated_at=now()
    WHERE uid=p_uid;
  INSERT INTO hb_identity.credential_copies(uid,password_copy)
    VALUES(p_uid,p_password_copy)
    ON CONFLICT(uid) DO UPDATE
      SET password_copy=excluded.password_copy,updated_at=now();
  RETURN jsonb_build_object('uid',p_uid,'status','authenticated');
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_password_copy_get(
  p_uid uuid,p_auth_hash text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_copy text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links a
    JOIN hb_identity.profiles p ON p.uid=a.uid
    WHERE a.uid=p_uid AND a.auth_hash=p_auth_hash AND a.revoked=false
          AND p.password_protected=true) THEN
    RAISE EXCEPTION 'not_authenticated_or_protected'; END IF;
  SELECT password_copy INTO v_copy
    FROM hb_identity.credential_copies WHERE uid=p_uid;
  RETURN v_copy;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_password_copy_set(
  p_uid uuid,p_auth_hash text,p_copy text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(p_copy,'')='' THEN RAISE EXCEPTION 'invalid_password_copy'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links a
    JOIN hb_identity.profiles p ON p.uid=a.uid
    WHERE a.uid=p_uid AND a.auth_hash=p_auth_hash AND a.revoked=false
      AND p.password_protected=true) THEN
    RAISE EXCEPTION 'not_authenticated_or_protected'; END IF;
  INSERT INTO hb_identity.credential_copies(uid,password_copy)
    VALUES(p_uid,p_copy)
    ON CONFLICT(uid) DO UPDATE
      SET password_copy=excluded.password_copy,updated_at=now();
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_language_set(
  p_uid uuid,p_auth_hash text,p_language text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_language NOT IN ('tr','en') THEN RAISE EXCEPTION 'invalid_language'; END IF;
  IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links
    WHERE uid=p_uid AND auth_hash=p_auth_hash AND revoked=false) THEN
    RAISE EXCEPTION 'session_binding_changed'; END IF;
  UPDATE hb_identity.profiles SET language=p_language,updated_at=now()
    WHERE uid=p_uid;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_account_email_get(
  p_uid uuid,p_auth_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_email text;
BEGIN
  SELECT p.auth_email INTO v_email
    FROM hb_identity.profiles p
    JOIN hb_identity.auth_links a ON a.uid=p.uid
    WHERE p.uid=p_uid AND a.auth_hash=p_auth_hash AND a.revoked=false;
  IF v_email IS NULL THEN RAISE EXCEPTION 'session_binding_changed'; END IF;
  RETURN jsonb_build_object('email',v_email);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_attempt_consume(
  p_auth_hash text,p_nick_hash text,p_conn_hash text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_scope text; v_hash text; v_count integer; v_ok boolean := true;
BEGIN
  FOR v_scope,v_hash IN
    SELECT 'auth',p_auth_hash UNION ALL
    SELECT 'nick',p_nick_hash UNION ALL
    SELECT 'conn',p_conn_hash
  LOOP
    IF v_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_rate_key'; END IF;
    INSERT INTO hb_identity.login_throttles(scope,scope_hash,attempts)
      VALUES(v_scope,v_hash,1)
      ON CONFLICT(scope,scope_hash) DO UPDATE SET
        window_started = CASE
          WHEN hb_identity.login_throttles.window_started < now()-interval '60 seconds'
          THEN now() ELSE hb_identity.login_throttles.window_started END,
        attempts = CASE
          WHEN hb_identity.login_throttles.window_started < now()-interval '60 seconds'
          THEN 1 ELSE hb_identity.login_throttles.attempts+1 END
      RETURNING attempts INTO v_count;
    IF v_count>5 THEN v_ok := false; END IF;
  END LOOP;
  RETURN v_ok;
END;
$$;

REVOKE ALL ON FUNCTION public.hb_login_lookup(text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_account_create(uuid,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_account_touch(uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_password_begin(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_password_finish(uuid,text,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_password_cancel(uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_password_rebind(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_password_copy_get(uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_password_copy_set(uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_language_set(uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_account_email_get(uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.hb_attempt_consume(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hb_login_lookup(text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_account_create(uuid,text,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_account_touch(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_password_begin(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_password_finish(uuid,text,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_password_cancel(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_password_rebind(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_password_copy_get(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_password_copy_set(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_language_set(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_account_email_get(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hb_attempt_consume(text,text,text) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
