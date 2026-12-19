-- Уведомления по адресам, прошедшим ручной аудит на вкладке «Связи».
-- Аддитивно: существующие таблицы и сервисы не затрагиваются.

-- ------------------------------------------------------------ link_subject
-- Объект наблюдения. Роль определяет, какие события вообще имеют смысл:
-- у создателя — запуск токена, у казны — уход денег, у минта — миграция
-- и продажи создателем.
--
-- events — настройки на конкретный объект, а не глобальные: у одной
-- казны крупным считается уход 50 SOL, у другой 0.5, и общий порог
-- гарантированно врёт для обеих.
CREATE TABLE IF NOT EXISTS link_subject (
  address    text PRIMARY KEY,
  role       text NOT NULL CHECK (role IN ('creator','treasury','mint')),
  label      text,
  events     jsonb NOT NULL DEFAULT '{}'::jsonb,
  active     boolean NOT NULL DEFAULT true,
  -- Подпись, на которой остановился прошлый опрос: следующий идёт
  -- только по свежему, а не перечитывает историю заново.
  cursor_sig text,
  checked_at timestamptz,
  added_at   timestamptz NOT NULL DEFAULT now(),
  run_id     uuid REFERENCES link_run(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS link_subject_active_idx ON link_subject (active) WHERE active;

-- -------------------------------------------------------------- link_alert
-- kind:
--   new_mint     — отслеживаемый создатель выпустил токен
--   outflow      — с отслеживаемой казны ушла сумма выше порога
--   migration    — отслеживаемый токен ушёл с лаунчпада на AMM
--   creator_sell — создатель продаёт свой токен
CREATE TABLE IF NOT EXISTS link_alert (
  id          bigserial PRIMARY KEY,
  address     text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('new_mint','outflow','migration','creator_sell')),
  mint        text,
  counterpart text,
  lamports    numeric(40,0),
  signature   text,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  happened_at timestamptz,
  detected_at timestamptz NOT NULL DEFAULT now(),
  seen        boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS link_alert_fresh_idx ON link_alert (detected_at DESC);
CREATE INDEX IF NOT EXISTS link_alert_unseen_idx ON link_alert (seen) WHERE NOT seen;

-- Один и тот же факт не должен приходить дважды при повторном опросе.
-- Подпись может быть пустой (миграция берётся из token), поэтому в
-- ключе участвует COALESCE по минту.
CREATE UNIQUE INDEX IF NOT EXISTS link_alert_dedup_idx
  ON link_alert (address, kind, COALESCE(signature, ''), COALESCE(mint, ''));
