# smart-trading-tracker

Smart Money трейдинг-бот на Solana: по истории транзакций выявляет девов и
связанные с ними инсайдерские кластеры, ведёт по ним досье, следит за их
адресами и входит в токены, которые они запускают.

Полное ТЗ — в проекте («ТЗ Smart Money трейдинг-бот на Solana»).
Разделы ТЗ упоминаются в комментариях к коду, чтобы не приходилось угадывать,
почему сделано именно так.

## Принцип, от которого зависит всё остальное

Мы торгуем против стороны, которая знает больше нас. Прибыль берётся не из
того, что мы вошли, а из того, что **вышли раньше, чем вышел кластер**.
Поэтому `median_dev_exit_multiple` и `median_time_to_peak_sec` — входные
параметры правил выхода, а не справочные поля, и кластер без предсказуемого
сценария выхода в активный список не попадает, каким бы прибыльным он ни был.

## Бесплатный контур

Проект собран так, чтобы весь офлайн-контур (этапы 0–4) работал без единого
платного ключа: публичный RPC, polling-стрим, локальный Postgres в Docker.
Платные модули (Helius gRPC, staked RPC, Jito) подключаются сменой значений
в `.env` — код, который их использует, знает только интерфейсы из
`packages/providers/src/types.ts`.

| Контур | Бесплатно | Платно |
| --- | --- | --- |
| RPC | публичный узел, `RPC_PROVIDER=free` | Helius, `RPC_PROVIDER=helius` |
| Стрим | polling `getBlock`, `STREAM_PROVIDER=polling` | Yellowstone gRPC, `STREAM_PROVIDER=yellowstone` |
| История | Dune free tier + CSV | Dune API / собственный бэкфилл |
| Исполнение | — | Jito bundle + staked RPC |

Ограничение честно: бесплатный polling-стрим отстаёт на сотни миллисекунд.
Для индексера (важна полнота) это нормально, для live-трекера (бюджет 300 мс,
раздел 7 ТЗ) — нет. Live без платного gRPC-стрима смысла не имеет.

## Структура

```
packages/core        доменные типы, деньги в целых числах, union-find кластеризация
packages/config      конфиг из .env: режимы, риск-лимиты, правила выхода
packages/db          схема БД раздела 3, миграции и репозитории
packages/decoders    общая библиотека парсинга инструкций (индексер + трекер)
packages/providers   граница платного и бесплатного: RpcProvider, TxStream
packages/queue       BullMQ: очередь входов и отдельная очередь выходов
packages/strategy    правила выхода — один код для live и бэктеста
packages/risk        лимиты раздела 9 и kill-switch
packages/wallet      ed25519 и подпись транзакций без внешних зависимостей
packages/metrics     Prometheus
packages/alerts      Telegram: алерты и команды /stop, /close_all, /status

services/indexer     сервис 1: стрим, бэкфилл, роли, миграции
services/clusterer   сервис 2: рёбра и пересборка кластеров, ежедневный джоб
services/scorer      сервис 3: досье и активный список, ежедневный джоб
services/tracker     сервис 4: сигналы launch и entry, горячий путь выхода
services/executor    сервис 5: единственный процесс с приватным ключом

apps/dashboard       внутренний дашборд (раздел 12.2), только через VPN/SSH
tools/research       этап 0: анализ выгрузок Dune
tools/backtest       этап 4: бэктест с разделением периодов A и B
research/dune        SQL-запросы этапа 0
infra/               Prometheus, Grafana, Dockerfile-ы
```

Подробнее: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md),
[docs/RUNBOOK.md](docs/RUNBOOK.md), [docs/ROADMAP.md](docs/ROADMAP.md).

## Запуск

Полный стек одной командой из корня — сборка, инфраструктура, миграции
и все четыре процесса вместе:

```bash
corepack enable pnpm
pnpm install
cp .env.example .env          # TRADING_MODE=dry-run по умолчанию

pnpm start                    # индексер, трекер, исполнитель, дашборд
```

`pnpm start` поднимает Postgres, Redis, Prometheus и Grafana через
docker compose, ждёт их готовности, накатывает миграции и запускает
сервисы в одном окне с цветными префиксами. Ctrl+C останавливает все
четыре сразу, контейнеры остаются жить — их гасит `pnpm stop`.

`pnpm dev` — то же самое, но сервисы под tsx watch, без предварительной
сборки.

Остальные команды:

```bash
pnpm jobs:daily               # кластеризация + скоринг, ежедневные джобы
pnpm research -- report       # этап 0: отчёт по выгрузкам Dune
pnpm backtest -- --a=… --b=…  # этап 4
pnpm test                     # юнит-тесты
pnpm infra:logs               # логи контейнеров
```

Дашборд на http://localhost:3100, Grafana на http://localhost:3001
(admin/stt). Порядок этапов и переход в live — в
[docs/RUNBOOK.md](docs/RUNBOOK.md).

## Безопасность

`TRADING_MODE` по умолчанию `dry-run`. Режим `live` не стартует без
`TRADING_KEYPAIR_PATH` и включается только вручную после выполнения критериев
раздела 10 ТЗ. Приватный ключ не хранится в репозитории, конфиге и логах;
`.gitignore` перекрывает `*.key`, `keypair*.json`, `wallet*.json`, `.env`.
