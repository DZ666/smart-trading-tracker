import { NextResponse } from "next/server";
import {
  addSubject, DEFAULT_EVENTS, listSubjects, removeSubject, updateSubject,
  type SubjectEvents, type SubjectRole,
} from "@/lib/links/alerts";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ subjects: await listSubjects(), defaults: DEFAULT_EVENTS });
}

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json().catch(() => ({}))) as {
    address?: string; role?: SubjectRole; label?: string;
    events?: SubjectEvents; active?: boolean; patch?: boolean;
  };
  if (!body.address) return NextResponse.json({ error: "нужен address" }, { status: 400 });

  if (body.patch === true) {
    await updateSubject(body.address, {
      events: body.events,
      active: body.active,
      label: body.label ?? null,
    });
  } else {
    await addSubject(body.address, body.role ?? "treasury", body.label ?? null, body.events);
  }
  return NextResponse.json({ subjects: await listSubjects() });
}

export async function DELETE(req: Request): Promise<NextResponse> {
  const address = new URL(req.url).searchParams.get("address");
  if (!address) return NextResponse.json({ error: "нужен address" }, { status: 400 });
  await removeSubject(address);
  return NextResponse.json({ ok: true });
}
