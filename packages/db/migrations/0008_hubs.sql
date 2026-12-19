-- Частота адресов по всем запускам «Связей» и состояние вотчлиста.
-- Аддитивно: существующие таблицы только дополняются колонками.

-- ---------------------------------------------------------------- link_hub
-- Адрес, встречающийся во многих запусках с РАЗНЫХ корней, связан не с
-- твоими объектами, а со всеми: раздатчик, фандер ATA, вольт DEX. Порог
-- по степени внутри одного запуска такое не ловит — там степень может
-- быть маленькой. Поэтому считаем частоту глобально.
--
-- manual — ручная пометка «сервисный» из карточки узла. Она сильнее
-- любой статистики и не сбрасывается пересчётом.
CREATE TABLE IF NOT EXISTS link_hub (
  address    text    PRIMARY KEY,
  runs       integer NOT NULL DEFAULT 0,
  roots      integer NOT NULL DEFAULT 0,
  max_degree integer NOT NULL DEFAULT 0,
  manual     boolean NOT NULL DEFAULT false,
  note       text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS link_hub_runs_idx ON link_hub (roots DESC, runs DESC);

-- -------------------------------------------------------------- link_watch
-- Состояние наблюдения: остаток на момент проверки и факт движения.
-- moved взводится, когда с адреса ушли деньги после постановки на
-- вотчлист — это и есть сигнал «казна финансирует следующий запуск».
ALTER TABLE link_watch ADD COLUMN IF NOT EXISTS balance_lamports numeric(40,0);
ALTER TABLE link_watch ADD COLUMN IF NOT EXISTS base_lamports    numeric(40,0);
ALTER TABLE link_watch ADD COLUMN IF NOT EXISTS last_out_at      timestamptz;
ALTER TABLE link_watch ADD COLUMN IF NOT EXISTS last_out_to      text;
ALTER TABLE link_watch ADD COLUMN IF NOT EXISTS last_out_lamports numeric(40,0);
ALTER TABLE link_watch ADD COLUMN IF NOT EXISTS checked_at       timestamptz;
ALTER TABLE link_watch ADD COLUMN IF NOT EXISTS moved            boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS link_watch_moved_idx ON link_watch (moved) WHERE moved;
