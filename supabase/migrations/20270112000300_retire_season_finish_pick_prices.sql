-- Pick prices from the retired season-finish model rest on neither slot odds nor a set draft slot, so no reader may
-- keep showing them. The daily slot projection prices every pick it can again; until then, readers value a pick from
-- its round's value bands, as they do any unpriced pick.
UPDATE public.draft_picks SET predicted_tier_odds=NULL,predicted_trade_value=NULL,predicted_value_bands=NULL,
  prediction_details=NULL,prediction_version=NULL,predicted_at=NULL,prediction_source_sha256=NULL
  WHERE prediction_version IS DISTINCT FROM 'slot-sim-v1'
    AND num_nonnulls(predicted_tier_odds,predicted_trade_value,predicted_value_bands,prediction_details,prediction_version,
      predicted_at,prediction_source_sha256)>0;
