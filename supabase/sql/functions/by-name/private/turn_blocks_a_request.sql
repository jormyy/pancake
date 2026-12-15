-- Canonical SQL source for private.turn_blocks_a_request.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.turn_blocks_a_request()
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  -- A row lock is waited for through the transaction that holds it, and a block with an exception handler holds a
  -- transaction of its own, so this matches every transaction lock of this backend that another session waits for.
  SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_locks waiting
    JOIN pg_catalog.pg_locks held ON held.locktype='transactionid' AND held.transactionid=waiting.transactionid
      AND held.granted AND held.pid=pg_catalog.pg_backend_pid()
    WHERE waiting.locktype='transactionid' AND NOT waiting.granted);
$$;
