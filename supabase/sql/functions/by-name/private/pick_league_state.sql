-- The single completion rule for daily and source updates. A league is done only when its committed evidence
-- matches the current pricing revision and effective bands, covers every eligible pick, and removed slots are clean.
CREATE OR REPLACE FUNCTION private.pick_league_state(p_path text,p_revision text,p_generation text,p_league_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.pick_refresh_league_progress%ROWTYPE; v_revision bigint:=0; v_basis text; v_total integer:=0;
  v_missing integer:=0; v_cleanup boolean; v_state text; v_has_picks boolean; v_unsupported boolean; v_coverage jsonb;
  v_expected_source text;
BEGIN
  SELECT * INTO v_row FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision
      AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id;
  -- Daily retires a soft-deleted or seasonless league; the released source rule keeps soft-deleted leagues that
  -- still have a season because source admission, pricing, coverage and release all include them. A league with no
  -- seasons is retired on both paths, matching source admission and legacy completion.
  IF NOT EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=p_league_id)
    OR NOT EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=p_league_id)
    OR (p_path='daily' AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=p_league_id AND league.deleted_at IS NOT NULL)) THEN
    RETURN jsonb_build_object('state','done','basis',NULL,'revision',NULL,'total',0,'missing',0,'cleanup',false,
      'unsupported',false,'removed',true,'projectionOnly',false);
  END IF;
  SELECT COALESCE(rev.revision,0) INTO v_revision FROM private.pick_refresh_league_revisions rev WHERE rev.league_id=p_league_id;
  v_revision:=COALESCE(v_revision,0);
  SELECT state.content_sha256 INTO v_expected_source FROM private.trade_value_sync_state state WHERE state.id;
  v_basis:=private.pick_band_digest(p_league_id);
  IF p_path='daily' AND (SELECT count(*) FROM public.league_members member WHERE member.league_id=p_league_id)<2 THEN
    RETURN jsonb_build_object('state','done','basis',v_basis,'revision',v_revision,'total',0,'missing',0,'cleanup',false,'unsupported',false);
  END IF;
  v_cleanup:=private.pick_cleanup_gap(p_league_id);
  v_has_picks:=EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3);
  IF p_path='source' THEN
    v_coverage:=private.pick_source_coverage(p_league_id,p_revision);
    v_total:=(v_coverage->>'total')::int;
    v_missing:=(v_coverage->>'missing')::int;
  ELSE
    v_total:=private.pick_eligible_total(p_league_id);
    v_coverage:=private.pick_source_coverage(p_league_id,v_expected_source);
    v_missing:=(v_coverage->>'missing')::int;
  END IF;
  v_unsupported:=v_row.path IS NOT NULL AND v_row.decision='unresolved' AND v_row.unsupported
    AND v_row.eligibility_revision>=v_revision;
  IF v_unsupported THEN v_state:='unsupported';
  ELSIF v_cleanup THEN v_state:='cleanup';
  ELSIF v_total=0 AND NOT v_has_picks THEN v_state:='done';
  ELSIF v_total=0 AND v_row.saved AND v_row.decision IN ('ineligible','priced')
    AND v_row.band_basis IS NOT NULL AND v_row.band_basis<>'reset' THEN v_state:='done';
  ELSIF v_row.path IS NULL THEN v_state:='missing';
  ELSIF v_row.band_basis='reset' OR v_row.band_basis IS DISTINCT FROM v_basis
    OR (p_path='daily' AND v_row.source_version IS DISTINCT FROM v_expected_source)
    OR v_row.priced_revision_min IS NULL OR v_row.priced_revision_max IS NULL
    OR v_row.priced_revision_min<>v_revision OR v_row.priced_revision_max<>v_revision THEN
    v_state:=CASE WHEN NOT v_row.saved THEN 'missing' ELSE 'stale' END;
  ELSIF NOT v_row.saved THEN v_state:='missing';
  ELSIF v_total=0 THEN v_state:='done';
  ELSIF p_path='daily' AND v_row.decision='projection-only' THEN v_state:='done';
  ELSIF v_missing=0 AND v_row.validated>=v_total THEN v_state:='done';
  ELSE v_state:='pending';
  END IF;
  RETURN jsonb_build_object('state',v_state,'basis',v_basis,'revision',v_revision,'total',v_total,
    'missing',v_missing,'cleanup',v_cleanup,'unsupported',v_row.unsupported,
    'decision',v_row.decision,'saved',v_row.saved,'validated',v_row.validated,
    'band_basis',v_row.band_basis,'removed',false,
    'projectionOnly',(p_path='daily' AND v_row.decision='projection-only'));
END;
$$;
