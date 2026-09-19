# Обёртка над npm-скриптами для тех, кто привык к make.
# На Windows make обычно нет — используй pnpm-команды напрямую,
# они те же самые (см. README).
.PHONY: help start dev stop infra migrate jobs research backtest test check

help:
	@grep -E '^[a-z-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-10s %s\n", $$1, $$2}'

start:    ## Полный стек: сборка, инфраструктура, миграции, все сервисы
	pnpm start

dev:      ## То же под tsx watch
	pnpm dev

stop:     ## Остановить контейнеры
	pnpm stop

infra:    ## Только Postgres, Redis, Prometheus, Grafana
	pnpm infra:up

migrate:  ## Применить миграции
	pnpm db:migrate

jobs:     ## Кластеризация + скоринг
	pnpm jobs:daily

research: ## Этап 0: отчёт по выгрузкам Dune
	pnpm research -- report

backtest: ## Этап 4: pnpm backtest -- --a=… --b=… --sweep
	pnpm backtest -- --a=$(A) --b=$(B) --sweep

test:     ## Юнит-тесты
	pnpm test

check:    ## Сборка и типы
	pnpm build && pnpm typecheck
