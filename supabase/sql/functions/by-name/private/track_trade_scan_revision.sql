-- Statement-level revision counter for trade scan inputs that are not part of the per-trade fingerprint cache.
-- Revisions are shared per source/scope with writer 0; the increment serializes only transactions touching the
-- same league or global trade assets, while pages and consumption read one compact epoch.
CREATE OR REPLACE FUNCTION private.track_trade_scan_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE changed boolean; scope_query text; selected_scope text; columns text:=TG_ARGV[0];
BEGIN
  IF TG_OP='UPDATE' THEN
    changed:=false;
    EXECUTE format('SELECT EXISTS(SELECT %s FROM trade_new EXCEPT SELECT %s FROM trade_old) OR EXISTS(SELECT %s FROM trade_old EXCEPT SELECT %s FROM trade_new)',
      columns,columns,columns,columns) INTO changed;
    IF NOT changed THEN RETURN NULL; END IF;
  ELSIF TG_OP<>'TRUNCATE' THEN
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I)',CASE WHEN TG_OP='DELETE' THEN 'trade_old' ELSE 'trade_new' END) INTO changed;
    IF NOT changed THEN RETURN NULL; END IF;
  END IF;
  IF TG_NARGS<2 OR TG_OP='TRUNCATE' THEN
    INSERT INTO private.trade_scan_revisions AS current(source,scope,writer,revision)
      VALUES(TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME,'',0,1)
      ON CONFLICT(source,scope,writer) DO UPDATE SET revision=current.revision+1;
    RETURN NULL;
  ELSE
    scope_query:=CASE WHEN TG_OP<>'INSERT' THEN format('SELECT %I::text FROM trade_old',TG_ARGV[1]) ELSE '' END
      ||CASE WHEN TG_OP='UPDATE' THEN ' UNION ' ELSE '' END
      ||CASE WHEN TG_OP<>'DELETE' THEN format('SELECT %I::text FROM trade_new',TG_ARGV[1]) ELSE '' END;
  END IF;
  FOR selected_scope IN EXECUTE 'SELECT DISTINCT scope FROM ('||scope_query||') AS affected(scope) ORDER BY scope' LOOP
    INSERT INTO private.trade_scan_revisions AS current(source,scope,writer,revision)
      VALUES(TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME,selected_scope,0,1)
      ON CONFLICT(source,scope,writer) DO UPDATE SET revision=current.revision+1;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.track_trade_scan_revision() FROM PUBLIC,anon,authenticated,service_role;
