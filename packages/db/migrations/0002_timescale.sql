-- Опционально: включается, если расширение доступно (docker-compose даёт timescaledb).
-- Без Timescale trade остаётся обычной таблицей и всё продолжает работать.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'timescaledb') THEN
    CREATE EXTENSION IF NOT EXISTS timescaledb;

    IF NOT EXISTS (
      SELECT 1 FROM timescaledb_information.hypertables
      WHERE hypertable_name = 'trade'
    ) THEN
      PERFORM create_hypertable('trade', 'block_time', chunk_time_interval => interval '1 day', migrate_data => true);
    END IF;

    -- retention 180 дней (раздел 3 ТЗ)
    PERFORM add_retention_policy('trade', drop_after => interval '180 days', if_not_exists => true);
  ELSE
    RAISE NOTICE 'timescaledb недоступен — trade остаётся обычной таблицей';
  END IF;
END
$$;
