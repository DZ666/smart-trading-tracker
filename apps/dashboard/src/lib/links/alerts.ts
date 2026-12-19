import { query } from "@/lib/db";
import { extractCreatedMints, extractTransfers, programsOf } from "./extract";
import { getTransactions, signaturesFor } from "./rpc";

/**
 * Уведомления по объектам, прошедшим ручной аудит.
 *
 * Источник — опрос RPC, а не подписка индексера. Индексер слушает
 * accountInclude по DEX-программам и трогать его нельзя; к тому же
 * самое ценное событие — создание токена — идёт через System и Token
 * Program и в его фильтр всё равно не попадает.
 *
 * Опрос идёт от курсора: у каждого объекта хранится подпись, на которой
 * остановился прошлый проход. Это превращает «перечитать всю историю»
 * в «посмотреть, что нового», то есть в единицы запросов на объект.
 */

export type SubjectRole = "creator" | "treasury" | "mint";
export type AlertKind = "new_mint" | "outflow" | "migration" | "creator_sell";

/**
 * Настройки на объект, а не общие: у одной казны крупным считается уход
 * 50 SOL, у другой 0.5 — общий порог врёт для обеих.
 */
export interface SubjectEvents {
  new_mint?: boolean;
  migration?: boolean;
  /** Порог в лампортах; 0 или отсутствие — событие выключено. */
  outflow_min?: number;
  creator_sell_min?: number;
}

export interface Subject {
  address: string;
  role: SubjectRole;
  label: string | null;
  events: SubjectEvents;
  active: boolean;
  cursor_sig: string | null;
  checked_at: string | null;
}

/** Разумные значения по ролям — чтобы объект работал сразу после добавления. */
export const DEFAULT_EVENTS: Record<SubjectRole, SubjectEvents> = {
  creator: { new_mint: true, creator_sell_min: 1_000_000_000 },
  treasury: { outflow_min: 1_000_000_000, new_mint: true },
  mint: { migration: true, creator_sell_min: 1_000_000_000 },
};

export const listSubjects = (): Promise<Subject[]> =>
  query<Subject>(
    `SELECT address, role, label, events, active, cursor_sig, checked_at::text
       FROM link_subject ORDER BY active DESC, added_at DESC LIMIT 300`,
  );

export const addSubject = (
  address: string,
  role: SubjectRole,
  label: string | null,
  events?: SubjectEvents,
): Promise<unknown> =>
  query(
    `INSERT INTO link_subject (address, role, label, events)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (address) DO UPDATE
        SET role   = EXCLUDED.role,
            label  = COALESCE(EXCLUDED.label, link_subject.label),
            events = EXCLUDED.events,
            active = true`,
    [address, role, label, JSON.stringify(events ?? DEFAULT_EVENTS[role])],
  );

export const updateSubject = (
  address: string,
  patch: { events?: SubjectEvents; active?: boolean; label?: string | null },
): Promise<unknown> =>
  query(
    `UPDATE link_subject
        SET events = COALESCE($2::jsonb, events),
            active = COALESCE($3, active),
            label  = COALESCE($4, label)
      WHERE address = $1`,
    [
      address,
      patch.events === undefined ? null : JSON.stringify(patch.events),
      patch.active ?? null,
      patch.label ?? null,
    ],
  );

export const removeSubject = (address: string): Promise<unknown> =>
  query(`DELETE FROM link_subject WHERE address = $1`, [address]);

// ------------------------------------------------------------------ лента

export interface AlertRow {
  id: string;
  address: string;
  kind: AlertKind;
  mint: string | null;
  counterpart: string | null;
  lamports: string | null;
  signature: string | null;
  happened_at: string | null;
  detected_at: string;
  seen: boolean;
  label: string | null;
}

export const listAlerts = (limit = 200): Promise<AlertRow[]> =>
  query<AlertRow>(
    `SELECT a.id::text, a.address, a.kind, a.mint, a.counterpart,
            a.lamports::text, a.signature,
            a.happened_at::text, a.detected_at::text, a.seen,
            s.label
       FROM link_alert a
       LEFT JOIN link_subject s ON s.address = a.address
      ORDER BY a.seen, a.detected_at DESC
      LIMIT $1`,
    [limit],
  );

export const markSeen = (id: string | null): Promise<unknown> =>
  id === null
    ? query(`UPDATE link_alert SET seen = true WHERE NOT seen`)
    : query(`UPDATE link_alert SET seen = true WHERE id = $1`, [id]);

/** Запись события. Дубликат молча отбрасывается уникальным индексом. */
async function emit(a: {
  address: string;
  kind: AlertKind;
  mint?: string | null;
  counterpart?: string | null;
  lamports?: bigint | null;
  signature?: string | null;
  happenedAt?: Date | null;
  detail?: Record<string, unknown>;
}): Promise<void> {
  await query(
    `INSERT INTO link_alert
       (address, kind, mint, counterpart, lamports, signature, happened_at, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
     ON CONFLICT DO NOTHING`,
    [
      a.address, a.kind, a.mint ?? null, a.counterpart ?? null,
      a.lamports === null || a.lamports === undefined ? null : a.lamports.toString(),
      a.signature ?? null, a.happenedAt ?? null, JSON.stringify(a.detail ?? {}),
    ],
  );
}

// ------------------------------------------------------------------ опрос

/** Сколько свежих подписей смотреть на объект за проход. */
const SCAN_LIMIT = 60;

/**
 * Один проход по объекту: новые токены и крупные уходы.
 *
 * Миграции и продажи берутся не отсюда, а из таблиц, которые наполняет
 * индексер: лезть за ними в RPC значило бы разбирать свопы вручную,
 * повторяя уже написанное.
 */
async function scanChain(s: Subject): Promise<number> {
  const wantMint = s.events.new_mint === true;
  const outMin = BigInt(s.events.outflow_min ?? 0);
  if (!wantMint && outMin <= 0n) return 0;

  const sigs = await signaturesFor(s.address, { limit: SCAN_LIMIT });
  if (sigs.length === 0) return 0;

  // Всё до известной подписи уже разобрано прошлым проходом.
  const stop = s.cursor_sig;
  const fresh = stop === null ? sigs : sigs.slice(0, sigs.findIndex((x) => x.signature === stop) === -1
    ? sigs.length
    : sigs.findIndex((x) => x.signature === stop));
  if (fresh.length === 0) {
    await query(`UPDATE link_subject SET checked_at = now() WHERE address = $1`, [s.address]);
    return 0;
  }

  const txs = await getTransactions(fresh.map((x) => x.signature));
  let found = 0;

  for (let i = 0; i < txs.length; i++) {
    const tx = txs[i];
    const sig = fresh[i]?.signature;
    if (!tx || sig === undefined) continue;

    if (wantMint) {
      for (const m of extractCreatedMints(tx, programsOf(tx))) {
        if (m.creator !== s.address) continue;
        await emit({
          address: s.address, kind: "new_mint", mint: m.mint, signature: sig,
          happenedAt: m.blockTime, detail: { launchpad: m.launchpad },
        });
        found++;
      }
    }

    if (outMin > 0n) {
      for (const t of extractTransfers(sig, tx)) {
        if (t.src !== s.address || t.amount < outMin) continue;
        await emit({
          address: s.address, kind: "outflow", counterpart: t.dst,
          lamports: t.amount, signature: sig, happenedAt: t.blockTime,
        });
        found++;
      }
    }
  }

  await query(
    `UPDATE link_subject SET cursor_sig = $2, checked_at = now() WHERE address = $1`,
    [s.address, sigs[0]?.signature ?? s.cursor_sig],
  );
  return found;
}

/** Миграции и продажи создателем — из таблиц индексера, без RPC. */
async function scanTables(subjects: readonly Subject[]): Promise<number> {
  let found = 0;

  const mints = subjects.filter((s) => s.role === "mint" && s.events.migration === true);
  if (mints.length > 0) {
    const rows = await query<{ mint: string; migrated_at: Date; migrated_to: string | null }>(
      `SELECT mint, migrated_at, migrated_to FROM token
        WHERE mint = ANY($1::text[]) AND migrated_at IS NOT NULL`,
      [mints.map((s) => s.address)],
    );
    for (const r of rows) {
      await emit({
        address: r.mint, kind: "migration", mint: r.mint,
        happenedAt: r.migrated_at, detail: { to: r.migrated_to },
      });
      found++;
    }
  }

  const sellers = subjects.filter((s) => (s.events.creator_sell_min ?? 0) > 0);
  for (const s of sellers) {
    const min = BigInt(s.events.creator_sell_min ?? 0);
    // Для роли mint интересны продажи создателем ЭТОГО токена, для
    // роли creator — продажи этим кошельком чего угодно своего.
    const rows = s.role === "mint"
      ? await query<{ signature: string; mint: string; wallet: string; sol_amount: string; block_time: Date }>(
          `SELECT t.signature, t.mint, t.wallet, t.sol_amount::text, t.block_time
             FROM trade t JOIN token tk ON tk.mint = t.mint
            WHERE t.mint = $1 AND t.side = 'sell' AND t.wallet = tk.creator
              AND t.sol_amount >= $2
            ORDER BY t.block_time DESC LIMIT 20`,
          [s.address, min.toString()],
        )
      : await query<{ signature: string; mint: string; wallet: string; sol_amount: string; block_time: Date }>(
          `SELECT t.signature, t.mint, t.wallet, t.sol_amount::text, t.block_time
             FROM trade t JOIN token tk ON tk.mint = t.mint AND tk.creator = $1
            WHERE t.wallet = $1 AND t.side = 'sell' AND t.sol_amount >= $2
            ORDER BY t.block_time DESC LIMIT 20`,
          [s.address, min.toString()],
        );

    for (const r of rows) {
      await emit({
        address: s.address, kind: "creator_sell", mint: r.mint,
        counterpart: r.wallet, lamports: BigInt(r.sol_amount),
        signature: r.signature, happenedAt: r.block_time,
      });
      found++;
    }
  }

  return found;
}

/** Что вышло по каждому объекту — чтобы пустая лента была объяснимой. */
export interface PollReport {
  address: string;
  found: number;
  note: string | null;
}

/**
 * Полный проход.
 *
 * Возвращает не только число событий, но и причину по каждому объекту.
 * Молча проглоченная ошибка выглядит как «ничего не происходит», и
 * отличить её от «действительно тихо» снаружи невозможно.
 */
export async function pollOnce(): Promise<{ found: number; report: PollReport[] }> {
  const all = await listSubjects();
  const subjects = all.filter((s) => s.active);
  const report: PollReport[] = [];

  if (subjects.length === 0) {
    return {
      found: 0,
      report: all.length === 0
        ? [{ address: "—", found: 0, note: "объектов нет" }]
        : [{ address: "—", found: 0, note: "все объекты на паузе" }],
    };
  }

  let found = 0;

  for (const s of subjects) {
    let note: string | null = null;
    let got = 0;

    try {
      got += await scanTables([s]);
    } catch (err) {
      note = `таблицы: ${String(err)}`;
    }

    try {
      // Объект, который не отвечает, не должен останавливать остальные.
      got += await scanChain(s);
    } catch (err) {
      note = note === null ? `RPC: ${String(err)}` : `${note}; RPC: ${String(err)}`;
    }

    if (note === null && got === 0) note = await explainSilence(s);
    found += got;
    report.push({ address: s.address, found: got, note });
  }

  return { found, report };
}

/**
 * Почему по объекту ничего нет. Пустая лента бывает по трём причинам, и
 * только одна из них — «действительно тихо».
 */
async function explainSilence(s: Subject): Promise<string> {
  const events =
    (s.events.new_mint === true ? 1 : 0)
    + (s.events.migration === true ? 1 : 0)
    + ((s.events.outflow_min ?? 0) > 0 ? 1 : 0)
    + ((s.events.creator_sell_min ?? 0) > 0 ? 1 : 0);
  if (events === 0) return "все события выключены";

  if (s.role === "mint") {
    const rows = await query<{ creator: string; migrated_at: Date | null }>(
      `SELECT creator, migrated_at FROM token WHERE mint = $1`,
      [s.address],
    );
    if (rows.length === 0) {
      return "токена нет в базе — миграцию и продажи считать не по чему; "
        + "их наполняет индексер, а этот минт он не видел";
    }
    if (s.events.new_mint === true) {
      return "для минта «запуск» не срабатывает: токен не создаёт сам себя — сними галочку";
    }
    if (rows[0]?.migrated_at === null) return "токен ещё не мигрировал, продаж выше порога нет";
  }

  return "нового нет";
}

// ------------------------------------------------------------------ воркер

declare global {
  // eslint-disable-next-line no-var
  var __sttAlertTimer: ReturnType<typeof setInterval> | undefined;
}

const intervalMs = (): number => {
  const raw = Number(process.env["LINK_ALERT_INTERVAL_MS"]);
  return Number.isFinite(raw) && raw >= 60_000 ? raw : 300_000;
};

/**
 * Фоновый опрос. Таймер на globalThis, иначе горячая перезагрузка
 * оставляет их по одному на каждую пересборку.
 */
export function startAlertPoller(): void {
  if (globalThis.__sttAlertTimer !== undefined) return;
  globalThis.__sttAlertTimer = setInterval(() => {
    void pollOnce().catch(() => undefined);
  }, intervalMs());
}

export function stopAlertPoller(): void {
  if (globalThis.__sttAlertTimer === undefined) return;
  clearInterval(globalThis.__sttAlertTimer);
  globalThis.__sttAlertTimer = undefined;
}

export const pollerRunning = (): boolean => globalThis.__sttAlertTimer !== undefined;
export const pollerIntervalMs = intervalMs;
