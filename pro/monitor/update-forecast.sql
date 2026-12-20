-- Staging owner only. Bind the verified project and branch, the previous
-- asOf string, the new UTC review time and the total in integer USD cents.
-- An empty result is a failed update. Check the inputs and re-read the row.
UPDATE public.staging_monitor
   SET forecast = jsonb_build_object(
     'asOf', to_char($4::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'monthlyUsdCents', $5::integer)
 WHERE name = 'primary'
   AND current_setting('neon.project_id', true) = $1::text
   AND current_setting('neon.branch_id', true) = $2::text
   AND forecast->>'asOf' = $3::text
   AND $4::timestamptz > (forecast->>'asOf')::timestamptz
   AND $4::timestamptz <= statement_timestamp()
   AND $4::timestamptz > statement_timestamp() - interval '7 days'
   AND $5::integer >= 0
   AND lease_id IS NULL
 RETURNING name, forecast;
