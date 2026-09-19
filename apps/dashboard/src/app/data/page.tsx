import Link from "next/link";
import { dataOverview, recentTokens, sampleTrades, tradesByVenue } from "@/lib/queries";
import { sol } from "@/lib/db";

export const dynamic = "force-dynamic";
import { Term } from "@/components/term";

/**
 * Что уже собрано индексером. Экран нужен по двум причинам.
 *
 * Первая: без него дашборд на этапе 1 выглядит полностью пустым, хотя
 * данные идут — все остальные экраны питаются от офлайн-части, которая
 * запускается отдельно и позже.
 *
 * Вторая, важнее: критерий продолжения этапа 1 (раздел 13 ТЗ) — данные
 * в БД сходятся с Solscan на контрольной выборке из 50 сделок. Внизу
 * страницы лежит ровно такая выборка со ссылками на Solscan.
 */
export default async function DataPage() {
  const [o, venues, tokens, sample] = await Promise.all([
    dataOverview(), tradesByVenue(), recentTokens(30), sampleTrades(50),
  ]);

  const steps = [
    { done: o.trades > 0, label: "Индексер собирает сделки", hint: "pnpm start" },
    { done: o.roles > 0, label: "Роли размечены", hint: "идёт автоматически через ~150 слотов после создания токена" },
    { done: o.clusters > 0, label: "Кластеры собраны", hint: "pnpm jobs:daily" },
    { done: o.scores > 0, label: "Досье посчитаны, есть активный список", hint: "pnpm jobs:daily" },
    { done: o.signals > 0, label: "Трекер выдаёт сигналы", hint: "появятся сами, когда будет активный список" },
    { done: o.positions > 0, label: "Есть позиции", hint: "появятся после сигналов" },
  ];
  const blocked = steps.find((s) => !s.done);

  return (
    <>
      <h1>Данные</h1>
      <p className="sub">
        Что уже собрано. Остальные экраны наполняются по цепочке, и пока нижние звенья пусты,
        они и будут пустыми — это не поломка, а порядок этапов.
      </p>

      <div className="panel" style={{ marginBottom: 20 }}>
        <h2 style={{ marginTop: 0 }}>Цепочка</h2>
        <table>
          <tbody>
            {steps.map((s) => (
              <tr key={s.label}>
                <td style={{ width: 30 }}>{s.done ? <span className="pos">✓</span> : <span className="muted">○</span>}</td>
                <td>{s.label}</td>
                <td className="mono-sm">{s.done ? "" : s.hint}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {blocked && (
          <p className="mono-sm" style={{ marginBottom: 0 }}>
            Сейчас не хватает: <b>{blocked.label.toLowerCase()}</b> — {blocked.hint}
          </p>
        )}
      </div>

      <div className="grid cols-2">
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Таблицы</h2>
          <table>
            <tbody>
              {[
                ["токенов", o.tokens], ["сделок", o.trades], ["трансферов", o.transfers],
                ["кошельков", o.wallets], ["ролей", o.roles], ["кластеров", o.clusters],
                ["версий скоринга", o.scores], ["сигналов", o.signals], ["позиций", o.positions],
              ].map(([label, value]) => (
                <tr key={String(label)}>
                  <td>{label}</td>
                  <td className="num">{Number(value).toLocaleString("ru")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Индексер</h2>
          <table>
            <tbody>
              <tr><td>курсор, слот</td><td className="num">{o.cursorSlot?.toLocaleString("ru") ?? "—"}</td></tr>
              <tr>
                <td>разрывов в очереди</td>
                <td className={`num ${o.gapsPending > 5000 ? "neg" : ""}`}>{o.gapsPending.toLocaleString("ru")}</td>
              </tr>
              <tr><td>первая сделка</td><td className="mono-sm">{o.firstTrade?.slice(0, 19) ?? "—"}</td></tr>
              <tr><td>последняя сделка</td><td className="mono-sm">{o.lastTrade?.slice(0, 19) ?? "—"}</td></tr>
            </tbody>
          </table>

          <h2>По площадкам</h2>
          <table>
            <thead><tr><th>площадка</th><th className="num">сделок</th><th className="num">объём SOL</th></tr></thead>
            <tbody>
              {venues.map((v) => (
                <tr key={v.venue}>
                  <td><Term id={`venue.${v.venue}`}>{v.venue}</Term></td>
                  <td className="num">{Number(v.n).toLocaleString("ru")}</td>
                  <td className="num">{sol(v.sol, 1)}</td>
                </tr>
              ))}
              {venues.length === 0 && <tr><td colSpan={3} className="muted">сделок пока нет</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <h2>Последние токены</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th><Term id="mint">mint</Term></th><th>тикер</th><th>площадка</th><th>создан</th>
              <th className="num">сделок</th><th className="num">ролей</th><th><Term id="migration">мигрировал</Term></th><th></th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.mint}>
                <td><Link href={`/token/${t.mint}`}>{t.mint.slice(0, 16)}…</Link></td>
                <td>{t.symbol ?? "—"}</td>
                <td><Term id={`venue.${t.launchpad}`}>{t.launchpad}</Term></td>
                <td className="mono-sm">{t.created_at?.slice(0, 19)}</td>
                <td className="num">{t.trades}</td>
                <td className="num">{t.roles}</td>
                <td className="mono-sm">{t.migrated_at?.slice(0, 19) ?? "—"}</td>
                <td><a href={`https://solscan.io/token/${t.mint}`} target="_blank" rel="noreferrer">solscan</a></td>
              </tr>
            ))}
            {tokens.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  Токенов нет. Они появляются только из инструкций создания на pump.fun —
                  если сделки идут, а токенов ноль, это повод запустить
                  <code> pnpm --filter @stt/indexer diag</code>.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h2>Контрольная выборка ({sample.length} сделок)</h2>
      <p className="sub">
        Критерий продолжения этапа 1: эти строки должны сходиться с Solscan. Проверяйте
        сумму SOL, направление и слот — по ссылке справа открывается сама транзакция.
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>время</th><th>площадка</th><th>сторона</th><th className="num">SOL</th>
              <th className="num"><Term id="slot">слот</Term></th><th>кошелёк</th><th><Term id="mint">mint</Term></th><th></th>
            </tr>
          </thead>
          <tbody>
            {sample.map((t) => (
              <tr key={`${t.signature}-${t.slot}`}>
                <td className="mono-sm">{t.block_time.slice(0, 19)}</td>
                <td><Term id={`venue.${t.venue}`}>{t.venue}</Term></td>
                <td className={t.side === "buy" ? "pos" : "neg"}>{t.side}</td>
                <td className="num">{sol(t.sol_amount)}</td>
                <td className="num">{t.slot}</td>
                <td className="mono-sm">{t.wallet.slice(0, 10)}…</td>
                <td className="mono-sm"><Link href={`/token/${t.mint}`}>{t.mint.slice(0, 10)}…</Link></td>
                <td><a href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">solscan</a></td>
              </tr>
            ))}
            {sample.length === 0 && <tr><td colSpan={8} className="muted">сделок пока нет</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
