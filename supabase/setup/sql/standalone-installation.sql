-- Local installation ID proves that API and PostgreSQL belong to the same database.
CREATE TABLE hb_identity.football_installation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  mode text NOT NULL DEFAULT 'football-standalone' CHECK (mode='football-standalone'),
  version integer NOT NULL DEFAULT 1 CHECK (version=1),
  installed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO hb_identity.football_installation(singleton) VALUES(true);
ALTER TABLE hb_identity.football_installation DISABLE ROW LEVEL SECURITY;
REVOKE ALL ON hb_identity.football_installation FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.football_installation_info()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',id,'mode',mode,'version',version)
  FROM hb_identity.football_installation WHERE singleton;
$$;
REVOKE ALL ON FUNCTION public.football_installation_info() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.football_installation_info() TO service_role;
NOTIFY pgrst,'reload schema';
