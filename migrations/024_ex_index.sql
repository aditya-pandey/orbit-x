-- The EX Index: the published scoring method, and one row per task run.
--
-- ex_method keeps every version of the method (weights, targets, journeys) as
-- one document. Only one version is live. Old versions stay, so a past score
-- can always be explained by the method that produced it.
--
-- ex_instances is worked out from events and rebuilt with the profiles
-- (src/profiles.ts). One row is one attempt by one person to get one thing
-- done, e.g. "apply for leave". Nothing here is ever shown for one person:
-- src/ex/ only reads it to build results for groups.

CREATE TABLE ex_method (
  version      text        PRIMARY KEY,
  body         jsonb       NOT NULL,
  live         boolean     NOT NULL DEFAULT false,
  note         text        NOT NULL DEFAULT '',
  published_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ex_method_one_live ON ex_method (live) WHERE live;

-- Finds every event of one attempt quickly.
CREATE INDEX events_task_run_idx ON events ((payload->>'taskRunId')) WHERE payload ? 'taskRunId';

CREATE MATERIALIZED VIEW ex_instances AS
WITH ev AS (
  SELECT e.id, e.type, e.payload, e.event_time, e.source_id,
         COALESCE(p.member_number, e.visitor_id::text) AS person_id,
         COALESCE(p.member_number LIKE 'TEST-%' OR p.member_number LIKE 'PF-9%', false) AS is_test
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  WHERE e.event_time IS NOT NULL
    AND (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
    AND e.type IN ('task.started', 'task.completed', 'task.abandoned', 'error.shown', 'request.resolved', 'pulse.answered', 'request.committed')
),
runs AS (
  SELECT payload->>'taskRunId' AS run_id,
         (array_agg(payload->>'task' ORDER BY event_time) FILTER (WHERE type LIKE 'task.%'))[1] AS task,
         (array_agg(person_id ORDER BY event_time) FILTER (WHERE type LIKE 'task.%'))[1]        AS person_id,
         (array_agg(source_id ORDER BY event_time) FILTER (WHERE type LIKE 'task.%'))[1]        AS source_id,
         bool_or(is_test)                                                                      AS is_test,
         min(event_time) FILTER (WHERE type LIKE 'task.%')                                     AS started_at,
         COALESCE(bool_or(type = 'task.completed'), false)                                     AS completed,
         COALESCE(bool_or(type = 'task.abandoned'), false)                                     AS abandoned,
         max((payload->>'clicks')::numeric) FILTER (WHERE type = 'task.completed')             AS steps,
         max((payload->>'ms')::numeric)     FILTER (WHERE type = 'task.completed')             AS active_ms,
         max((payload->>'switches')::numeric) FILTER (WHERE type = 'task.completed')           AS switches,
         max(payload->>'atStep') FILTER (WHERE type = 'task.abandoned')                        AS at_step,
         (count(*) FILTER (WHERE type = 'error.shown'))::int                                   AS errors,
         max(payload->>'code') FILTER (WHERE type = 'error.shown')                             AS error_code,
         max(payload->>'outcome') FILTER (WHERE type = 'request.resolved')                     AS outcome,
         max((payload->>'hours')::numeric) FILTER (WHERE type = 'request.resolved')            AS hours,
         -- A 1 to 5 rating when the app asks for one, else the yes/no answer.
         bool_or(COALESCE((payload->>'rating')::numeric >= 4, (payload->>'helpful')::boolean))
           FILTER (WHERE type = 'pulse.answered')                                              AS positive
  FROM ev
  WHERE type <> 'request.committed' AND payload->>'taskRunId' IS NOT NULL
  GROUP BY 1
)
SELECT run_id, task, person_id, source_id, is_test, started_at, completed, abandoned,
       steps::float8, active_ms::float8, switches::float8, at_step, errors, error_code,
       outcome, hours::float8, positive
FROM runs
WHERE task IS NOT NULL AND started_at IS NOT NULL
UNION ALL
-- An approval is one tap on a request that already exists, so it has no
-- task run: each committed decision counts as one, with how long it waited.
SELECT 'approval:' || id::text, 'approve_request', person_id, source_id, is_test, event_time, true, false,
       NULL, NULL, NULL, NULL, 0, NULL, 'done', ((payload->>'msToDecide')::numeric / 3600000)::float8, NULL
FROM ev WHERE type = 'request.committed' AND payload->>'taskRunId' IS NULL;

CREATE UNIQUE INDEX ex_instances_run ON ex_instances (run_id);
CREATE INDEX ex_instances_time ON ex_instances (started_at);
