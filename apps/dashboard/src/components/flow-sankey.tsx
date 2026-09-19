"use client";

import { useState } from "react";

export interface SankeySummary {
  inflow: string;
  outflow: string;
  internal: string;
  sources: number;
  destinations: number;
  members: number;
}

const LAMPORTS = 1e9;
const fmt = (v: number): string =>
  v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v >= 1 ? v.toFixed(2) : v.toFixed(4);

/**
 * Куда движутся деньги вокруг команды: пришло извне, осталось внутри,
 * ушло наружу.
 *
 * Форма выбрана под задачу «откуда куда»: столбики показали бы величины,
 * но не связь между ними, а связь здесь и есть содержание.
 *
 * Про цвет отдельно. Три колонки — это не три равноправные категории,
 * которым нужны три разных тона. Тона ролей (dev / bundler / sniper)
 * уже заняты на графе ниже, и повторять их здесь в другом значении
 * нельзя: один экран, один смысл у цвета. Поэтому субъект страницы —
 * команда — окрашен, внешние стороны нейтральны, а сами потоки идут
 * одним тоном разной светлоты, потому что величина это последовательная
 * шкала, а не набор категорий.
 */
export function FlowSankey({ summary }: { summary: SankeySummary }) {
  const [hover, setHover] = useState<{ x: number; y: number; title: string; rows: [string, string][] } | null>(null);

  const inflow = Number(summary.inflow) / LAMPORTS;
  const outflow = Number(summary.outflow) / LAMPORTS;
  const internal = Number(summary.internal) / LAMPORTS;
  const total = Math.max(inflow + internal + outflow, 1e-9);

  if (inflow + outflow + internal === 0) {
    return <p className="muted">Переводов SOL вокруг этого кластера в индексе нет.</p>;
  }

  const W = 860;
  const H = 210;
  const colX = [120, 400, 700];
  const barW = 22;
  const top = 66;            // место под заголовки колонок и петлю оборота
  const maxH = H - top - 26;

  const scale = (v: number): number => Math.max(4, (v / total) * maxH);
  const hIn = scale(inflow);
  const hOut = scale(outflow);
  const hTeam = Math.max(hIn + hOut, 44);

  const teamY = top + (maxH - hTeam) / 2;
  const inY = teamY;                    // приток входит в верхнюю часть колонки
  const outY = teamY + hTeam - hOut;    // отток выходит из нижней

  const ribbon = (x1: number, y1: number, h1: number, x2: number, y2: number, h2: number): string => {
    const cx = (x1 + x2) / 2;
    return [
      `M ${x1} ${y1}`,
      `C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`,
      `L ${x2} ${y2 + h2}`,
      `C ${cx} ${y2 + h2}, ${cx} ${y1 + h1}, ${x1} ${y1 + h1}`,
      "Z",
    ].join(" ");
  };

  const show = (e: React.MouseEvent, title: string, rows: [string, string][]) =>
    setHover({ x: e.clientX, y: e.clientY, title, rows });
  const hide = () => setHover(null);

  const loopTop = teamY - 34;

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block", maxHeight: H }}
           role="img" aria-label={
             `Приток ${fmt(inflow)} SOL от ${summary.sources} адресов, ` +
             `внутри команды ${fmt(internal)} SOL, отток ${fmt(outflow)} SOL на ${summary.destinations} адресов`
           }>
        {/* Заголовки колонок — на своей строке, подписи потоков ниже */}
        <g fontSize="12" fill="var(--text-muted)" fontFamily="var(--sans)">
          <text x={colX[0]! - 30} y={20}>Источники · {summary.sources}</text>
          <text x={colX[1]! - 42} y={20}>Кошельки команды · {summary.members}</text>
          <text x={colX[2]! - 26} y={20}>Получатели · {summary.destinations}</text>
        </g>

        {/* Приток */}
        <path d={ribbon(colX[0]! + barW, inY, hIn, colX[1]!, inY, hIn)}
              fill="var(--mag-500)" opacity={0.7}
              onMouseMove={(e) => show(e, "Приток извне", [
                ["сумма", `${fmt(inflow)} SOL`], ["источников", String(summary.sources)],
              ])} onMouseLeave={hide} />

        {/* Отток */}
        <path d={ribbon(colX[1]! + barW, outY, hOut, colX[2]!, outY, hOut)}
              fill="var(--mag-300)" opacity={0.7}
              onMouseMove={(e) => show(e, "Отток наружу", [
                ["сумма", `${fmt(outflow)} SOL`], ["получателей", String(summary.destinations)],
              ])} onMouseLeave={hide} />

        {/* Внутренний оборот: дуга над колонкой команды. Тонкая линия со
            стрелкой, а не заливка — это перемещение, а не поток наружу. */}
        {internal > 0 && (
          <g onMouseMove={(e) => show(e, "Внутри команды", [
               ["сумма", `${fmt(internal)} SOL`], ["кошельков", String(summary.members)],
             ])} onMouseLeave={hide}>
            <path
              d={`M ${colX[1]! + 1} ${teamY} C ${colX[1]! - 46} ${loopTop}, ${colX[1]! + barW + 46} ${loopTop}, ${colX[1]! + barW - 1} ${teamY}`}
              fill="none" stroke="var(--mag-100)" strokeWidth={2.5} strokeLinecap="round"
              markerEnd="url(#loop-arrow)"
            />
            <text x={colX[1]! + barW / 2} y={loopTop + 6} textAnchor="middle"
                  fontSize="11" fill="var(--text-secondary)" fontFamily="var(--mono)">
              внутри {fmt(internal)} SOL
            </text>
          </g>
        )}

        <defs>
          <marker id="loop-arrow" viewBox="0 0 8 8" refX="6" refY="4"
                  markerWidth="5" markerHeight="5" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" fill="var(--mag-100)" />
          </marker>
        </defs>

        {/* Колонки: окрашена только команда — она субъект страницы */}
        <rect x={colX[0]} y={inY} width={barW} height={hIn} rx={3} fill="var(--text-muted)" />
        <rect x={colX[1]} y={teamY} width={barW} height={hTeam} rx={3} fill="var(--series-1)" />
        <rect x={colX[2]} y={outY} width={barW} height={hOut} rx={3} fill="var(--text-muted)" />

        {/* Значения прямо у потоков: цвет не остаётся единственным носителем */}
        <g fontSize="12" fill="var(--text-primary)" fontFamily="var(--mono)">
          <text x={(colX[0]! + barW + colX[1]!) / 2} y={inY - 8} textAnchor="middle">
            {fmt(inflow)} SOL
          </text>
          <text x={(colX[1]! + barW + colX[2]!) / 2} y={outY + hOut + 16} textAnchor="middle">
            {fmt(outflow)} SOL
          </text>
        </g>
      </svg>

      {hover && (
        <div className="tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
          <div className="t-title">{hover.title}</div>
          {hover.rows.map(([k, v]) => (
            <div className="t-row" key={k}><span>{k}</span><b>{v}</b></div>
          ))}
        </div>
      )}
    </>
  );
}
