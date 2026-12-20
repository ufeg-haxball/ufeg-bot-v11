-- Included in one transaction in standalone.sql on a new empty project.
-- A separate legacy cutover requires a stopped room and no in-flight Auth calls.
-- This intentionally disables v1 mutations.
BEGIN;
DO $activation$
DECLARE v_name text; v_proc oid; v_args text; v_result text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM hb_identity.credential_protocol WHERE singleton AND version=2) THEN
    RAISE EXCEPTION 'install_credential_protocol_first'; END IF;
  IF EXISTS (SELECT 1 FROM hb_identity.credential_operations WHERE state<>'idle') THEN
    RAISE EXCEPTION 'resolve_pending_credential_operations_first'; END IF;
  IF EXISTS (SELECT 1 FROM hb_identity.nickname_claims WHERE state='pending') THEN
    RAISE EXCEPTION 'resolve_legacy_pending_claims_first'; END IF;
  FOREACH v_name IN ARRAY ARRAY['hb_password_begin','hb_password_finish','hb_password_cancel',
    'hb_password_rebind','hb_password_copy_get','hb_password_copy_set'] LOOP
    SELECT p.oid INTO STRICT v_proc FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=v_name;
    v_args := pg_get_function_identity_arguments(v_proc);
    v_result := pg_get_function_result(v_proc);
    EXECUTE format('CREATE OR REPLACE FUNCTION public.%I(%s) RETURNS %s LANGUAGE plpgsql SECURITY DEFINER SET search_path='''' AS $guard$ BEGIN RAISE EXCEPTION ''credential_protocol_upgrade_required''; END; $guard$',
      v_name,v_args,v_result);
  END LOOP;
  UPDATE hb_identity.credential_protocol SET activated=true WHERE singleton;
END;
$activation$;
NOTIFY pgrst,'reload schema';
COMMIT;
