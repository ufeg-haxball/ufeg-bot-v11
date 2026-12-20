-- Additive installation. Does NOT activate the protocol or change v1 RPCs.
-- Included with activation in the empty-project standalone.sql transaction.
-- Existing installations need a stopped room before a separate activation.
-- No automatic recovery of uncertain Auth updates.
BEGIN;
CREATE TABLE IF NOT EXISTS hb_identity.credential_protocol (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version integer NOT NULL CHECK (version = 2),
  activated boolean NOT NULL DEFAULT false
);
INSERT INTO hb_identity.credential_protocol VALUES(true,2,false) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS hb_identity.credential_operations (
  uid uuid PRIMARY KEY REFERENCES hb_identity.profiles(uid) ON DELETE RESTRICT,
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  token uuid,
  auth_hash text,
  kind text CHECK (kind IN ('register','change','read','login')),
  state text NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','prepared','auth_inflight','manual')),
  claim_token uuid,
  expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Private server-only tables; access is controlled by explicit privileges.
ALTER TABLE hb_identity.credential_protocol DISABLE ROW LEVEL SECURITY;
ALTER TABLE hb_identity.credential_operations DISABLE ROW LEVEL SECURITY;
REVOKE ALL ON hb_identity.credential_protocol, hb_identity.credential_operations FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the installed v1 semantics privately. The public functions will be
-- disabled at activation; v2 completion calls these only behind a fenced lock.
DO $install$
DECLARE v_name text; v_source oid; v_def text; v_private text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['hb_password_begin','hb_password_finish','hb_password_cancel',
    'hb_password_rebind','hb_password_copy_get','hb_password_copy_set'] LOOP
    SELECT p.oid INTO v_source FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=v_name;
    IF v_source IS NULL THEN RAISE EXCEPTION 'missing_required_v1_function'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='hb_identity' AND p.proname=v_name || '_v1') THEN
      v_def := pg_get_functiondef(v_source);
      v_private := replace(v_def, 'FUNCTION public.' || v_name || '(',
        'FUNCTION hb_identity.' || v_name || '_v1(');
      IF v_def=v_private THEN RAISE EXCEPTION 'unexpected_v1_function_definition'; END IF;
      EXECUTE v_private;
    END IF;
    SELECT p.oid::regprocedure::text INTO v_private FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='hb_identity' AND p.proname=v_name || '_v1';
    EXECUTE 'REVOKE ALL ON FUNCTION ' || v_private || ' FROM PUBLIC,anon,authenticated,service_role';
  END LOOP;
END;
$install$;

CREATE OR REPLACE FUNCTION hb_identity.credential_assert(p_uid uuid,p_token uuid,p_fence bigint,p_state text)
RETURNS hb_identity.credential_operations LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations;
BEGIN
  SELECT * INTO v_op FROM hb_identity.credential_operations WHERE uid=p_uid FOR UPDATE;
  IF NOT FOUND OR p_token IS NULL OR p_fence IS NULL OR v_op.token IS DISTINCT FROM p_token
    OR v_op.fence IS DISTINCT FROM p_fence OR v_op.state<>p_state THEN
    RAISE EXCEPTION 'credential_operation_stale'; END IF;
  IF p_state='prepared' AND v_op.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'credential_operation_expired'; END IF;
  RETURN v_op;
END;
$$;
REVOKE ALL ON FUNCTION hb_identity.credential_assert(uuid,uuid,bigint,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.hb_credential_begin(
  p_uid uuid,p_auth_hash text,p_kind text,p_name_key text,p_display_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations; v_claim uuid; v_token uuid := gen_random_uuid();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM hb_identity.credential_protocol WHERE singleton AND activated AND version=2) THEN
    RAISE EXCEPTION 'credential_protocol_not_activated'; END IF;
  IF p_kind NOT IN ('register','change','read','login') OR p_kind IS NULL
    OR p_auth_hash IS NULL OR p_auth_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_credential_operation'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hb-credential:' || p_uid::text,0));
  PERFORM 1 FROM hb_identity.profiles WHERE uid=p_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account_not_found'; END IF;
  IF p_kind='login' THEN
    IF NOT EXISTS (SELECT 1 FROM hb_identity.nickname_claims
      WHERE uid=p_uid AND name_key=p_name_key AND state='active') THEN
      RAISE EXCEPTION 'protected_nick_not_found'; END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM hb_identity.auth_links WHERE uid=p_uid
      AND auth_hash=p_auth_hash AND NOT revoked) THEN
      RAISE EXCEPTION 'session_binding_changed'; END IF;
    IF p_kind IN ('read','change') AND NOT EXISTS (SELECT 1 FROM hb_identity.profiles
      WHERE uid=p_uid AND password_protected) THEN
      RAISE EXCEPTION 'not_authenticated_or_protected'; END IF;
  END IF;
  INSERT INTO hb_identity.credential_operations(uid) VALUES(p_uid) ON CONFLICT DO NOTHING;
  SELECT * INTO v_op FROM hb_identity.credential_operations WHERE uid=p_uid FOR UPDATE;
  IF v_op.state='manual' OR (v_op.state='auth_inflight' AND v_op.updated_at<=clock_timestamp()-interval '60 seconds') THEN
    RAISE EXCEPTION 'credential_manual_repair_required'; END IF;
  IF v_op.state='auth_inflight' THEN RAISE EXCEPTION 'credential_operation_busy'; END IF;
  IF v_op.state='prepared' THEN
    IF v_op.expires_at>clock_timestamp() THEN RAISE EXCEPTION 'credential_operation_busy'; END IF;
    -- Expiring a lease is safe ONLY before any Auth mutation was dispatched.
    IF v_op.kind='register' THEN
      PERFORM hb_identity.hb_password_cancel_v1(p_uid,v_op.claim_token);
    END IF;
  END IF;
  IF p_kind='register' THEN
    v_claim := (hb_identity.hb_password_begin_v1(p_uid,p_auth_hash,p_name_key,p_display_name)->>'token')::uuid;
  END IF;
  UPDATE hb_identity.credential_operations SET fence=fence+1,token=v_token,auth_hash=p_auth_hash,
    kind=p_kind,state='prepared',claim_token=v_claim,expires_at=clock_timestamp()+interval '60 seconds',
    updated_at=clock_timestamp() WHERE uid=p_uid RETURNING * INTO v_op;
  RETURN jsonb_build_object('uid',p_uid,'token',v_token,'fence',v_op.fence::text,'version',2);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_credential_copy_get(p_uid uuid,p_token uuid,p_fence bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations;
BEGIN
  v_op := hb_identity.credential_assert(p_uid,p_token,p_fence,'prepared');
  IF v_op.kind NOT IN ('read','change') THEN RAISE EXCEPTION 'invalid_credential_operation'; END IF;
  RETURN hb_identity.hb_password_copy_get_v1(p_uid,v_op.auth_hash);
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_credential_mark_auth(p_uid uuid,p_token uuid,p_fence bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations;
BEGIN
  v_op := hb_identity.credential_assert(p_uid,p_token,p_fence,'prepared');
  IF v_op.kind NOT IN ('register','change') THEN RAISE EXCEPTION 'invalid_credential_operation'; END IF;
  UPDATE hb_identity.credential_operations SET state='auth_inflight',expires_at=NULL,
    updated_at=clock_timestamp() WHERE uid=p_uid;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_credential_finish(p_uid uuid,p_token uuid,p_fence bigint,p_copy text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations;
BEGIN
  v_op := hb_identity.credential_assert(p_uid,p_token,p_fence,'auth_inflight');
  IF v_op.kind='register' THEN
    PERFORM hb_identity.hb_password_finish_v1(p_uid,v_op.auth_hash,v_op.claim_token,p_copy);
  ELSIF v_op.kind='change' THEN
    PERFORM hb_identity.hb_password_copy_set_v1(p_uid,v_op.auth_hash,p_copy);
  ELSE RAISE EXCEPTION 'invalid_credential_operation'; END IF;
  UPDATE hb_identity.credential_operations SET state='idle',token=NULL,claim_token=NULL,
    expires_at=NULL,updated_at=clock_timestamp() WHERE uid=p_uid;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_credential_login_finish(
  p_uid uuid,p_token uuid,p_fence bigint,p_name_key text,p_copy text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations; v_result jsonb;
BEGIN
  v_op := hb_identity.credential_assert(p_uid,p_token,p_fence,'prepared');
  IF v_op.kind<>'login' THEN RAISE EXCEPTION 'invalid_credential_operation'; END IF;
  v_result := hb_identity.hb_password_rebind_v1(p_uid,p_name_key,v_op.auth_hash,p_copy);
  UPDATE hb_identity.credential_operations SET state='idle',token=NULL,expires_at=NULL,
    updated_at=clock_timestamp() WHERE uid=p_uid;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_credential_read_finish(p_uid uuid,p_token uuid,p_fence bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations;
BEGIN
  v_op := hb_identity.credential_assert(p_uid,p_token,p_fence,'prepared');
  IF v_op.kind<>'read' THEN RAISE EXCEPTION 'invalid_credential_operation'; END IF;
  UPDATE hb_identity.credential_operations SET state='idle',token=NULL,expires_at=NULL,
    updated_at=clock_timestamp() WHERE uid=p_uid;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.hb_credential_release(
  p_uid uuid,p_token uuid,p_fence bigint,p_auth_rejected boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_op hb_identity.credential_operations;
BEGIN
  SELECT * INTO v_op FROM hb_identity.credential_operations WHERE uid=p_uid FOR UPDATE;
  IF NOT FOUND OR p_token IS NULL OR p_fence IS NULL OR v_op.token IS DISTINCT FROM p_token
    OR v_op.fence IS DISTINCT FROM p_fence THEN RETURN jsonb_build_object('status','stale'); END IF;
  IF v_op.state='prepared' OR (v_op.state='auth_inflight' AND p_auth_rejected IS TRUE) THEN
    IF v_op.kind='register' THEN PERFORM hb_identity.hb_password_cancel_v1(p_uid,v_op.claim_token); END IF;
    UPDATE hb_identity.credential_operations SET state='idle',token=NULL,claim_token=NULL,
      expires_at=NULL,updated_at=clock_timestamp() WHERE uid=p_uid;
    RETURN jsonb_build_object('status','released');
  END IF;
  IF v_op.state='auth_inflight' THEN
    UPDATE hb_identity.credential_operations SET state='manual',updated_at=clock_timestamp() WHERE uid=p_uid;
  END IF;
  RETURN jsonb_build_object('status','manual');
END;
$$;

DO $permissions$
DECLARE v_proc regprocedure;
BEGIN
  FOR v_proc IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN ('hb_credential_begin','hb_credential_copy_get',
      'hb_credential_mark_auth','hb_credential_finish','hb_credential_login_finish',
      'hb_credential_read_finish','hb_credential_release') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || v_proc || ' FROM PUBLIC,anon,authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || v_proc || ' TO service_role';
  END LOOP;
END;
$permissions$;
NOTIFY pgrst,'reload schema';
COMMIT;
