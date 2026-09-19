# Короткие команды под этапы раздела 13 ТЗ.
.PHONY: help infra migrate research cluster score backtest indexer tracker executor dashboard test check

help:
	@grep -E '^[a-z-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-12s %s\n", $$1, $$2}'

infra:     ## Поднять Postgres, Redis, Prometheus, Grafana
	docker compose up -d

migrate:   ## Применить миграции БД
	pnpm db:migrate

research:  ## Этап 0: отчёт по выгрузкам Dune
	pnpm --filter @stt/research start report

cluster:   ## Этап 2: пересобрать кластеры
	pnpm --filter @stt/clusterer start -- --days=1

score:     ## Этап 3: пересчитать досье и активный список
	pnpm --filter @stt/scorer start

backtest:  ## Этап 4: бэктест с разделением периодов A и B
	pnpm --filter @stt/backtest start -- --a=$(A) --b=$(B) --sweep

indexer:   ## Этап 1: запустить индексер
	pnpm --filter @stt/indexer start

tracker:   ## Этап 5: запустить live-трекер
	pnpm --filter @stt/tracker start

executor:  ## Этапы 6-7: запустить исполнитель (режим берётся из .env)
	pnpm --filter @stt/executor start

dashboard: ## Внутренний дашборд на localhost:3100
	pnpm --filter @stt/dashboard dev

test:      ## Юнит-тесты всех пакетов
	pnpm -r test

check:     ## Сборка и типы
	pnpm -r build && pnpm -r typecheck
