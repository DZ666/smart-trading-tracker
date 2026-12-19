-- Вкладка «Связи»: ручной анализ кошельков.
-- Таблицы аддитивные, существующая схема и пайплайн не затрагиваются.
-- Сам обход пишет находки в общий transfer (идемпотентно по
-- (signature, ix_index)), а здесь хранится снимок графа конкретного
-- запуска: маршрут и порядок важнее, чем возможность перестроить.

-- ---------------------------------------------------------------- link_run
CREATE TABLE IF NOT EXISTS link_run (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  root        text        NOT NULL,
  title       text,
  status      text        NOT NULL CHECK (status IN ('running','done','failed','cancelled')),
  params      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  progress    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  error       text,
  saved       boolean     NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS link_run_created_idx ON link_run (created_at DESC);
CREATE INDEX IF NOT EXISTS link_run_saved_idx   ON link_run (saved) WHERE saved;

-- ---------------------------------------------------------------- link_node
-- kind:
--   wallet   — обычный адрес, обход продолжается
--   cex      — известная биржа: узел рисуется, ручное раскрытие бессмысленно
--   service  — роутер / fee / tip и прочая инфраструктура из EXCLUDED_SET
--   hub      — превысил порог по числу контрагентов (может быть ошибкой,
--              раскрывается вручную)
--   mixer    — след обрывается здесь
CREATE TABLE IF NOT EXISTS link_node (
  run_id      uuid   NOT NULL REFERENCES link_run(id) ON DELETE CASCADE,
  address     text   NOT NULL,
  depth       integer NOT NULL,
  kind        text   NOT NULL DEFAULT 'wallet'
                     CHECK (kind IN ('wallet','cex','service','hub','mixer')),
  label       text,
  degree      integer NOT NULL DEFAULT 0,
  in_lamports  numeric(40,0) NOT NULL DEFAULT 0,
  out_lamports numeric(40,0) NOT NULL DEFAULT 0,
  tx_count    integer NOT NULL DEFAULT 0,
  first_at    timestamptz,
  last_at     timestamptz,
  expanded    boolean NOT NULL DEFAULT false,
  stop_reason text,
  score       jsonb  NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (run_id, address)
);
CREATE INDEX IF NOT EXISTS link_node_run_idx ON link_node (run_id, depth);

-- ---------------------------------------------------------------- link_edge
-- hops > 1 — схлопнутая транзитная цепочка; via хранит промежуточные
-- адреса по порядку, чтобы развернуть её по клику без повторного обхода.
CREATE TABLE IF NOT EXISTS link_edge (
  run_id     uuid   NOT NULL REFERENCES link_run(id) ON DELETE CASCADE,
  src        text   NOT NULL,
  dst        text   NOT NULL,
  lamports   numeric(40,0) NOT NULL DEFAULT 0,
  transfers  integer NOT NULL DEFAULT 0,
  hops       integer NOT NULL DEFAULT 1,
  via        jsonb  NOT NULL DEFAULT '[]'::jsonb,
  first_at   timestamptz,
  last_at    timestamptz,
  signatures jsonb  NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (run_id, src, dst)
);
CREATE INDEX IF NOT EXISTS link_edge_run_idx ON link_edge (run_id);

-- ---------------------------------------------------------------- link_watch
CREATE TABLE IF NOT EXISTS link_watch (
  address  text PRIMARY KEY,
  label    text,
  note     text,
  run_id   uuid REFERENCES link_run(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);
