"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Экран наблюдения: вотчлист и справочник перекрёстков.
 *
 * Две таблицы намеренно на одной странице — это два конца одного
 * процесса. Перекрёстки убирают из обхода то, что мешает; вотчлист
 * показывает то, ради чего обход вообще делался.
 */

const LAMPORTS = 1_000_000_000;

interface WatchRow {
  address: string;
  label: string | null;
  added_at: string;
  balance_lamports: string | null;
  base_lamports: string | null;
  last_out_at: string | null;
  last_out_to: string | null;
  last_out_lamports: string | null;
  checked_at: string | null;
  moved: boolean;
}

interface HubRow {
  address: string;
  runs: number;
  roots: number;
  max_degree: number;
  manual: boolean;
  note: string | null;
}

const sol = (raw: string | null): string =>
  raw === null ? "—" : (Number(raw) / LAMPORTS).toLocaleString("ru", { maximumFractionDigits: 3 });

const when = (raw: string | null): string => (raw === null ? "—" : raw.slice(0, 19).replace("T", " "));

const solscan = (a: string): string => `https://solscan.io/account/${a}`;

export function WatchPanel(): React.ReactElement {
  const [watch, setWatch] = useState<WatchRow[]>([]);
  const [hubs, setHubs] = useState<HubRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState("");

  const load = useCallback(async (): Promise<void> => {
    try {
      const [w, h] = await Promise.all([
        fetch("/api/links/watch").then((r) => r.json()),
        fetch("/api/links/hubs").then((r) => r.json()),
      ]);
      setWatch((w as { watch: WatchRow[] }).watch ?? []);
      setHubs((h as { hubs: HubRow[] }).hubs ?? []);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const check = async (): Promise<void> => {
    const list = watch.map((w) => w.address);
    const problems: string[] = [];
    let movedCount = 0;

    // По одному адресу за запрос: пачкой первый же медленный адрес
    // прятал за собой остальные, и экран выглядел зависшим.
    for (let i = 0; i < list.length; i++) {
      const address = list[i]!;
      setBusy(`${i + 1} из ${list.length}: ${address.slice(0, 8)}…`);
      try {
        const res = await fetch("/api/links/watch/check", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ addresses: [address] }),
          signal: AbortSignal.timeout(60_000),
        });
        const body = (await res.json()) as {
          watch?: WatchRow[];
          checked?: { address: string; moved: boolean; problem: string | null }[];
          error?: string;
        };
        if (body.error !== undefined) {
          problems.push(`${address.slice(0, 8)}…: ${body.error}`);
          continue;
        }
        if (body.watch) setWatch(body.watch);
        for (const c of body.checked ?? []) {
          if (c.moved) movedCount++;
          if (c.problem !== null) problems.push(`${c.address.slice(0, 8)}…: ${c.problem}`);
        }
      } catch (e) {
        problems.push(
          `${address.slice(0, 8)}…: ${
            e instanceof Error && e.name === "TimeoutError" ? "не ответил за минуту" : String(e)
          }`,
        );
      }
    }

    setBusy(null);
    setError(
      [
        movedCount > 0 ? `движение на ${movedCount} адресах` : "движения нет",
        ...problems,
      ].join(" · "),
    );
  };

  const ack = async (address: string): Promise<void> => {
    await fetch(`/api/links/watch/check?address=${address}`, { method: "DELETE" });
    await load();
  };

  const drop = async (address: string): Promise<void> => {
    await fetch(`/api/links/watch?address=${address}`, { method: "DELETE" });
    await load();
  };

  const mark = async (address: string, on: boolean): Promise<void> => {
    await fetch("/api/links/hubs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address, manual: on }),
    });
    await load();
  };

  const recount = async (): Promise<void> => {
    setBusy("Пересчитываю частоты по всем запускам");
    await fetch("/api/links/hubs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh: true }),
    });
    setBusy(null);
    await load();
  };

  const moved = watch.filter((w) => w.moved);

  return (
    <>
      {error !== null && <p className="note">{error}</p>}
      {busy !== null && <p className="note">{busy}…</p>}

      <section style={{ marginBottom: 32 }}>
        <h2>
          Вотчлист{moved.length > 0 ? ` — движение на ${moved.length}` : ""}
        </h2>
        <p className="muted" style={{ marginBottom: 12 }}>
          Сигнал — не остаток, а его уход. Когда с оборотного кошелька уходят деньги,
          следом обычно появляется свежий адрес и минт. Проверка сравнивает остаток с базой
          на момент постановки и ищет исходящие свежее прошлой проверки.
        </p>
        <button onClick={() => void check()} disabled={busy !== null}>
          Проверить движение
        </button>

        {watch.length === 0 ? (
          <p className="note">Пусто. Адреса добавляются из карточки узла на вкладке «Связи».</p>
        ) : (
          <table style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>адрес</th>
                <th>остаток</th>
                <th>база</th>
                <th>последний исходящий</th>
                <th>куда</th>
                <th>когда</th>
                <th>проверено</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {watch.map((w) => (
                <tr key={w.address} className={w.moved ? "hit" : undefined}>
                  <td className="mono-sm">
                    <a href={solscan(w.address)} target="_blank" rel="noreferrer">
                      {w.address}
                    </a>
                    {w.label !== null && <span className="note"> {w.label}</span>}
                  </td>
                  <td className="mono-sm">{sol(w.balance_lamports)}</td>
                  <td className="mono-sm">{sol(w.base_lamports)}</td>
                  <td className="mono-sm">{sol(w.last_out_lamports)}</td>
                  <td className="mono-sm">
                    {w.last_out_to === null ? "—" : (
                      <a href={solscan(w.last_out_to)} target="_blank" rel="noreferrer">
                        {w.last_out_to.slice(0, 8)}…
                      </a>
                    )}
                  </td>
                  <td className="mono-sm">{when(w.last_out_at)}</td>
                  <td className="mono-sm">{when(w.checked_at)}</td>
                  <td>
                    {w.moved && (
                      <button onClick={() => void ack(w.address)} title="Сигнал отработан: снять флаг и взять текущий остаток за базу">
                        отработан
                      </button>
                    )}
                    <button onClick={() => void drop(w.address)}>убрать</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Перекрёстки</h2>
        <p className="muted" style={{ marginBottom: 12 }}>
          Адреса, всплывающие в обходах с разных корней. Такие связаны не с твоими
          объектами, а со всеми подряд — раздатчики, фандеры, вольты. От трёх разных
          корней адрес перестаёт раскрываться автоматически. Ручная пометка сильнее
          статистики и пересчётом не сбрасывается.
        </p>
        <button onClick={() => void recount()} disabled={busy !== null}>
          Пересчитать частоты
        </button>
        <span className="note"> — обычно не нужно, считается само после каждого обхода</span>

        <div style={{ margin: "12px 0" }}>
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="адрес, пометить сервисным вручную"
            style={{ width: 380 }}
          />
          <button
            onClick={() => {
              if (manual.trim()) void mark(manual.trim(), true).then(() => setManual(""));
            }}
          >
            пометить
          </button>
        </div>

        {hubs.length === 0 ? (
          <p className="note">Пока ничего: нужно несколько обходов с разных адресов.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>адрес</th>
                <th title="в скольких запусках встречался">запусков</th>
                <th title="со скольких разных стартовых адресов — это и есть признак">корней</th>
                <th title="наибольшее число контрагентов в одном запуске">степень</th>
                <th>статус</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {hubs.map((h) => (
                <tr key={h.address} className={h.manual ? "hit" : undefined}>
                  <td className="mono-sm">
                    <a href={solscan(h.address)} target="_blank" rel="noreferrer">
                      {h.address}
                    </a>
                  </td>
                  <td className="mono-sm">{h.runs}</td>
                  <td className="mono-sm">{h.roots}</td>
                  <td className="mono-sm">{h.max_degree}</td>
                  <td className="mono-sm">
                    {h.manual ? "вручную" : h.roots >= 3 ? "гасится" : "наблюдение"}
                  </td>
                  <td>
                    <button onClick={() => void mark(h.address, !h.manual)}>
                      {h.manual ? "снять пометку" : "пометить сервисным"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
