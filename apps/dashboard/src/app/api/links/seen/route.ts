import { NextResponse } from "next/server";
import { forgetSeen, markSeen } from "@/lib/links/queries";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json()) as { address?: string };
  if (!body.address) return NextResponse.json({ error: "нужен address" }, { status: 400 });
  await markSeen(body.address);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request): Promise<NextResponse> {
  const address = new URL(req.url).searchParams.get("address");
  if (!address) return NextResponse.json({ error: "нужен address" }, { status: 400 });
  await forgetSeen(address);
  return NextResponse.json({ ok: true });
}
