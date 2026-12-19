import { NextResponse } from "next/server";
import { listWatch } from "@/lib/links/queries";
import { acknowledgeWatch, checkWatched } from "@/lib/links/watch";

export const dynamic = "force-dynamic";

/**
 * Проверка наблюдаемых адресов.
 *
 * Фронт присылает адреса по одному и показывает, какой сейчас идёт:
 * пачкой это выглядело как зависание, потому что первый же медленный
 * адрес прятал за собой все остальные.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json().catch(() => ({}))) as { addresses?: string[] };
  const addresses = body.addresses?.length
    ? body.addresses
    : (await listWatch()).map((w) => w.address);

  try {
    const checks = await checkWatched(addresses);
    return NextResponse.json({
      checked: checks.map((c) => ({
        address: c.address,
        moved: c.moved,
        problem: c.problem,
      })),
      watch: await listWatch(),
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** Сигнал отработан — снять флаг и взять текущий остаток за новую базу. */
export async function DELETE(req: Request): Promise<NextResponse> {
  const address = new URL(req.url).searchParams.get("address");
  if (!address) return NextResponse.json({ error: "нужен address" }, { status: 400 });
  await acknowledgeWatch(address);
  return NextResponse.json({ ok: true });
}
