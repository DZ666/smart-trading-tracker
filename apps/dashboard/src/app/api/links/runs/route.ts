import { NextResponse } from "next/server";
import { listRuns } from "@/lib/links/queries";
import { DEFAULT_PARAMS, startRun } from "@/lib/links/registry";

export const dynamic = "force-dynamic";

/** Базовая проверка адреса: base58, 32–44 символа. */
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ runs: await listRuns(), defaults: DEFAULT_PARAMS });
}

export async function POST(req: Request): Promise<NextResponse> {
  const body = (await req.json()) as {
    address?: string;
    mode?: "quick" | "full";
    branchTopK?: number;
    branchMinShare?: number;
    maxDepth?: number;
    hubThreshold?: number;
    sigLimitPerAddress?: number;
    maxAddresses?: number;
    since?: string | null;
    until?: string | null;
    collapseTransit?: boolean;
  };

  const address = (body.address ?? "").trim();
  if (!BASE58.test(address)) {
    return NextResponse.json({ error: "Это не похоже на адрес Solana" }, { status: 400 });
  }

  const toEpoch = (v: string | null | undefined): number | null => {
    if (!v) return null;
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : Math.floor(t / 1000);
  };

  try {
    const quick = body.mode === "quick";
    const runId = await startRun(address, {
      ...(quick ? { mode: "quick" as const } : {}),
      ...(body.branchTopK !== undefined ? { branchTopK: Math.min(10, Math.max(1, body.branchTopK)) } : {}),
      ...(body.branchMinShare !== undefined
        ? { branchMinShare: Math.min(1, Math.max(0, body.branchMinShare)) }
        : {}),
      ...(body.maxDepth !== undefined ? { maxDepth: Math.min(12, Math.max(1, body.maxDepth)) } : {}),
      ...(body.hubThreshold !== undefined ? { hubThreshold: Math.max(2, body.hubThreshold) } : {}),
      ...(body.sigLimitPerAddress !== undefined
        ? { sigLimitPerAddress: Math.min(5000, Math.max(10, body.sigLimitPerAddress)) }
        : {}),
      ...(body.maxAddresses !== undefined ? { maxAddresses: Math.min(5000, Math.max(5, body.maxAddresses)) } : {}),
      since: toEpoch(body.since),
      until: toEpoch(body.until),
      ...(body.collapseTransit !== undefined ? { collapseTransit: body.collapseTransit } : {}),
    });
    return NextResponse.json({ runId });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
