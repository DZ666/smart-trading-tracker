-- Раздел 3 ТЗ. Postgres — единственный источник правды.
-- Цена нигде не в USD, суммы в лампортах (numeric(40,0) == bigint без переполнения),
-- никаких float в денежных полях.

CREATE TABLE IF NOT EXISTS schema_migration (
  name        text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- token
CREATE TABLE IF NOT EXISTS token (
  mint                    text PRIMARY KEY,
  created_slot            bigint      NOT NULL,
  created_at              timestamptz NOT NULL,
  creator                 text        NOT NULL,
  launchpad               text        NOT NULL,
  symbol                  text,
  name                    text,
  migrated_at             timestamptz,
  migrated_to             text,
  initial_liquidity_sol   numeric(40,0) NOT NULL DEFAULT 0,
  mint_authority_revoked  boolean,
  freeze_authority_revoked boolean
);
CREATE INDEX IF NOT EXISTS token_created_slot_idx ON token (created_slot);
CREATE INDEX IF NOT EXISTS token_creator_idx      ON token (creator);
CREATE INDEX IF NOT EXISTS token_migrated_idx     ON token (migrated_at) WHERE migrated_at IS NOT NULL;

-- ---------------------------------------------------------------- wallet
CREATE TABLE IF NOT EXISTS wallet (
  address          text PRIMARY KEY,
  first_seen_slot  bigint NOT NULL,
  funded_by        text,
  funded_at        timestamptz,
  label            text,
  is_excluded      boolean NOT NULL DEFAULT false,
  counterparties   integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS wallet_funded_by_idx ON wallet (funded_by) WHERE funded_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS wallet_excluded_idx  ON wallet (is_excluded) WHERE is_excluded;

-- ---------------------------------------------------------------- trade
-- Растёт на миллионы строк в сутки. Гипертаблица по block_time, retention 180 дней
-- включается в 0002_timescale.sql (опционально — без Timescale это обычная таблица).
CREATE TABLE IF NOT EXISTS trade (
  signature     text          NOT NULL,
  ix_index      smallint      NOT NULL,
  mint          text          NOT NULL,
  wallet        text          NOT NULL,
  side          text          NOT NULL CHECK (side IN ('buy','sell')),
  sol_amount    numeric(40,0) NOT NULL,
  token_amount  numeric(40,0) NOT NULL,
  price_sol     numeric(60,0) NOT NULL,
  slot          bigint        NOT NULL,
  block_time    timestamptz   NOT NULL,
  venue         text          NOT NULL,
  priority_fee  numeric(40,0) NOT NULL DEFAULT 0,
  jito_tip      numeric(40,0) NOT NULL DEFAULT 0,
  PRIMARY KEY (signature, ix_index, block_time)
);
CREATE INDEX IF NOT EXISTS trade_wallet_time_idx ON trade (wallet, block_time DESC);
CREATE INDEX IF NOT EXISTS trade_mint_slot_idx   ON trade (mint, slot);

-- ---------------------------------------------------------------- transfer
CREATE TABLE IF NOT EXISTS transfer (
  signature  text          NOT NULL,
  ix_index   smallint      NOT NULL,
  src        text          NOT NULL,
  dst        text          NOT NULL,
  mint       text          NOT NULL DEFAULT 'native',
  amount     numeric(40,0) NOT NULL,
  slot       bigint        NOT NULL,
  block_time timestamptz   NOT NULL,
  PRIMARY KEY (signature, ix_index)
);
CREATE INDEX IF NOT EXISTS transfer_src_dst_idx ON transfer (src, dst);
CREATE INDEX IF NOT EXISTS transfer_dst_idx     ON transfer (dst);

-- ---------------------------------------------------------------- token_role
CREATE TABLE IF NOT EXISTS token_role (
  mint        text NOT NULL REFERENCES token(mint) ON DELETE CASCADE,
  wallet      text NOT NULL,
  role        text NOT NULL CHECK (role IN ('dev','bundler','sniper','organic')),
  entry_slot  bigint NOT NULL,
  supply_pct  numeric(10,8) NOT NULL DEFAULT 0,
  PRIMARY KEY (mint, wallet)
);
CREATE INDEX IF NOT EXISTS token_role_mint_idx   ON token_role (mint);
CREATE INDEX IF NOT EXISTS token_role_wallet_idx ON token_role (wallet, role);

-- ---------------------------------------------------------------- wallet_edge
CREATE TABLE IF NOT EXISTS wallet_edge (
  src            text NOT NULL,
  dst            text NOT NULL,
  type           text NOT NULL CHECK (type IN ('funding','cex_deposit','co_entry','fingerprint')),
  weight         double precision NOT NULL,
  evidence_count integer NOT NULL DEFAULT 1,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (src, dst, type)
);
CREATE INDEX IF NOT EXISTS wallet_edge_src_weight_idx ON wallet_edge (src, weight DESC);
CREATE INDEX IF NOT EXISTS wallet_edge_dst_idx        ON wallet_edge (dst);

-- ---------------------------------------------------------------- cluster
-- Старые версии не удаляем: они нужны, чтобы бэктест не заглядывал вперёд (раздел 10).
CREATE TABLE IF NOT EXISTS cluster (
  id           text PRIMARY KEY,
  member_count integer NOT NULL,
  first_seen   timestamptz,
  last_active  timestamptz,
  computed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cluster_last_active_idx ON cluster (last_active DESC);

CREATE TABLE IF NOT EXISTS cluster_member (
  cluster_id text NOT NULL REFERENCES cluster(id) ON DELETE CASCADE,
  wallet     text NOT NULL,
  joined_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cluster_id, wallet)
);
CREATE INDEX IF NOT EXISTS cluster_member_wallet_idx ON cluster_member (wallet);

-- ---------------------------------------------------------------- cluster_score
CREATE TABLE IF NOT EXISTS cluster_score (
  cluster_id               text NOT NULL,
  computed_at              timestamptz NOT NULL,
  realized_pnl_sol         numeric(40,0) NOT NULL DEFAULT 0,
  median_roi               double precision NOT NULL DEFAULT 0,
  win_rate                 double precision NOT NULL DEFAULT 0,
  trade_count              integer NOT NULL DEFAULT 0,
  median_hold_sec          integer NOT NULL DEFAULT 0,
  size_weighted_roi        double precision NOT NULL DEFAULT 0,
  launch_count             integer NOT NULL DEFAULT 0,
  early_entry_count        integer NOT NULL DEFAULT 0,
  migration_rate           double precision NOT NULL DEFAULT 0,
  median_peak_multiple     double precision NOT NULL DEFAULT 0,
  median_time_to_peak_sec  integer NOT NULL DEFAULT 0,
  median_dev_exit_multiple double precision NOT NULL DEFAULT 0,
  dev_holds_after_migration double precision NOT NULL DEFAULT 0,
  bundle_supply_pct        double precision NOT NULL DEFAULT 0,
  rug_rate                 double precision NOT NULL DEFAULT 0,
  last_launch_at           timestamptz,
  rank                     integer,
  is_active                boolean NOT NULL DEFAULT false,
  reject_reason            text,
  PRIMARY KEY (cluster_id, computed_at)
);
CREATE INDEX IF NOT EXISTS cluster_score_active_rank_idx ON cluster_score (is_active, rank) WHERE is_active;
CREATE INDEX IF NOT EXISTS cluster_score_computed_idx    ON cluster_score (computed_at DESC);

-- ---------------------------------------------------------------- signal
-- Отфильтрованные сигналы тоже пишем (acted=false + причина) — раздел 7.
CREATE TABLE IF NOT EXISTS signal (
  id               bigserial PRIMARY KEY,
  cluster_id       text NOT NULL,
  mint             text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('launch','entry')),
  source_signature text NOT NULL,
  source_slot      bigint NOT NULL,
  detected_at      timestamptz NOT NULL DEFAULT now(),
  latency_ms       integer NOT NULL DEFAULT 0,
  acted            boolean NOT NULL DEFAULT false,
  reject_reason    text,
  wallets_in_window integer NOT NULL DEFAULT 1,
  clusters_in_mint  integer NOT NULL DEFAULT 1,
  bundle_supply_pct double precision
);
CREATE INDEX IF NOT EXISTS signal_detected_idx ON signal (detected_at DESC);
CREATE INDEX IF NOT EXISTS signal_mint_idx     ON signal (mint);
CREATE UNIQUE INDEX IF NOT EXISTS signal_dedup_idx ON signal (cluster_id, mint, kind, source_signature);

-- ---------------------------------------------------------------- position / execution
CREATE TABLE IF NOT EXISTS position (
  id               bigserial PRIMARY KEY,
  mint             text NOT NULL,
  signal_id        bigint REFERENCES signal(id),
  cluster_id       text,
  mode             text NOT NULL CHECK (mode IN ('dry-run','paper','live')),
  state            text NOT NULL CHECK (state IN ('pending','open','closing','closed','failed')),
  entry_price      numeric(60,0),
  entry_sol        numeric(40,0) NOT NULL DEFAULT 0,
  token_amount     numeric(40,0) NOT NULL DEFAULT 0,
  peak_price       numeric(60,0),
  realized_pnl_sol numeric(40,0) NOT NULL DEFAULT 0,
  opened_at        timestamptz,
  closed_at        timestamptz,
  close_reason     text
);
CREATE INDEX IF NOT EXISTS position_state_mint_idx ON position (state, mint);
CREATE UNIQUE INDEX IF NOT EXISTS position_open_one_per_mint_idx
  ON position (mint) WHERE state IN ('pending','open','closing');

CREATE TABLE IF NOT EXISTS execution (
  id             bigserial PRIMARY KEY,
  position_id    bigint NOT NULL REFERENCES position(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('buy','sell')),
  attempt        smallint NOT NULL DEFAULT 1,
  signature      text,
  requested_sol  numeric(40,0) NOT NULL DEFAULT 0,
  filled_sol     numeric(40,0) NOT NULL DEFAULT 0,
  token_amount   numeric(40,0) NOT NULL DEFAULT 0,
  slippage_bps   integer,
  fee_sol        numeric(40,0) NOT NULL DEFAULT 0,
  status         text NOT NULL CHECK (status IN ('pending','confirmed','failed','skipped')),
  error          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  confirmed_at   timestamptz
);
CREATE INDEX IF NOT EXISTS execution_position_idx ON execution (position_id);
-- Идемпотентность по (position_id, kind, attempt): повторная задача не купит дважды.
CREATE UNIQUE INDEX IF NOT EXISTS execution_idem_idx ON execution (position_id, kind, attempt);

-- ---------------------------------------------------------------- курсор индексера
CREATE TABLE IF NOT EXISTS indexer_cursor (
  name            text PRIMARY KEY,
  last_slot       bigint NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Детектор разрывов: пропущенные слоты в очередь бэкфилла.
CREATE TABLE IF NOT EXISTS slot_gap (
  slot        bigint PRIMARY KEY,
  detected_at timestamptz NOT NULL DEFAULT now(),
  filled_at   timestamptz,
  attempts    smallint NOT NULL DEFAULT 0,
  error       text
);
CREATE INDEX IF NOT EXISTS slot_gap_pending_idx ON slot_gap (slot) WHERE filled_at IS NULL;
