-- Балансы кошельков: какие токены лежат на адресе прямо сейчас.
--
-- Таблица общая, а не привязанная к запуску обхода: баланс — свойство
-- адреса, а не конкретного исследования, и переспрашивать его для
-- каждого нового обхода незачем. checked_at показывает, насколько
-- данные свежие; балансы меняются, и молча выдавать вчерашние за
-- сегодняшние нельзя.

CREATE TABLE IF NOT EXISTS wallet_holdings (
  address      text PRIMARY KEY,
  sol_lamports numeric(40,0) NOT NULL DEFAULT 0,
  mint_count   integer       NOT NULL DEFAULT 0,
  -- [{mint, amount, decimals}] — только ненулевые остатки, не более 50
  items        jsonb         NOT NULL DEFAULT '[]'::jsonb,
  checked_at   timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_holdings_mints_idx
  ON wallet_holdings (mint_count DESC) WHERE mint_count > 0;
