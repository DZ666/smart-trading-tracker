-- Сводка переводов по кластеру.
--
-- Экран «Потоки денег» открывался списком кластеров, у которых вообще
-- есть переводы. Считался он на каждое открытие страницы и выглядел так:
--
--   JOIN cluster_member ... LEFT JOIN transfer ON (src = wallet OR dst = wallet)
--   GROUP BY cluster ... ORDER BY SUM(amount) DESC LIMIT 60
--
-- То есть полная агрегация всей таблицы переводов по всем кластерам ради
-- шестидесяти строк. На 80 тысячах кластеров и 300 тысячах переводов это
-- четыре секунды, и время растёт линейно с обеими таблицами.
--
-- Цифра здесь — та же самая производная величина, что кластеры и досье:
-- её место в ночном пересчёте, а не в обработчике запроса. Таблица
-- заполняется в конце кластеризации, экран читает её одним индексным
-- чтением.
CREATE TABLE IF NOT EXISTS cluster_flow (
  cluster_id  text PRIMARY KEY REFERENCES cluster (id) ON DELETE CASCADE,
  transfers   bigint        NOT NULL,
  sol         numeric(40,0) NOT NULL,
  computed_at timestamptz   NOT NULL DEFAULT now()
);

-- Единственный способ, которым экран читает эту таблицу: топ по объёму.
CREATE INDEX IF NOT EXISTS cluster_flow_sol_idx ON cluster_flow (sol DESC);
