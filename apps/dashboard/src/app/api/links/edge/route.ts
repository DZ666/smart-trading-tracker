import { NextResponse } from "next/server";
import { edgeTransfers } from "@/lib/links/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<NextResponse> {
  const url = new URL(req.url);
  const src = url.searchParams.get("src");
  const dst = url.searchParams.get("dst");
  if (!src || !dst) return NextResponse.json({ error: "нужны src и dst" }, { status: 400 });
  return NextResponse.json({ transfers: await edgeTransfers(src, dst) });
}
