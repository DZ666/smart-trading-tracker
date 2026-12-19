import { NextResponse } from "next/server";
import {
  listAlerts, markSeen, pollOnce, pollerIntervalMs, pollerRunning, startAlertPoller,
} from "@/lib/links/alerts";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  // Первый же запрос к ленте поднимает фоновый опрос: отдельного места
  // для старта у Next нет, а держать таймер вечно живым незачем.
  startAlertPoller();
  return NextResponse.json({
    alerts: await listAlerts(),
    poller: { running: pollerRunning(), intervalMs: pollerIntervalMs() },
  });
}

/** Опросить прямо сейчас, не дожидаясь таймера. */
export async function POST(): Promise<NextResponse> {
  try {
    const { found, report } = await pollOnce();
    return NextResponse.json({ found, report, alerts: await listAlerts() });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** Пометить прочитанным: без id — всё. */
export async function DELETE(req: Request): Promise<NextResponse> {
  const id = new URL(req.url).searchParams.get("id");
  await markSeen(id);
  return NextResponse.json({ ok: true });
}
