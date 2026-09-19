-- Воркер разметки ролей (раздел 4 ТЗ) отбирал токены по отсутствию строк
-- в token_role. Если у токена ещё нет ни одной сделки в индексе, вставлять
-- нечего, строк не появляется — и токен попадает в выборку снова и снова,
-- вечно, без паузы.
--
-- Отметка о том, что роли СЧИТАЛИ, обязана жить отдельно от того, что
-- роли НАШЛИСЬ: это разные факты.
ALTER TABLE token ADD COLUMN IF NOT EXISTS roles_computed_at timestamptz;

CREATE INDEX IF NOT EXISTS token_roles_pending_idx
  ON token (created_slot) WHERE roles_computed_at IS NULL;

-- Уже размеченные токены отмечаем задним числом, чтобы воркер не пошёл
-- по второму кругу после обновления.
UPDATE token t SET roles_computed_at = now()
 WHERE roles_computed_at IS NULL
   AND EXISTS (SELECT 1 FROM token_role r WHERE r.mint = t.mint);
