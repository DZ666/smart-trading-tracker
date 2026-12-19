-- Чистка мусора, накопленного старым детектом создания токенов.
--
-- 1) LP-минты пулов, записанные как «запуски». Определяются по
--    launchpad: если он указывает на AMM, токен был создан в транзакции
--    создания пула, а не на лаунчпаде.
-- 2) Ложные миграции у токенов с неизвестной площадкой создания.
--
-- Запускать один раз после обновления кода. Идемпотентно.

BEGIN;

-- что удалим (посмотреть перед коммитом)
SELECT launchpad, count(*) AS tokens, count(DISTINCT creator) AS creators
  FROM token
 WHERE launchpad IN ('pumpswap','raydium_amm','raydium_clmm','meteora_dlmm','meteora_damm')
 GROUP BY launchpad
 ORDER BY tokens DESC;

-- token_role уходит каскадом (ON DELETE CASCADE)
DELETE FROM token
 WHERE launchpad IN ('pumpswap','raydium_amm','raydium_clmm','meteora_dlmm','meteora_damm');

-- минт, записанный создателем самого себя
DELETE FROM token WHERE creator = mint;

-- миграцию нельзя определить, если неизвестна площадка создания
UPDATE token
   SET migrated_at = NULL, migrated_to = NULL
 WHERE launchpad = 'unknown'
   AND migrated_at IS NOT NULL;

COMMIT;
