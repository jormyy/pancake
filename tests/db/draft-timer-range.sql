BEGIN;
DO $$
DECLARE
  v_case text[];
BEGIN
  FOREACH v_case SLICE 1 IN ARRAY ARRAY[['59','false','1209600'],['1209601','false','1209600'],['604801','true','604800']] LOOP
    BEGIN
      PERFORM public.start_rookie_draft_atomic(gen_random_uuid(), 3, v_case[2]::boolean, v_case[1]::int);
      RAISE EXCEPTION 'Invalid rookie timer accepted';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE '%between 60 and ' || v_case[3] || '%' THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    PERFORM public.start_rookie_draft_atomic(gen_random_uuid(), 3, false, 1209600);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'League not found' THEN RAISE; END IF;
  END;
END;
$$;
ROLLBACK;
