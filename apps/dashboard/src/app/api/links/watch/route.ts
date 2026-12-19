import { NextResponse } from "next/server";
import { addWatch, listWatch, removeWatch } from "@/lib/links/queries";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ watch: await listWatch() });
}

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json()) as { address?: string; label?: string; runId?: string };
  if (!body.address) return NextResponse.json({ error: "нужен address" }, { status: 400 });
  await addWatch(body.address, body.label ?? null, body.runId ?? null);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request): Promise<NextResponse> {
  const address = new URL(req.url).searchParams.get("address");
  if (!address) return NextResponse.json({ error: "нужен address" }, { status: 400 });
  await removeWatch(address);
  return NextResponse.json({ ok: true });
}
