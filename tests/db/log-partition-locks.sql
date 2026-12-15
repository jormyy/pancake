-- private.ensure_log_partition gives way after 100 ms (its lock_timeout). It locks
-- the parent with its partitions, and attaching a partition locks each table the
-- parent's foreign keys reference (such as league_members) in SHARE ROW EXCLUSIVE
-- mode. An autovacuum of any of these blocks those locks until deadlock_timeout
-- (1 s) cancels it, so a test takes them first, under its own lock_timeout (5 s
-- from rules-support.sql), before it adds a partition.
CREATE FUNCTION pg_temp.take_log_partition_locks(p_parent regclass) RETURNS void LANGUAGE plpgsql AS $$
DECLARE referenced regclass;
BEGIN
  EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE',p_parent);
  FOR referenced IN SELECT DISTINCT confrelid::regclass FROM pg_constraint WHERE conrelid=p_parent AND contype='f' LOOP
    EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE',referenced);
  END LOOP;
END;
$$;
