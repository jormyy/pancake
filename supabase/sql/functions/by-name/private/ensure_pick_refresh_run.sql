CREATE OR REPLACE FUNCTION private.ensure_pick_refresh_run(p_path text,p_revision text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO private.pick_refresh_runs(path,revision) VALUES(p_path,p_revision) ON CONFLICT(path,revision) DO NOTHING;
$$;
