// db/schema.js
// App tables. Better Auth creates its own (user, session, account, verification)
// first; these reference "user"(id). Every statement is idempotent, so this runs
// on every start.
const APP_SCHEMA = `
CREATE TABLE IF NOT EXISTS game_record (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT NOT NULL,
  num_players INT NOT NULL,
  options     JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per player per finished round (bots and guests without an account too).
CREATE TABLE IF NOT EXISTS round_result (
  id          BIGSERIAL PRIMARY KEY,
  game_id     BIGINT NOT NULL REFERENCES game_record(id) ON DELETE CASCADE,
  round       INT NOT NULL,
  user_id     TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  player_name TEXT NOT NULL,
  is_bot      BOOLEAN NOT NULL DEFAULT false,
  bot_level   TEXT,
  position    INT NOT NULL,
  title       TEXT NOT NULL,
  points      INT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- XP earned in the round and how (see models/xp.js). Added after launch, hence ALTER.
ALTER TABLE round_result ADD COLUMN IF NOT EXISTS xp INT NOT NULL DEFAULT 0;
ALTER TABLE round_result ADD COLUMN IF NOT EXISTS xp_detail JSONB;
-- Matches (rounds / points modes): the winner, once decided.
ALTER TABLE game_record ADD COLUMN IF NOT EXISTS winner_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL;
ALTER TABLE game_record ADD COLUMN IF NOT EXISTS match_type TEXT;
CREATE INDEX IF NOT EXISTS game_record_winner_idx ON game_record (winner_user_id) WHERE winner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS round_result_created_idx ON round_result (created_at);
CREATE INDEX IF NOT EXISTS round_result_user_idx ON round_result (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS round_result_game_idx ON round_result (game_id, round);

-- Leaving mid-game: the round counts as Scum with no XP (round_result.left), and
-- one game_leave row per game left (a round in progress, or a match not yet
-- decided). Completion rate = games not left / games played.
ALTER TABLE round_result ADD COLUMN IF NOT EXISTS left_game BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS game_leave (
  game_id    BIGINT NOT NULL REFERENCES game_record(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, user_id)
);
CREATE INDEX IF NOT EXISTS game_leave_user_idx ON game_leave (user_id);

-- A friend request is a row with status 'pending'; accepting flips it to 'accepted'.
CREATE TABLE IF NOT EXISTS friendship (
  requester_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  addressee_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  status       TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (requester_id, addressee_id),
  CHECK (requester_id <> addressee_id)
);
-- Only one row per pair, whichever way round it was sent.
CREATE UNIQUE INDEX IF NOT EXISTS friendship_pair_idx
  ON friendship (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));
CREATE INDEX IF NOT EXISTS friendship_addressee_idx ON friendship (addressee_id);

-- What each player has equipped (see models/cosmetics.js).
CREATE TABLE IF NOT EXISTS user_cosmetic (
  user_id    TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  card_back  TEXT,
  felt       TEXT,
  frame      TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Weekly top 3 by XP, written once a week is over (db/weekly.js).
CREATE TABLE IF NOT EXISTS weekly_award (
  week_start TIMESTAMPTZ NOT NULL,
  user_id    TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  rank       INT NOT NULL,
  xp         INT NOT NULL,
  PRIMARY KEY (week_start, user_id)
);
CREATE INDEX IF NOT EXISTS weekly_award_user_idx ON weekly_award (user_id);
-- Weeks already settled, so each is only awarded once.
CREATE TABLE IF NOT EXISTS weekly_settled (
  week_start TIMESTAMPTZ PRIMARY KEY
);
`;

async function migrate(pool, authOptions) {
  const { getMigrations } = require("better-auth/db/migration");
  const { runMigrations } = await getMigrations(authOptions);
  await runMigrations();
  await pool.query(APP_SCHEMA);
}

module.exports = { migrate, APP_SCHEMA };
