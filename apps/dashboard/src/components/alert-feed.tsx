"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Лента уведомлений и настройка объектов наблюдения.
 *
 * Пороги настраиваются на каждый объект отдельно: у одной казны крупным
 * считается уход 50 SOL, у другой 0.5, и общая цифра врёт для обеих.
 */

const LAMPORTS = 1_000_000_000;

type Role = "creator" | "treasury" | "mint";
type Kind = "new_mint" | "outflow" | "migration" | "creator_sell";

interface Events {
  new_mint?: boolean;
  migration?: boolean;
  outflow_min?: number;
  creator_sell_min?: number;
}

interface Subject {
  address: string;
  role: Role;
  label: string | null;
  events: Events;
  active: boolean;
  checked_at: string | null;
}

interface Alert {
  id: string;
  address: string;
  kind: Kind;
  mint: string | null;
  counterpart: string | null;
  lamports: string | null;
  signature: string | null;
  happened_at: string | null;
  detected_at: string;
  seen: boolean;
  label: string | null;
}

const ROLE_NAME: Record<Role, string> = {
  creator: "создатель",
  treasury: "казна",
  mint: "токен",
};

const KIND_NAME: Record<Kind, string> = {
  new_mint: "запустил токен",
  outflow: "ушли деньги",
  migration: "мигрировал",
  creator_sell: "создатель продаёт",
};

const sol = (raw: string | null): string =>
  raw === null ? "—" : (Number(raw) / LAMPORTS).toLocaleString("ru", { maximumFractionDigits: 3 });

const when = (raw: string | null): string =>
  raw === null ? "—" : raw.slice(0, 19).replace("T", " ");

const short = (a: string | null): string => (a === null ? "—" : `${a.slice(0, 6)}…${a.slice(-4)}`);

export function AlertFeed(): React.ReactElement {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<{ address: string; found: number; note: string | null }[]>([]);
  const [addr, setAddr] = useState("");
  const [role, setRole] = useState<Role>("treasury");

  const load = useCallback(async (): Promise<void> => {
    const [a, s] = await Promise.all([
      fetch("/api/links/alerts").then((r) => r.json()),
      fetch("/api/links/subjects").then((r) => r.json()),
    ]);
    setAlerts((a as { alerts: Alert[] }).alerts ?? []);
    setSubjects((s as { subjects: Subject[] }).subjects ?? []);
    const p = (a as { poller?: { intervalMs: number } }).poller;
    if (p) setStatus(`фоновый опрос раз в ${Math.round(p.intervalMs / 60_000)} мин`);
  }, []);

  useEffect(() => {
    void load();
    // Лента живёт сама: опрос идёт на сервере, здесь только подтягиваем.
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  const pollNow = async (): Promise<void> => {
    setBusy(true);
    setStatus("опрашиваю объекты…");
    try {
      const res = await fetch("/api/links/alerts", {
        method: "POST",
        signal: AbortSignal.timeout(180_000),
      });
      const body = (await res.json()) as {
        found?: number; alerts?: Alert[]; error?: string;
        report?: { address: string; found: number; note: string | null }[];
      };
      if (body.error !== undefined) {
        setStatus(`ошибка: ${body.error}`);
        setReport([]);
      } else {
        setAlerts(body.alerts ?? []);
        setStatus(body.found ? `новых событий: ${body.found}` : "новых событий нет");
        setReport(body.report ?? []);
      }
    } catch (e) {
      setStatus(e instanceof Error && e.name === "TimeoutError" ? "опрос не уложился в 3 минуты" : String(e));
    } finally {
      setBusy(false);
      await load();
    }
  };

  const add = async (): Promise<void> => {
    if (!addr.trim()) return;
    await fetch("/api/links/subjects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: addr.trim(), role }),
    });
    setAddr("");
    await load();
  };

  const patch = async (address: string, events: Events, active?: boolean): Promise<void> => {
    await fetch("/api/links/subjects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address, patch: true, events, active }),
    });
    await load();
  };

  const drop = async (address: string): Promise<void> => {
    await fetch(`/api/links/subjects?address=${address}`, { method: "DELETE" });
    await load();
  };

  const seen = async (id: string | null): Promise<void> => {
    await fetch(`/api/links/alerts${id === null ? "" : `?id=${id}`}`, { method: "DELETE" });
    await load();
  };

  const unseen = alerts.filter((a) => !a.seen).length;

  return (
    <>
      <section style={{ marginBottom: 32 }}>
        <h2>Уведомления{unseen > 0 ? ` — ${unseen} новых` : ""}</h2>
        <p className="muted" style={{ marginBottom: 12 }}>
          События по объектам, которые ты сам добавил после разбора. Опрос идёт на сервере
          от курсора — смотрится только то, что появилось с прошлого прохода.
        </p>
        <button onClick={() => void pollNow()} disabled={busy}>Опросить сейчас</button>
        {unseen > 0 && <button onClick={() => void seen(null)}>прочитано всё</button>}
        {status !== null && <span className="note"> {status}</span>}

        {report.length > 0 && (
          <ul className="note" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            {report.map((r) => (
              <li key={r.address}>
                <span className="mono-sm">
                  {r.address === "—" ? "—" : `${r.address.slice(0, 8)}…`}
                </span>
                {r.found > 0 ? ` — событий: ${r.found}` : ""}
                {r.note !== null ? ` — ${r.note}` : ""}
              </li>
            ))}
          </ul>
        )}

        {alerts.length === 0 ? (
          <p className="note">Пока пусто. Добавь объекты ниже.</p>
        ) : (
          <table style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>что</th>
                <th>объект</th>
                <th>минт / контрагент</th>
                <th>сумма</th>
                <th>когда</th>
                <th>замечено</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {alerts.map((a) => (
                <tr key={a.id} className={a.seen ? undefined : "hit"}>
                  <td>{KIND_NAME[a.kind]}</td>
                  <td className="mono-sm">
                    <a href={`https://solscan.io/account/${a.address}`} target="_blank" rel="noreferrer">
                      {a.label ?? short(a.address)}
                    </a>
                  </td>
                  <td className="mono-sm">
                    {a.mint !== null && (
                      <a href={`https://solscan.io/token/${a.mint}`} target="_blank" rel="noreferrer">
                        {short(a.mint)}
                      </a>
                    )}
                    {a.counterpart !== null && (
                      <a href={`https://solscan.io/account/${a.counterpart}`} target="_blank" rel="noreferrer">
                        {" "}{short(a.counterpart)}
                      </a>
                    )}
                  </td>
                  <td className="mono-sm">{sol(a.lamports)}</td>
                  <td className="mono-sm">{when(a.happened_at)}</td>
                  <td className="mono-sm">{when(a.detected_at)}</td>
                  <td>
                    {a.signature !== null && (
                      <a href={`https://solscan.io/tx/${a.signature}`} target="_blank" rel="noreferrer">tx</a>
                    )}
                    {!a.seen && <button onClick={() => void seen(a.id)}>прочитано</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section style={{ marginBottom: 32 }}>
        <h2>Объекты наблюдения</h2>
        <p className="muted" style={{ marginBottom: 12 }}>
          Роль задаёт, какие события имеют смысл. Пороги — в SOL, на каждый объект свои:
          ноль выключает событие.
        </p>

        <div style={{ marginBottom: 12 }}>
          <input
            value={addr}
            onChange={(e) => setAddr(e.target.value)}
            placeholder="адрес кошелька или минт"
            style={{ width: 380 }}
          />
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="treasury">казна — ловим уход денег</option>
            <option value="creator">создатель — ловим новый запуск</option>
            <option value="mint">токен — ловим миграцию и продажи</option>
          </select>
          <button onClick={() => void add()}>добавить</button>
        </div>

        {subjects.length === 0 ? (
          <p className="note">Пусто.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>адрес</th>
                <th>роль</th>
                <th title="создание токена этим адресом">запуск</th>
                <th title="уход денег выше порога, SOL">уход от</th>
                <th title="уход с лаунчпада на AMM">миграция</th>
                <th title="продажа создателем выше порога, SOL">продажа от</th>
                <th>проверен</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {subjects.map((s) => (
                <tr key={s.address} style={s.active ? undefined : { opacity: 0.45 }}>
                  <td className="mono-sm">
                    <a href={`https://solscan.io/account/${s.address}`} target="_blank" rel="noreferrer">
                      {s.address}
                    </a>
                  </td>
                  <td>{ROLE_NAME[s.role]}</td>
                  <td>
                    <input
                      type="checkbox"
                      checked={s.events.new_mint === true}
                      disabled={s.role === "mint"}
                      title={s.role === "mint" ? "токен не создаёт сам себя" : undefined}
                      onChange={(e) => void patch(s.address, { ...s.events, new_mint: e.target.checked })}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={(s.events.outflow_min ?? 0) / LAMPORTS}
                      onChange={(e) =>
                        void patch(s.address, {
                          ...s.events,
                          outflow_min: Math.round(Number(e.target.value) * LAMPORTS),
                        })
                      }
                      style={{ width: 80 }}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={s.events.migration === true}
                      onChange={(e) => void patch(s.address, { ...s.events, migration: e.target.checked })}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={(s.events.creator_sell_min ?? 0) / LAMPORTS}
                      onChange={(e) =>
                        void patch(s.address, {
                          ...s.events,
                          creator_sell_min: Math.round(Number(e.target.value) * LAMPORTS),
                        })
                      }
                      style={{ width: 80 }}
                    />
                  </td>
                  <td className="mono-sm">{when(s.checked_at)}</td>
                  <td>
                    <button onClick={() => void patch(s.address, s.events, !s.active)}>
                      {s.active ? "пауза" : "включить"}
                    </button>
                    <button onClick={() => void drop(s.address)}>убрать</button>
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
