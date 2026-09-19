import { flowTransactions } from "@/lib/queries";

export const dynamic = "force-dynamic";

/** Транзакции за выбранным ребром графа: «через какие транзакции». */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const src = url.searchParams.get("src");
  const dst = url.searchParams.get("dst");
  if (!src || !dst) {
    return Response.json({ error: "нужны параметры src и dst" }, { status: 400 });
  }
  try {
    return Response.json({ transactions: await flowTransactions(src, dst) });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
