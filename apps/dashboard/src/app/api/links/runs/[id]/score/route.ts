import { NextResponse } from "next/server";
import { runEdges, runNodes } from "@/lib/links/queries";
import { getRun } from "@/lib/links/queries";
import { scoreNodes } from "@/lib/links/score";

export const dynamic = "force-dynamic";

/**
 * Скор одного адреса.
 *
 * Отдельным запросом, а не вместе со снимком: показывается скор того
 * узла, на который кликнули, и считать остальные — чистые потери.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await ctx.params;
  const address = new URL(req.url).searchParams.get("address");
  if (!address) return NextResponse.json({ error: "нужен address" }, { status: 400 });

  const run = await getRun(id);
  if (!run) return NextResponse.json({ error: "Запуск не найден" }, { status: 404 });

  const [nodes, edges] = await Promise.all([runNodes(id), runEdges(id)]);
  const node = nodes.find((n) => n.address === address);
  if (!node) return NextResponse.json({ error: "Узел не найден" }, { status: 404 });

  const scores = await scoreNodes(
    [{
      address: node.address, depth: node.depth, kind: node.kind, label: node.label,
      degree: node.degree, inLamports: BigInt(node.in_lamports),
      outLamports: BigInt(node.out_lamports), txCount: node.tx_count,
      firstAt: node.first_at ? new Date(node.first_at) : null,
      lastAt: node.last_at ? new Date(node.last_at) : null,
      expanded: node.expanded, stopReason: node.stop_reason, score: {},
    }],
    edges.map((e) => ({
      src: e.src, dst: e.dst, lamports: BigInt(e.lamports), transfers: e.transfers,
      hops: e.hops, via: e.via,
      firstAt: e.first_at ? new Date(e.first_at) : null,
      lastAt: e.last_at ? new Date(e.last_at) : null,
      signatures: e.signatures,
    })),
    run.root,
  ).catch(() => new Map());

  return NextResponse.json({ score: scores.get(address) ?? null });
}
