import { NextResponse } from "next/server";
import { resumeRun } from "@/lib/links/registry";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    addAddresses?: number;
    addDepth?: number;
  };

  const res = await resumeRun(id, {
    addAddresses: Math.min(5000, Math.max(0, body.addAddresses ?? 500)),
    addDepth: Math.min(5, Math.max(0, body.addDepth ?? 0)),
  });

  if (!res) {
    return NextResponse.json(
      { error: "Запуск не найден или его снимок пуст" },
      { status: 404 },
    );
  }
  return NextResponse.json(res);
}
