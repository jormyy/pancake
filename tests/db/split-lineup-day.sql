-- These zones are 26 hours apart, so at least one always disagrees with the Eastern lineup day.
-- Change only the transaction's calendar, not the instant used by game and lease clocks.
SELECT set_config('TimeZone', CASE
  WHEN (now() AT TIME ZONE 'Pacific/Kiritimati')::date = (now() AT TIME ZONE 'America/New_York')::date
    THEN 'Etc/GMT+12' ELSE 'Pacific/Kiritimati' END, true);
