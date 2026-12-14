-- PostgreSQL. Only aggregate counts leave the database. Compatible with 025 and 026.
-- An account may have registered multiple employees. Counts are not rating corrections.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';

WITH bookings AS (
  SELECT 'event' AS source, r.event_id::text AS item, r.registered_by AS account,
         r.employee_name AS participant, e.deleted_at IS NOT NULL AS removed
  FROM event_registrations r JOIN events e ON e.id = r.event_id
  UNION ALL
  SELECT 'program/' || category, event_id, registered_by, employee_name, false
  FROM extra_registrations
), grouped AS (
  SELECT source, item, account, removed, count(*) AS n,
         count(DISTINCT lower(trim(regexp_replace(participant, '[[:space:]]+', ' ', 'g')))) AS names
  FROM bookings
  GROUP BY source, item, account, removed
)
SELECT coalesce(source, 'TOTAL') AS source,
       coalesce(sum(n), 0) AS stored_rows,
       count(DISTINCT account) FILTER (WHERE n > 1 AND NOT removed) AS accounts_to_review,
       count(*) FILTER (WHERE n > 1 AND NOT removed) AS repeated_groups,
       count(*) FILTER (WHERE names > 1 AND NOT removed) AS groups_with_different_names,
       coalesce(sum(n - 1) FILTER (WHERE NOT removed), 0) AS rows_above_one,
       coalesce(max(n) FILTER (WHERE NOT removed), 0) AS max_per_account_and_item,
       coalesce(sum(n - 1) FILTER (WHERE removed), 0) AS extra_rows_on_deleted_events
FROM grouped
GROUP BY GROUPING SETS ((source), ())
ORDER BY grouping(source), source;

-- Only the last 20 actions per account may survive. These are not lifetime totals.
SELECT count(*) FILTER (WHERE type = 'participation' AND points = 2) AS retained_awards,
       count(*) FILTER (WHERE type = 'cancel_participation' AND points = 0) AS retained_zero_cancellations,
       count(*) FILTER (WHERE type = 'cancel_participation' AND points < 0) AS retained_reversals
FROM rating_activities;
ROLLBACK;
