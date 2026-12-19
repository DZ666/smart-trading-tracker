-- Отметка «этот адрес уже смотрели».
--
-- Исследование идёт долго и в несколько заходов, схемы пересекаются, и
-- без такой отметки один и тот же кошелёк открывается по третьему разу.
-- Таблица общая для всех запусков: «смотрел» — свойство человека и
-- адреса, а не конкретного обхода.

CREATE TABLE IF NOT EXISTS link_seen (
  address    text PRIMARY KEY,
  seen_count integer     NOT NULL DEFAULT 1,
  first_at   timestamptz NOT NULL DEFAULT now(),
  last_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS link_seen_last_idx ON link_seen (last_at DESC);
