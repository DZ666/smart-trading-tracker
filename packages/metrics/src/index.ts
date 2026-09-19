import { createServer, type Server } from "node:http";
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

/**
 * Раздел 9 ТЗ, наблюдаемость. Набор метрик ровно тот, по которому
 * строятся панели Grafana раздела 12.1 и срабатывает авто-kill-switch.
 */
export const registry = new Registry();
collectDefaultMetrics({ register: registry });

const reg = { registers: [registry] };

export const streamLagSlots = new Gauge({
  name: "stt_stream_lag_slots", help: "Отставание стрима от головы цепи в слотах",
  labelNames: ["service"] as const, ...reg,
});

export const streamLagSeconds = new Gauge({
  name: "stt_stream_lag_seconds", help: "Отставание стрима в секундах",
  labelNames: ["service"] as const, ...reg,
});

export const indexerRowsTotal = new Counter({
  name: "stt_indexer_rows_total", help: "Записано строк",
  labelNames: ["table"] as const, ...reg,
});

export const gapQueueSize = new Gauge({
  name: "stt_gap_queue_size", help: "Размер очереди разрывов слотов", ...reg,
});

export const signalLatency = new Histogram({
  name: "stt_signal_latency_ms",
  help: "От транзакции кластера до постановки задачи в очередь (бюджет 300 мс)",
  labelNames: ["kind"] as const,
  buckets: [10, 25, 50, 100, 150, 200, 300, 500, 1000, 2000, 5000],
  ...reg,
});

export const signalsTotal = new Counter({
  name: "stt_signals_total", help: "Сигналы, включая отфильтрованные",
  labelNames: ["kind", "acted", "reason"] as const, ...reg,
});

export const executionsTotal = new Counter({
  name: "stt_executions_total", help: "Исполнения",
  labelNames: ["kind", "status"] as const, ...reg,
});

export const slippageBps = new Histogram({
  name: "stt_slippage_bps", help: "Фактическое проскальзывание против котировки",
  labelNames: ["kind"] as const,
  buckets: [0, 50, 100, 250, 500, 1000, 2000, 5000, 10000],
  ...reg,
});

export const openPositionsGauge = new Gauge({
  name: "stt_open_positions", help: "Открытых позиций", ...reg,
});

export const pnlDailySol = new Gauge({
  name: "stt_pnl_daily_sol", help: "PnL за текущие сутки в SOL", ...reg,
});

export const limitHitsTotal = new Counter({
  name: "stt_limit_hits_total", help: "Срабатывания риск-лимитов",
  labelNames: ["limit"] as const, ...reg,
});

export const killSwitchGauge = new Gauge({
  name: "stt_kill_switch", help: "1 — торговля остановлена", ...reg,
});

export const clusterCountGauge = new Gauge({
  name: "stt_clusters", help: "Кластеров по размерам",
  labelNames: ["bucket"] as const, ...reg,
});

/**
 * Executor по разделу 9 не слушает порты наружу, поэтому по умолчанию
 * метрики биндятся на loopback. Prometheus в том же compose до них дойдёт.
 */
export function startMetricsServer(port: number, host = "127.0.0.1"): Server {
  const server = createServer((req, res) => {
    if (req.url !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    registry
      .metrics()
      .then((body) => {
        res.writeHead(200, { "content-type": registry.contentType });
        res.end(body);
      })
      .catch((err: unknown) => {
        res.writeHead(500).end(String(err));
      });
  });
  server.listen(port, host);
  return server;
}
