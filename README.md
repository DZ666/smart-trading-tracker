# smart-trading-tracker

Smart Money трейдинг-бот на Solana: по истории транзакций выявляет девов и
связанные с ними инсайдерские кластеры, ведёт по ним досье, следит за их
адресами и входит в токены, которые они запускают.

Полное ТЗ — в проекте («ТЗ Smart Money трейдинг-бот на Solana»).
Разделы ТЗ упоминаются в комментариях к коду, чтобы не приходилось угадывать,
почему сделано именно так.

## Installation and setup

### Requirements

- Node.js 22 or newer (see `.nvmrc`)
- pnpm 9 (`corepack enable pnpm`)
- Docker with Compose v2; on Windows and macOS, start Docker Desktop first

### 1. Install

```bash
git clone https://github.com/DZ666/smart-trading-tracker.git
cd smart-trading-tracker
corepack enable pnpm
pnpm install
```

### 2. Configure

```bash
cp .env.example .env
```

The defaults work without any paid keys. The settings you are most likely to
change:

| Variable | Default | Purpose |
| --- | --- | --- |
| `TRADING_MODE` | `dry-run` | `dry-run`, `paper` or `live`. Keep `dry-run` unless you know exactly what you are doing. |
| `RPC_HTTP_URL` | public Solana node | Full RPC endpoint URL. The Links page uses only this variable. |
| `RPC_PROVIDER`, `HELIUS_API_KEY` | `free`, empty | Set `helius` and a key to run the backend services on Helius. |
| `RPC_MAX_RPS` | `2` | Request rate ceiling. Match it to your RPC plan. |
| `DATABASE_URL`, `REDIS_URL` | local Docker | Must match `POSTGRES_PORT` and `REDIS_PORT`. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | empty | Optional alerts. |

`HELIUS_API_KEY` does not affect the Links page. To use Helius there, put the
full endpoint into `RPC_HTTP_URL`:

```dotenv
RPC_HTTP_URL=https://mainnet.helius-rpc.com/?api-key=YOUR_KEY
```

Never commit `.env` or wallet key files. Both are listed in `.gitignore`.

### 3a. Run the dashboard only

This is enough to explore wallet links. It needs only Postgres:

```bash
docker compose up -d --wait postgres
pnpm build
pnpm db:migrate
pnpm --filter @stt/dashboard exec next dev -H 127.0.0.1 -p 3100
```

Open http://127.0.0.1:3100/links, paste a Solana wallet address and start with
the quick analysis («Быстрый разбор»). The full traversal («Полный обход»)
makes far more RPC requests.

The other pages stay empty until the indexer has collected data.

### 3b. Run the full stack

```bash
pnpm start
```

This builds the project, starts Postgres, Redis, Prometheus and Grafana,
applies the migrations, then runs the indexer, tracker, executor and dashboard.
Press Ctrl+C to stop the services and run `pnpm stop` to stop the containers.

Once the indexer has collected some data, build the clusters and scores:

```bash
pnpm jobs:daily
```

| Service | URL |
| --- | --- |
| Dashboard | http://localhost:3100 |
| Grafana | http://localhost:3001 (`admin` / `stt`) |
| Prometheus | http://localhost:9090 |

The dashboard has no authentication, and the database and Grafana use default
passwords. Do not expose these ports to the internet.

### Troubleshooting

- **Cannot connect to Docker**: start Docker Desktop and wait until
  `docker version` prints a `Server` section.
- **`port is already allocated`**: change the matching `*_PORT` in `.env`. If
  you change the Postgres or Redis port, update `DATABASE_URL` or `REDIS_URL`
  too.
- **Frequent HTTP 429 responses**: lower `RPC_MAX_RPS` or use your own RPC
  endpoint.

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
