import { NextResponse } from "next/server";
import { listHubs, refreshHubs, setManualHub } from "@/lib/links/hubs";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ hubs: await listHubs() });
}

/** Ручная пометка «сервисный» из карточки узла, либо пересчёт частот. */
export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json().catch(() => ({}))) as {
    address?: string; manual?: boolean; note?: string; refresh?: boolean;
  };

  if (body.refresh) {
    await refreshHubs();
    return NextResponse.json({ ok: true, hubs: await listHubs() });
  }

  if (!body.address) return NextResponse.json({ error: "нужен address" }, { status: 400 });
  await setManualHub(body.address, body.manual ?? true, body.note ?? null);
  return NextResponse.json({ ok: true });
}
