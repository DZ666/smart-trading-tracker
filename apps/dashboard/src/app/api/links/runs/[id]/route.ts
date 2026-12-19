import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import {
  getRun, holdingsFor, runEdges, runNodes, seenFor, tokenCreators,
} from "@/lib/links/queries";
import { cancelRun, isLive } from "@/lib/links/registry";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx): Promise<NextResponse> {
  const { id } = await ctx.params;
  const run = await getRun(id);
  if (!run) return NextResponse.json({ error: "Запуск не найден" }, { status: 404 });

  const [nodes, edges] = await Promise.all([runNodes(id), runEdges(id)]);
  const addresses = nodes.map((n) => n.address);
  const creators = await tokenCreators(addresses).catch(() => new Map());
  const holdings = await holdingsFor(addresses).catch(() => []);
  const seen = await seenFor(addresses).catch(() => []);

  // Скоры здесь не считаются намеренно.
  //
  // Раньше они считались для всех узлов сразу, и это был самый дорогой
  // шаг открытия: тяжёлый запрос по истории торгов плюс перебор всех
  // рёбер на каждый узел — квадратичная работа, которая на схеме в
  // тысячу узлов занимает секунды. При этом показывается скор ровно
  // одного узла — того, на который кликнули. Теперь он и считается по
  // клику, отдельным запросом.

  return NextResponse.json({
    run: { ...run, live: isLive(id) },
    nodes,
    edges,

    creators: Object.fromEntries(creators),
    holdings: Object.fromEntries(holdings.map((h) => [h.address, h])),
    seen: Object.fromEntries(seen.map((x) => [x.address, x])),
    origin: originPath(run.root, edges),
  });
}

/**
 * Режим «откуда пришли деньги»: путь от стартового адреса назад по
 * переводам до самого раннего узла. Идём против направления стрелок,
 * на каждом шаге выбирая самое раннее входящее ребро.
 */
function originPath(root: string, edges: { src: string; dst: string; first_at: string | null }[]): string[] {
  const path = [root];
  const seen = new Set([root]);
  let current = root;

  for (let i = 0; i < 64; i++) {
    const incoming = edges
      .filter((e) => e.dst === current && !seen.has(e.src))
      .sort((a, b) => Date.parse(a.first_at ?? "") - Date.parse(b.first_at ?? ""));
    const next = incoming[0];
    if (!next) break;
    path.push(next.src);
    seen.add(next.src);
    current = next.src;
  }
  return path;
}

export async function PATCH(req: Request, ctx: Ctx): Promise<NextResponse> {
  const { id } = await ctx.params;
  const body = (await req.json()) as { saved?: boolean; title?: string; cancel?: boolean };

  if (body.cancel === true) {
    cancelRun(id);
    return NextResponse.json({ ok: true });
  }
  await query(
    `UPDATE link_run SET saved = COALESCE($2, saved), title = COALESCE($3, title) WHERE id = $1`,
    [id, body.saved ?? null, body.title ?? null],
  );
  return NextResponse.json({ ok: true });
}

/** Отбросить результат: снимок удаляется, найденные переводы остаются. */
export async function DELETE(_req: Request, ctx: Ctx): Promise<NextResponse> {
  const { id } = await ctx.params;
  cancelRun(id);
  await query(`DELETE FROM link_run WHERE id = $1`, [id]);
  return NextResponse.json({ ok: true });
}
