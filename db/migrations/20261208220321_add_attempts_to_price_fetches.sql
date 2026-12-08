-- migrate:up

-- Lets the daily job tell "not reached yet" apart from "keeps failing".
-- "Given up for today" = last_attempted_at is today AND attempts >= the run's max
-- (first run --max-attempts 3, backup run 6). Calculated in the job, never stored.
-- Success resets attempts to 0 inside the card's transaction;
-- a failure is recorded OUTSIDE it (after the rollback), so it isn't undone.
alter table price_fetches
  add column attempts          integer not null default 0
                                 check (attempts >= 0),    -- failed tries since the last success, today
  add column last_attempted_at timestamptz,                 -- when we last TRIED, success or failure
  -- A failed try always records when it happened.
  add constraint price_fetches_attempts_have_time
    check (attempts = 0 or last_attempted_at is not null);


-- migrate:down

alter table price_fetches
  drop constraint price_fetches_attempts_have_time,
  drop column last_attempted_at,
  drop column attempts;
