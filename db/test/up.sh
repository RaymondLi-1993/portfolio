#!/usr/bin/env bash
# Start the test database and give it our real schema. Run from the repo root: npm run test:db:up
#   1. Start Postgres 17 (compose.test.yaml) and wait until it accepts connections.
#   2. bootstrap.sql: the Supabase-only pieces the migrations expect.
#   3. Every migration in db/migrations, with dbmate, exactly as on Supabase.
# The container keeps its data in memory: `npm run test:db:down` (or a restart) wipes it.
set -euo pipefail

TEST_DATABASE_URL="postgres://postgres:postgres@localhost:54329/portfolio_test?sslmode=disable"

docker compose -f compose.test.yaml up -d --wait

docker compose -f compose.test.yaml exec -T test-db \
  psql -U postgres -d portfolio_test -v ON_ERROR_STOP=1 -q < db/test/bootstrap.sql

npx dbmate --url "$TEST_DATABASE_URL" --migrations-dir db/migrations --no-dump-schema up
