import { NextResponse } from "next/server";
import { classifyAddress } from "@/lib/links/labels";
import { expandNode, isLive } from "@/lib/links/registry";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await ctx.params;
  const body = (await req.json()) as { address?: string; levels?: number };
  const address = (body.address ?? "").trim();
  const levels = Math.min(5, Math.max(1, body.levels ?? 1));

  const c = classifyAddress(address);
  if (!c.expandable) {
    return NextResponse.json({ error: c.stopReason ?? "этот узел не раскрывается" }, { status: 400 });
  }
  if (!isLive(id)) {
    return NextResponse.json(
      { error: "Запуск больше не в памяти — сделайте новый анализ от этого адреса" },
      { status: 409 },
    );
  }

  void expandNode(id, address, levels);
  return NextResponse.json({ ok: true });
}
