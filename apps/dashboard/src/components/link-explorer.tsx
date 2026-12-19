"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KIND_LABEL, LinkGraph, short, type GraphView, type LinkEdge, type LinkNode } from "./link-graph";
import type { ShapedEdge } from "@/lib/links/shape";
import { summarize, shortAddr, type Summary } from "@/lib/links/summary";
import { buildAddressList, buildReport } from "@/lib/links/report";

/** Вкладка «Связи»: ручной анализ кошельков. */

const LAMPORTS = 1e9;
const solFmt = (v: string): string => {
  const n = Number(v) / LAMPORTS;
  return n >= 1 ? n.toFixed(3) : n.toFixed(5);
};

interface ScoreTerm { id: string; label: string; value: number; weight: number; detail: string }
interface ScoreBlock { total: number | null; terms: ScoreTerm[]; insufficient: boolean; reason: string | null }
interface NodeScore { address: string; ownership: ScoreBlock; promise: ScoreBlock }

interface CreatedToken {
  mint: string; symbol: string | null; name: string | null;
  launchpad: string; created_at: string; migrated_at: string | null;
}
interface HoldingsInfo {
  address: string;
  sol_lamports: string;
  mint_count: number;
  items: { mint: string; amount: string; decimals: number }[];
  checked_at: string;
}

interface CreatorInfo {
  address: string; tokens: number; migrated: number;
  first_at: string | null; last_at: string | null; recent: CreatedToken[];
}

interface RunState {
  run: {
    id: string; root: string; title: string | null; status: string; saved: boolean;
    created_at?: string; params?: Record<string, unknown>;
    error: string | null; live: boolean; nodes: number; edges: number;
    progress: { processed?: number; queued?: number; transfers?: number; written?: number; depth?: number; rpcCalls?: number; rpcRequests?: number; rate?: number; coolingMs?: number;
      cached?: number; scanned?: number; rawFound?: number; mints?: number; stage?: string; skipped?: number; skipReason?: string | null; current?: string | null };
  };
  nodes: LinkNode[];
  edges: LinkEdge[];
  creators: Record<string, CreatorInfo>;
  holdings: Record<string, HoldingsInfo>;
  seen: Record<string, { address: string; seen_count: number; first_at: string; last_at: string }>;
  origin: string[];
}

interface TransferRow {
  signature: string; ix_index: number; src: string; dst: string;
  amount: string; slot: string; block_time: string;
}

export function LinkExplorer(): React.ReactElement {
  const [address, setAddress] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [hubThreshold, setHubThreshold] = useState(40);
  const [maxDepth, setMaxDepth] = useState(3);
  const [collapseTransit, setCollapseTransit] = useState(true);
  const [maxAddresses, setMaxAddresses] = useState(250);
  const [sigLimit, setSigLimit] = useState(300);
  const [showParams, setShowParams] = useState(false);

  const [runId, setRunId] = useState<string | null>(null);
  const [state, setState] = useState<RunState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<ShapedEdge | null>(null);
  const [edgeTx, setEdgeTx] = useState<TransferRow[] | null>(null);
  const [showOrigin, setShowOrigin] = useState(false);
  const [expandLevels, setExpandLevels] = useState(1);
  const [dustSol, setDustSol] = useState(0.005);
  const [maxVisible, setMaxVisible] = useState(60);
  const [bundleParallel, setBundleParallel] = useState(true);
  const [onlyCreators, setOnlyCreators] = useState(false);
  const [lanes, setLanes] = useState(true);
  const [onlyHolders, setOnlyHolders] = useState(false);
  const [valuableOnly, setValuableOnly] = useState(false);
  const [richSol, setRichSol] = useState(1);
  const [focus, setFocus] = useState(true);
  const [autoChecked, setAutoChecked] = useState<string | null>(null);
  const [checkingBalances, setCheckingBalances] = useState(false);
  const [expanding, setExpanding] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [score, setScore] = useState<NodeScore | null>(null);
  const [scoreLoading, setScoreLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [showDust, setShowDust] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [view, setView] = useState<GraphView | null>(null);
  const [addAddresses, setAddAddresses] = useState(1000);
  const [addDepth, setAddDepth] = useState(1);
  const [resuming, setResuming] = useState(false);
  const [history, setHistory] = useState<{ id: string; root: string; title: string | null; status: string; saved: boolean; nodes: number }[]>([]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadHistory = useCallback(async () => {
    const res = await fetch("/api/links/runs");
    if (res.ok) setHistory(((await res.json()) as { runs: typeof history }).runs);
  }, []);

  useEffect(() => { void loadHistory(); }, [loadHistory]);

  // Опрос прогресса. Останавливается сам, когда обход закончился:
  // держать открытый стрим ради счётчика — лишняя сложность.
  const poll = useCallback(async (id: string) => {
    const res = await fetch(`/api/links/runs/${id}`);
    if (!res.ok) {
      setError(((await res.json()) as { error?: string }).error ?? "не удалось получить результат");
      return;
    }
    const data = (await res.json()) as RunState;
    setState(data);
    if (data.run.status === "running") {
      timer.current = setTimeout(() => void poll(id), 1200);
    } else {
      void loadHistory();
    }
  }, [loadHistory]);

  useEffect(() => {
    if (!runId) return;
    void poll(runId);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [runId, poll]);

  const start = async (mode: "quick" | "full" = "full"): Promise<void> => {
    setError(null);
    setBusy(true);
    setState(null);
    setSelectedNode(null);
    setSelectedEdge(null);
    setExpandedGroups(new Set());
    try {
      const res = await fetch("/api/links/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          mode === "quick"
            // Быстрый разбор идёт со своими значениями: ручные настройки
            // здесь только помешали бы — смысл режима в том, чтобы не
            // подбирать их перед первым взглядом на схему.
            ? { address: address.trim(), mode, since: since || null, until: until || null }
            : {
                address: address.trim(),
                maxDepth, hubThreshold, collapseTransit,
                maxAddresses, sigLimitPerAddress: sigLimit,
                since: since || null, until: until || null,
              },
        ),
      });
      const data = (await res.json()) as { runId?: string; error?: string };
      if (!res.ok || !data.runId) throw new Error(data.error ?? "не удалось запустить анализ");
      setRunId(data.runId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const open = (id: string): void => {
    setRunId(id);
    setState(null);
    setSelectedNode(null);
    setSelectedEdge(null);
  };

  const patch = async (body: Record<string, unknown>, label = "patch"): Promise<void> => {
    if (!runId) return;
    setActing(label);
    try {
      await fetch(`/api/links/runs/${runId}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      await poll(runId);
    } finally {
      setActing(null);
    }
  };

  /**
   * Продолжить обход: обрыв почти всегда упирается в бюджет или глубину,
   * а не в конец связей. Заново гонять уже пройденное незачем.
   */
  const resume = async (): Promise<void> => {
    if (!runId) return;
    setResuming(true);
    setError(null);
    try {
      const res = await fetch(`/api/links/runs/${runId}/resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ addAddresses, addDepth }),
      });
      const data = (await res.json()) as { queued?: number; error?: string };
      if (!res.ok) throw new Error(data.error ?? "продолжить не удалось");
      setTimeout(() => void poll(runId), 600);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setResuming(false);
    }
  };

  const discard = async (): Promise<void> => {
    if (!runId) return;
    setActing("discard");
    await fetch(`/api/links/runs/${runId}`, { method: "DELETE" });
    setActing(null);
    setRunId(null);
    setState(null);
    void loadHistory();
  };

  const expand = async (addr: string): Promise<void> => {
    if (!runId) return;
    setExpanding(addr);
    const res = await fetch(`/api/links/runs/${runId}/expand`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: addr, levels: expandLevels }),
    });
    if (!res.ok) {
      setError(((await res.json()) as { error?: string }).error ?? "раскрыть не удалось");
      setExpanding(null);
      return;
    }
    setTimeout(() => {
      void poll(runId);
      setExpanding(null);
    }, 800);
  };

  const toggleWatch = async (addr: string, watched: boolean): Promise<void> => {
    await fetch(watched ? `/api/links/watch?address=${addr}` : "/api/links/watch", {
      method: watched ? "DELETE" : "POST",
      headers: { "content-type": "application/json" },
      ...(watched ? {} : { body: JSON.stringify({ address: addr, runId }) }),
    });
    if (runId) void poll(runId);
  };

  // Открыли карточку — значит адрес разобран. Отметка ставится
  // молча: подтверждать очевидное действие кнопкой незачем.
  useEffect(() => {
    if (!selectedNode || !runId) return;
    void fetch("/api/links/seen", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: selectedNode }),
    }).catch(() => undefined);
  }, [selectedNode, runId]);

  // Скор запрашивается на выбранный узел, а не на всю схему: считать
  // его для тысячи адресов ради одной карточки — пустая трата.
  useEffect(() => {
    if (!selectedNode || !runId) { setScore(null); return; }
    let alive = true;
    setScoreLoading(true);
    void fetch(`/api/links/runs/${runId}/score?address=${selectedNode}`)
      .then((r) => r.json())
      .then((d: { score?: NodeScore | null }) => { if (alive) setScore(d.score ?? null); })
      .catch(() => { if (alive) setScore(null); })
      .finally(() => { if (alive) setScoreLoading(false); });
    return () => { alive = false; };
  }, [selectedNode, runId]);

  // Клик по ребру — конкретные транзакции за ним.
  useEffect(() => {
    if (!selectedEdge) { setEdgeTx(null); return; }
    const e = selectedEdge;
    const target = e.hops > 1 && e.via.length > 0
      ? { src: e.source, dst: e.via[0]! }
      : { src: e.source, dst: e.target };
    void fetch(`/api/links/edge?src=${target.src}&dst=${target.dst}`)
      .then((r) => r.json())
      .then((d: { transfers?: TransferRow[] }) => setEdgeTx(d.transfers ?? []))
      .catch(() => setEdgeTx([]));
  }, [selectedEdge]);

  /**
   * Проверить, что лежит на балансах узлов схемы.
   *
   * Три запроса на адрес, поэтому только по кнопке и только по видимым
   * узлам: гонять это по всему обходу дорого и обычно не нужно — баланс
   * интересен, когда уже понятно, кто в схеме главный.
   */
  const checkBalances = async (): Promise<void> => {
    if (!state || !runId) return;
    setCheckingBalances(true);
    setError(null);
    try {
      const addresses = (view?.nodes ?? [])
        .filter((n) => n.kind === "real" && n.address)
        .map((n) => n.address!)
        .slice(0, 120);
      const res = await fetch("/api/links/holdings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ addresses }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "не удалось получить балансы");
      void poll(runId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCheckingBalances(false);
    }
  };

  // Балансы — половина ответа на вопрос «у кого деньги и токены»,
  // поэтому по завершении обхода они запрашиваются сами. Один раз на
  // запуск: повторные проверки ничего не добавят, а запросы стоят.
  useEffect(() => {
    if (!state || !runId) return;
    if (state.run.status !== "done") return;
    if (autoChecked === runId) return;
    if (Object.keys(state.holdings ?? {}).length > 0) return;
    setAutoChecked(runId);
    void checkBalances();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.run.status, runId]);

  /**
   * Копирование в буфер. Clipboard API требует защищённого контекста;
   * localhost таким считается, но если браузер всё же откажет —
   * откатываемся на приём со скрытым полем, иначе кнопка молча
   * ничего не делает.
   */
  const copy = async (text: string, label: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
    }
    setCopied(label);
    setTimeout(() => setCopied(null), 2000);
  };

  const exportReport = (): void => {
    if (!state || !summary) return;
    void copy(
      buildReport({
        root: state.run.root,
        status: state.run.status,
        createdAt: String(state.run.created_at ?? ""),
        params: (state.run.params ?? {}) as Record<string, unknown>,
        nodes: state.nodes,
        edges: state.edges,
        summary,
        creators: state.creators ?? {},
        holdings: state.holdings ?? {},
        progress: progress as Record<string, unknown>,
      }),
      "отчёт",
    );
  };

  const toggleGroup = useCallback((id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const summary: Summary | null = useMemo(
    () => (state ? summarize(state.run.root, state.nodes, state.edges) : null),
    [state],
  );

  const analyzeFrom = useCallback((addr: string) => {
    setAddress(addr);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const node = useMemo(
    () => state?.nodes.find((n) => n.address === selectedNode) ?? null,
    [state, selectedNode],
  );

  const progress = state?.run.progress ?? {};
  const running = state?.run.status === "running";

  return (
    <>
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && address.trim() && !busy) void start("quick"); }}
            placeholder="Адрес кошелька Solana"
            spellCheck={false}
            style={{
              flex: "1 1 420px", fontFamily: "var(--mono)", fontSize: 13, padding: "8px 10px",
              background: "var(--surface-0)", color: "var(--fg)", border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
            }}
          />
          <button
            onClick={() => void start("quick")}
            disabled={busy || !address.trim()}
            title="Скелет схемы: только крупные переводы, зато вглубь до конца цепочки"
          >
            {busy ? <><span className="spinner" />запуск…</> : "Быстрый разбор"}
          </button>
          <button
            onClick={() => void start("full")}
            disabled={busy || !address.trim()}
            title="Полный обход вширь: все связи, но на порядки дороже по запросам"
          >
            Полный обход
          </button>
          <button onClick={() => setShowParams((v) => !v)}>{showParams ? "скрыть параметры" : "параметры"}</button>
        </div>

        {showParams && (
          <div className="row" style={{ gap: 16, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
            <label className="mono-sm">
              с даты{" "}
              <input type="date" value={since} onChange={(e) => setSince(e.target.value)} />
            </label>
            <label className="mono-sm">
              по дату{" "}
              <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
            </label>
            <label className="mono-sm" title="Больше этого числа контрагентов — узел считается сервисным и не раскрывается">
              порог контрагентов{" "}
              <input
                type="number" min={2} max={5000} value={hubThreshold}
                onChange={(e) => setHubThreshold(Number(e.target.value))}
                style={{ width: 72 }}
              />
            </label>
            <label className="mono-sm">
              глубина автообхода{" "}
              <input
                type="number" min={1} max={12} value={maxDepth}
                onChange={(e) => setMaxDepth(Number(e.target.value))}
                style={{ width: 56 }}
              />
            </label>
            <label className="mono-sm" title="Потолок адресов на запуск. Упёршись в него, обход бросает очередь — и конечные узлы остаются нераскрытыми">
              бюджет адресов{" "}
              <input
                type="number" min={5} max={5000} step={50} value={maxAddresses}
                onChange={(e) => setMaxAddresses(Number(e.target.value))}
                style={{ width: 76 }}
              />
            </label>
            <label className="mono-sm" title="Сколько транзакций разбирать на каждом адресе">
              подписей на адрес{" "}
              <input
                type="number" min={10} max={5000} step={50} value={sigLimit}
                onChange={(e) => setSigLimit(Number(e.target.value))}
                style={{ width: 76 }}
              />
            </label>
            <label className="mono-sm">
              <input
                type="checkbox" checked={collapseTransit}
                onChange={(e) => setCollapseTransit(e.target.checked)}
              />{" "}
              схлопывать транзит
            </label>
          </div>
        )}

        <p className="mono-sm muted" style={{ marginTop: 10 }}>
          Быстрый разбор идёт по главному руслу — на каждом адресе берутся только
          самые весомые контрагенты, зато цепочка прослеживается до конца. Он отвечает
          на вопрос «куда в итоге ушли деньги» за десятки запросов. Полный обход отвечает
          на вопрос «кто вообще связан» и стоит в сотни раз дороже, поэтому запускать его
          имеет смысл, когда по скелету уже понятно, где копать.
        </p>
        <p className="mono-sm muted" style={{ marginTop: 10 }}>
          Диапазон дат пустой — вся доступная история. Порог по числу контрагентов ошибочно
          ловит активные кошельки команды, поэтому такие узлы не выбрасываются, а сворачиваются:
          их можно раскрыть вручную.
        </p>
      </div>

      {error && <div className="empty" style={{ marginBottom: 16 }}><p>{error}</p></div>}

      {runId && !state && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="loading">
            <span className="spinner" />
            загружаю снимок обхода…
          </div>
          <div className="progress-bar" />
        </div>
      )}

      {state && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div>
              <b className="mono-sm">{short(state.run.root)}</b>{" "}
              <span className="badge">{state.run.status}</span>{" "}
              {state.run.saved && <span className="badge">сохранён</span>}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button
                onClick={() => void patch({ saved: true }, "save")}
                disabled={state.run.saved || acting !== null}
              >
                {acting === "save" ? <><span className="spinner" />сохраняю…</> : "Сохранить снимок"}
              </button>
              {running && (
                <button onClick={() => void patch({ cancel: true }, "stop")} disabled={acting !== null}>
                  {acting === "stop" ? <><span className="spinner" />останавливаю…</> : "Остановить"}
                </button>
              )}
              {!running && (
                <button onClick={() => void resume()} disabled={resuming}>
                  {resuming ? <><span className="spinner" />продолжаю…</> : "Продолжить обход"}
                </button>
              )}
              <button onClick={() => void discard()} disabled={acting !== null}>
                {acting === "discard" ? <><span className="spinner" />удаляю…</> : "Отбросить"}
              </button>
              <button onClick={exportReport} title="Скопировать выжимку по схеме: итог, маршрут, конечные точки, ценные адреса">
                {copied === "отчёт" ? "скопировано ✓" : "Копировать отчёт"}
              </button>
              <button
                onClick={() => void copy(buildAddressList(state.nodes), "адреса")}
                title="Только список адресов, по одному в строке"
              >
                {copied === "адреса" ? "скопировано ✓" : "Адреса"}
              </button>
              <button onClick={() => setShowOrigin((v) => !v)}>
                {showOrigin ? "обычный вид" : "откуда пришли деньги"}
              </button>
            </div>
          </div>

          <div className="grid cols-6" style={{ marginTop: 12 }}>
            <div className="stat"><span className="label">обработано адресов</span><b className="value num">{progress.processed ?? 0}</b></div>
            <div className="stat"><span className="label">в очереди</span><b className="value num">{progress.queued ?? 0}</b></div>
            <div className="stat">
              <span className="label">найдено переводов</span>
              <b className="value num">{progress.transfers ?? 0}</b>
              <span className="hint">
                разобрано tx: {progress.scanned ?? 0}, в них переводов: {progress.rawFound ?? 0}
                {(progress.mints ?? 0) > 0 ? `, запусков токенов: ${progress.mints}` : ""}
              </span>
            </div>
            <div className="stat"><span className="label">записано в базу</span><b className="value num">{progress.written ?? 0}</b></div>
            <div className="stat"><span className="label">глубина</span><b className="value num">{progress.depth ?? 0}</b></div>
            <div className="stat">
              <span className="label">RPC-вызовов</span>
              <b className="value num">{progress.rpcCalls ?? 0}</b>
              <span className="hint">запросов: {progress.rpcRequests ?? 0}</span>
            </div>
            <div className="stat">
              <span className="label">темп</span>
              <b className="value num">{(progress.rate ?? 0).toFixed(1)}/с</b>
              <span className="hint">
                {(progress.coolingMs ?? 0) > 0
                  ? `лимит, ждём ${Math.ceil((progress.coolingMs ?? 0) / 1000)}с`
                  : "в работе"}
              </span>
            </div>
            <div className="stat">
              <span className="label">взято из базы</span>
              <b className="value num">{progress.cached ?? 0}</b>
              <span className="hint">пропущено: {progress.skipped ?? 0}</span>
            </div>
          </div>

          {running && (progress.coolingMs ?? 0) > 0 && (
            <p className="mono-sm" style={{ marginTop: 8, color: "var(--warning)" }}>
              упёрлись в лимит RPC — темп снижен до {(progress.rate ?? 0).toFixed(1)}/с,
              продолжим через {Math.ceil((progress.coolingMs ?? 0) / 1000)} с
            </p>
          )}
          {running && progress.current && (
            <p className="mono-sm muted" style={{ marginTop: 8 }}>
              <span className="spinner" style={{ marginRight: 8 }} />
              {progress.stage ?? "работа"}: {progress.current}
            </p>
          )}
          {running && <div className="progress-bar" />}
          {(progress.skipped ?? 0) > 0 && progress.skipReason && (
            <p className="mono-sm muted" style={{ marginTop: 8 }}>
              пропущено {progress.skipped} транзакций, последняя причина: {progress.skipReason}
            </p>
          )}
          {!running && summary && summary.unresolvedCount > 0 && (
            <div className="row" style={{ gap: 12, marginTop: 10, alignItems: "center", flexWrap: "wrap" }}>
              <span className="mono-sm muted">
                нераскрытых узлов: {summary.unresolvedCount} — можно копать дальше:
              </span>
              <label className="mono-sm">
                +адресов{" "}
                <input
                  type="number" min={0} max={5000} step={250} value={addAddresses}
                  onChange={(e) => setAddAddresses(Number(e.target.value))}
                  style={{ width: 76 }}
                />
              </label>
              <label className="mono-sm">
                +глубины{" "}
                <input
                  type="number" min={0} max={5} value={addDepth}
                  onChange={(e) => setAddDepth(Number(e.target.value))}
                  style={{ width: 52 }}
                />
              </label>
            </div>
          )}
          {state.run.error && <p className="mono-sm neg" style={{ marginTop: 8 }}>{state.run.error}</p>}
        </div>
      )}

      {state && (
        <div className="split">
          <div className="panel">
            <div className="row" style={{ gap: 14, marginBottom: 10, alignItems: "center" }}>
              <label className="mono-sm" title="Разложить узлы по полосам уровней вложенности: поток снизу вверх">
                <input
                  type="checkbox" checked={lanes}
                  onChange={(e) => setLanes(e.target.checked)}
                />{" "}
                разбить по уровням
              </label>
              <label className="mono-sm" title="Оставить только ценные кошельки: крупный остаток, токены на балансе, запуски. Связи между ними — через число прослоек">
                <input
                  type="checkbox" checked={valuableOnly}
                  onChange={(e) => setValuableOnly(e.target.checked)}
                />{" "}
                карта ценных
              </label>
              <label className="mono-sm" title="С какого остатка SOL кошелёк считается крупным">
                крупный от{" "}
                <input
                  type="number" min={0} step={0.5} value={richSol}
                  onChange={(e) => setRichSol(Number(e.target.value))}
                  style={{ width: 64 }}
                />{" "}
                SOL
              </label>
              <label className="mono-sm" title="Оставить только то, ради чего строится схема: агрегаторы, держателей токенов, создателей, биржи. Остальное свёрнуто и раскрывается кликом">
                <input
                  type="checkbox" checked={focus}
                  onChange={(e) => setFocus(e.target.checked)}
                />{" "}
                только значимое
              </label>
              <button onClick={() => void checkBalances()} disabled={checkingBalances}>
                {checkingBalances
                  ? <><span className="spinner" />проверяю балансы…</>
                  : "Проверить токены на балансах"}
              </button>
              <label className="mono-sm" title="Оставить только адреса, на которых сейчас лежат токены">
                <input
                  type="checkbox" checked={onlyHolders}
                  onChange={(e) => setOnlyHolders(e.target.checked)}
                />{" "}
                только с токенами
              </label>
              <label className="mono-sm" title="Оставить только адреса, создававшие токены, и сам стартовый">
                <input
                  type="checkbox" checked={onlyCreators}
                  onChange={(e) => setOnlyCreators(e.target.checked)}
                />{" "}
                только создатели токенов
              </label>
              <label className="mono-sm" title="Адреса с одинаковыми отправителями и получателями сводятся в один узел">
                <input
                  type="checkbox" checked={bundleParallel}
                  onChange={(e) => setBundleParallel(e.target.checked)}
                />{" "}
                объединять одинаковые
              </label>
              <label className="mono-sm">
                <input
                  type="checkbox" checked={showDust}
                  onChange={(e) => setShowDust(e.target.checked)}
                />{" "}
                показывать мусорные
              </label>
              <label className="mono-sm" title="Одноразовый контрагент с суммой ниже порога считается мусором и сворачивается">
                порог пыли{" "}
                <input
                  type="number" min={0} step={0.001} value={dustSol}
                  onChange={(e) => setDustSol(Number(e.target.value))}
                  style={{ width: 84 }}
                />{" "}
                SOL
              </label>
              <label className="mono-sm" title="Сверх этого числа самые мелкие адреса сворачиваются в «…»">
                показывать узлов{" "}
                <input
                  type="number" min={5} max={600} step={10} value={maxVisible}
                  onChange={(e) => setMaxVisible(Number(e.target.value))}
                  style={{ width: 68 }}
                />
              </label>
              {view && (
                <span className="mono-sm muted">
                  на схеме {view.visibleCount}
                  {view.bundledCount > 0 ? `, в пучках ${view.bundledCount}` : ""}
                  {view.hiddenCount > 0 ? `, свёрнуто ${view.hiddenCount}` : ""}
                  {view.trimmedCount > 0 ? ` (не влезло ${view.trimmedCount})` : ""}
                </span>
              )}
              {expandedGroups.size > 0 && (
                <button onClick={() => setExpandedGroups(new Set())}>свернуть всё обратно</button>
              )}
            </div>
            {state.nodes.length === 0 && running && (
              <div className="loading">
                <span className="spinner" />
                схема появится, как только найдутся первые переводы
              </div>
            )}
            <LinkGraph
              root={state.run.root}
              nodes={state.nodes}
              edges={state.edges}
              originPath={state.origin}
              highlightOrigin={showOrigin}
              dustLamports={dustSol * LAMPORTS}
              maxVisible={maxVisible}
              bundleParallel={bundleParallel}
              creators={state.creators ?? {}}
              onlyCreators={onlyCreators}
              lanes={lanes}
              holdings={state.holdings ?? {}}
              seen={state.seen ?? {}}
              onlyHolders={onlyHolders}
              focus={focus}
              valuableOnly={valuableOnly}
              richSol={richSol}
              showDust={showDust}
              expanded={expandedGroups}
              onToggleExpand={toggleGroup}
              onSelectNode={setSelectedNode}
              onSelectEdge={setSelectedEdge}
              onView={setView}
            />
          </div>

          <div className="panel">
            {!node && !selectedEdge && (
              <p className="muted">
                Клик по узлу — карточка адреса со скорами. Клик по стрелке — транзакции за ней.
              </p>
            )}

            {node && (
              <>
                <h3 className="mono-sm" style={{ wordBreak: "break-all" }}>{node.address}</h3>
                <p className="mono-sm">
                  <a href={`https://solscan.io/account/${node.address}`} target="_blank" rel="noreferrer">
                    Solscan
                  </a>
                </p>
                <div className="grid cols-2" style={{ marginTop: 8 }}>
                  <div className="stat"><span className="label">тип</span><b className="value">{KIND_LABEL[node.kind]}</b></div>
                  <div className="stat"><span className="label">глубина</span><b className="value num">{node.depth}</b></div>
                  <div className="stat"><span className="label">получено</span><b className="value num">{solFmt(node.in_lamports)} SOL</b></div>
                  <div className="stat"><span className="label">отправлено</span><b className="value num">{solFmt(node.out_lamports)} SOL</b></div>
                  <div className="stat"><span className="label">контрагентов</span><b className="value num">{node.degree}</b></div>
                  <div className="stat"><span className="label">транзакций</span><b className="value num">{node.tx_count}</b></div>
                </div>

                {node.stop_reason && (
                  <p className="mono-sm muted" style={{ marginTop: 8 }}>остановка: {node.stop_reason}</p>
                )}

                <div className="row" style={{ gap: 8, marginTop: 12, alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    onClick={() => void expand(node.address)}
                    disabled={
                      expanding !== null
                      || node.kind === "cex" || node.kind === "mixer" || node.kind === "service"
                    }
                    title={
                      node.kind === "cex"
                        ? "Внутри биржи движения происходят не в блокчейне — продолжения цепочки не будет"
                        : node.kind === "mixer"
                          ? "Миксер: след обрывается здесь"
                          : node.kind === "service"
                            ? "Сервисный адрес из списка исключений"
                            : "Раскрыть на выбранное число уровней"
                    }
                  >
                    {expanding === node.address
                      ? <><span className="spinner" />раскрываю…</>
                      : "Раскрыть"}
                  </button>
                  <input
                    type="number" min={1} max={5} value={expandLevels}
                    onChange={(e) => setExpandLevels(Number(e.target.value))}
                    style={{ width: 52 }}
                  />
                  <span className="mono-sm muted">уровней</span>
                  {state.seen?.[node.address] && (
                    <button
                      onClick={() => {
                        void fetch(`/api/links/seen?address=${node.address}`, { method: "DELETE" })
                          .then(() => poll(runId!));
                      }}
                      title={`Открывали ${state.seen[node.address]!.seen_count} раз(а), последний — ${state.seen[node.address]!.last_at.slice(0, 16).replace("T", " ")}`}
                    >
                      снять «просмотрено»
                    </button>
                  )}
                  <button onClick={() => void toggleWatch(node.address, node.watched)}>
                    {node.watched ? "убрать из наблюдения" : "в наблюдение"}
                  </button>
                </div>
                {node.kind === "cex" && (
                  <p className="mono-sm muted" style={{ marginTop: 6 }}>
                    Биржевой адрес: движения внутри биржи не попадают в блокчейн, сколько уровней
                    ни разворачивай — продолжения цепочки не будет.
                  </p>
                )}

                {state.holdings?.[node.address] && (
                  <div style={{ marginTop: 16 }}>
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
                      <b>Сейчас на балансе</b>
                      <span className="mono-sm">
                        {state.holdings[node.address]!.mint_count} токен(ов),{" "}
                        {solFmt(state.holdings[node.address]!.sol_lamports)} SOL
                      </span>
                    </div>
                    <p className="mono-sm muted">
                      проверено {state.holdings[node.address]!.checked_at.slice(0, 16).replace("T", " ")}
                    </p>
                    {state.holdings[node.address]!.items.length > 0 && (
                      <table className="mono-sm" style={{ marginTop: 6 }}>
                        <tbody>
                          {state.holdings[node.address]!.items.slice(0, 10).map((h) => (
                            <tr key={h.mint}>
                              <td>
                                <a href={`https://solscan.io/token/${h.mint}`} target="_blank" rel="noreferrer">
                                  {h.mint.slice(0, 8)}…
                                </a>
                              </td>
                              <td className="num">
                                {(Number(h.amount) / 10 ** h.decimals).toLocaleString("ru-RU", {
                                  maximumFractionDigits: 4,
                                })}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}

                {state.creators?.[node.address] && (
                  <div style={{ marginTop: 16 }}>
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
                      <b>Создавал токены</b>
                      <span className="mono-sm">
                        {state.creators[node.address]!.tokens} шт., мигрировало{" "}
                        {state.creators[node.address]!.migrated}
                      </span>
                    </div>
                    <p className="mono-sm muted">
                      По данным индексера: покрыт только проиндексированный период.
                    </p>
                    <table className="mono-sm" style={{ marginTop: 6 }}>
                      <tbody>
                        {state.creators[node.address]!.recent.map((t) => (
                          <tr key={t.mint}>
                            <td>
                              <a href={`https://solscan.io/token/${t.mint}`} target="_blank" rel="noreferrer">
                                {t.symbol || t.name || t.mint.slice(0, 8)}
                              </a>
                            </td>
                            <td className="muted">{t.launchpad}</td>
                            <td className="muted">{t.created_at.slice(0, 10)}</td>
                            <td>{t.migrated_at ? "мигрировал" : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {scoreLoading && (
                  <div className="loading">
                    <span className="spinner" />
                    считаю скоры…
                  </div>
                )}
                {!scoreLoading && score && (
                  <>
                    <ScoreCard title="Вероятность общего владельца" block={score.ownership} />
                    <ScoreCard title="Перспективность" block={score.promise} />
                  </>
                )}
              </>
            )}

            {selectedEdge && (
              <>
                <h3 className="mono-sm">
                  Шаг {selectedEdge.seq}: {short(selectedEdge.source)} → {short(selectedEdge.target)}
                </h3>
                <div className="grid cols-2">
                  <div className="stat"><span className="label">сумма</span><b className="value num">{solFmt(selectedEdge.lamports)} SOL</b></div>
                  <div className="stat"><span className="label">переводов</span><b className="value num">{selectedEdge.transfers}</b></div>
                </div>
                {selectedEdge.hops > 1 && (
                  <div style={{ marginTop: 10 }}>
                    <p className="mono-sm">Транзитная цепочка, {selectedEdge.hops} прыжков:</p>
                    <ol className="mono-sm">
                      <li>{selectedEdge.source}</li>
                      {selectedEdge.via.map((v) => <li key={v}>{v}</li>)}
                      <li>{selectedEdge.target}</li>
                    </ol>
                  </div>
                )}
                {edgeTx === null && (
                  <div className="loading">
                    <span className="spinner" />
                    загружаю транзакции…
                  </div>
                )}
                <div className="scroll" style={{ marginTop: 12, maxHeight: 340 }}>
                  <table className="mono-sm">
                    <thead><tr><th>время</th><th className="num">SOL</th><th>tx</th></tr></thead>
                    <tbody>
                      {(edgeTx ?? []).map((t) => (
                        <tr key={`${t.signature}-${t.ix_index}`}>
                          <td>{t.block_time.slice(0, 19).replace("T", " ")}</td>
                          <td className="num">{solFmt(t.amount)}</td>
                          <td>
                            <a href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">
                              {t.signature.slice(0, 8)}…
                            </a>
                          </td>
                        </tr>
                      ))}
                      {edgeTx !== null && edgeTx.length === 0 && (
                        <tr><td colSpan={3} className="muted">переводов в базе нет</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {summary && summary.terminals.length > 0 && (
        <div className="panel" style={{ marginTop: 16 }}>
          <h3>Итог: куда пришли деньги</h3>

          <div className="grid cols-3" style={{ marginTop: 8 }}>
            <div className="stat">
              <span className="label">конечных точек</span>
              <b className="value num">{summary.terminals.length}</b>
              <span className="hint">адресов, из которых внутри схемы деньги дальше не уходят</span>
            </div>
            <div className="stat">
              <span className="label">концентрация</span>
              <b className="value num">{(summary.concentration * 100).toFixed(0)}%</b>
              <span className="hint">доля крупнейшей конечной точки</span>
            </div>
            <div className="stat">
              <span className="label">не раскрыто узлов</span>
              <b className="value num">{summary.unresolvedCount}</b>
              <span className="hint">
                {summary.unresolvedCount > 0 ? "часть «конечных» точек может быть мнимой" : "обход дошёл до конца"}
              </span>
            </div>
          </div>

          {summary.unresolvedCount > 0 && (
            <p className="mono-sm" style={{ marginTop: 8, color: "var(--warning)" }}>
              обход остановлен не сам: {summary.stopReasons.map((r) => `${r.reason} — ${r.count}`).join("; ")}.
              Адрес с пометкой «не раскрыт» выглядит конечным только потому, что до него не дошли.
            </p>
          )}

          <div className="scroll" style={{ maxHeight: 300, marginTop: 10 }}>
            <table className="mono-sm">
              <thead>
                <tr>
                  <th>адрес</th><th>тип</th><th className="num">создал</th><th className="num">на балансе</th>
                  <th className="num">получено SOL</th>
                  <th className="num">доля</th><th className="num">источников</th><th />
                </tr>
              </thead>
              <tbody>
                {summary.terminals.slice(0, 40).map((t) => (
                  <tr key={t.address}>
                    <td>
                      <a href={`https://solscan.io/account/${t.address}`} target="_blank" rel="noreferrer">
                        {t.node?.label ?? shortAddr(t.address)}
                      </a>
                      {t.unresolved && <span className="badge" style={{ marginLeft: 6 }}>не раскрыт</span>}
                    </td>
                    <td>{t.node ? KIND_LABEL[t.node.kind] : "—"}</td>
                    <td className="num">
                      {state?.creators?.[t.address]?.tokens
                        ? `◆ ${state.creators[t.address]!.tokens}`
                        : "—"}
                    </td>
                    <td className="num">
                      {state?.holdings?.[t.address]
                        ? state.holdings[t.address]!.mint_count > 0
                          ? `● ${state.holdings[t.address]!.mint_count}`
                          : "0"
                        : "?"}
                    </td>
                    <td className="num">{solFmt(t.lamports.toString())}</td>
                    <td className="num">{(t.share * 100).toFixed(1)}%</td>
                    <td className="num">{t.sources}</td>
                    <td>
                      <button onClick={() => analyzeFrom(t.address)}>анализ отсюда</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {summary.route.length > 0 && (
            <>
              <h3 style={{ marginTop: 16 }}>Основной маршрут</h3>
              <p className="mono-sm muted">
                Жадно по самой крупной сумме на каждом шаге — куда ушла основная масса,
                без разбора всего графа глазами.
              </p>
              <ol className="mono-sm" style={{ marginTop: 6 }}>
                <li>{shortAddr(state!.run.root)} — старт</li>
                {summary.route.map((r) => (
                  <li key={`${r.from}->${r.to}`}>
                    {shortAddr(r.to)} ← {solFmt(r.lamports.toString())} SOL
                    {r.hops > 1 ? ` (через ${r.hops} прокладок)` : ""}
                    {r.at ? `, ${r.at.slice(0, 19).replace("T", " ")}` : ""}
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}

      {view && view.route.length > 0 && (
        <div className="panel" style={{ marginTop: 16 }}>
          <h3>Хронология движения денег</h3>
          <p className="mono-sm muted">
            Те же стрелки, но по порядку во времени: видно, что за чем шло. Номер совпадает
            с подписью на схеме.
          </p>
          <div className="scroll" style={{ maxHeight: 320, marginTop: 8 }}>
            <table className="mono-sm">
              <thead>
                <tr>
                  <th className="num">#</th><th>когда</th><th>откуда</th><th>куда</th>
                  <th className="num">SOL</th><th className="num">переводов</th>
                </tr>
              </thead>
              <tbody>
                {view.route.map((e) => (
                  <tr
                    key={e.id}
                    onClick={() => setSelectedEdge(e)}
                    style={{ cursor: "pointer", background: selectedEdge?.id === e.id ? "var(--surface-2)" : undefined }}
                  >
                    <td className="num">{e.seq}</td>
                    <td>{(e.firstAt ?? "").slice(0, 19).replace("T", " ")}</td>
                    <td>{short(e.source)}</td>
                    <td>
                      {e.target.startsWith("transit:")
                        ? `⋯ ${e.via.length} прокладок`
                        : e.target.startsWith("group:")
                          ? "⋯ мелкие"
                          : short(e.target)}
                    </td>
                    <td className="num">{solFmt(e.lamports)}</td>
                    <td className="num">{e.transfers}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div className="panel" style={{ marginTop: 16 }}>
          <h3>Прошлые запуски</h3>
          <div className="scroll" style={{ maxHeight: 240 }}>
            <table className="mono-sm">
              <thead><tr><th>адрес</th><th>статус</th><th className="num">узлов</th><th /></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td>{h.title ?? short(h.root)}</td>
                    <td>{h.status}{h.saved ? " · сохранён" : ""}</td>
                    <td className="num">{h.nodes}</td>
                    <td><button onClick={() => open(h.id)}>открыть</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Скор показывается разложенным на слагаемые. Одна цифра не даёт понять
 * причину оценки и поправить веса, а поправлять придётся — данных мало.
 */
function ScoreCard({ title, block }: { title: string; block: ScoreBlock }): React.ReactElement {
  return (
    <div style={{ marginTop: 16 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <b>{title}</b>
        {block.insufficient || block.total === null ? (
          <span className="badge">недостаточно данных</span>
        ) : (
          <b className="num">{(block.total * 100).toFixed(0)}%</b>
        )}
      </div>
      {block.reason && <p className="mono-sm muted">{block.reason}</p>}
      <table className="mono-sm" style={{ marginTop: 6, width: "100%" }}>
        <tbody>
          {block.terms.map((t) => (
            <tr key={t.id}>
              <td style={{ width: "45%" }}>{t.label}</td>
              <td className="num" style={{ width: 56 }}>{(t.value * 100).toFixed(0)}%</td>
              <td className="num muted" style={{ width: 48 }}>×{t.weight}</td>
              <td className="muted">{t.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
