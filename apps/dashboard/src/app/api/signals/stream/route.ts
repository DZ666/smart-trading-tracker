import { query } from "@/lib/db";

export const dynamic = "force-dynamic";

interface Row { id: string }

/**
 * Поток свежих сигналов. Опрашиваем БД раз в секунду по курсору id:
  * LISTEN/NOTIFY выглядел бы красивее, но требует держать выделенное
 * соединение на каждого зрителя дашборда, а зрителей тут один-два.
 */
export function GET(): Response {
  const encoder = new TextEncoder();
  let lastId = 0;
  let timer: ReturnType<typeof setInterval>;

  const stream = new ReadableStream({
    start(controller) {
      const tick = async (): Promise<void> => {
        try {
          const rows = await query<Row & Record<string, unknown>>(
            `SELECT id::text, detected_at::text, kind, cluster_id, mint, acted, reject_reason,
                    latency_ms, wallets_in_window, clusters_in_mint
               FROM signal WHERE id > $1 ORDER BY id DESC LIMIT 100`,
            [lastId],
          );
          if (rows.length > 0) lastId = Math.max(...rows.map((r) => Number(r.id)));
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(rows)}\n\n`));
        } catch {
          controller.enqueue(encoder.encode(`data: []\n\n`));
        }
      };
      void tick();
      timer = setInterval(() => void tick(), 1000);
    },
    cancel() {
      clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
