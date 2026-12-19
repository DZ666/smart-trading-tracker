import { NextResponse } from "next/server";
import { holdingsFor, saveHoldings } from "@/lib/links/queries";
import { fetchBalances } from "@/lib/links/rpc";

export const dynamic = "force-dynamic";

/** Сколько адресов проверяем за один вызов — три запроса на каждый. */
const MAX_PER_CALL = 120;

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json()) as { addresses?: string[]; refresh?: boolean };
  const all = (body.addresses ?? []).filter((a) => typeof a === "string").slice(0, MAX_PER_CALL);
  if (all.length === 0) return NextResponse.json({ holdings: [] });

  // Уже проверенные не перезапрашиваем: баланс живёт в общей таблице,
  // а не в запуске, и трогать RPC ради того, что уже знаем, незачем.
  const known = await holdingsFor(all);
  const fresh = body.refresh === true
    ? all
    : all.filter((a) => !known.some((k) => k.address === a));

  if (fresh.length > 0) {
    try {
      const balances = await fetchBalances(fresh);
      await saveHoldings(balances);
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 502 });
    }
  }

  return NextResponse.json({ holdings: await holdingsFor(all) });
}
