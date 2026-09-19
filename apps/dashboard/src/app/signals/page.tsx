import Link from "next/link";
import { recentSignals } from "@/lib/queries";
import { SignalFeed } from "@/components/signal-feed";

export const dynamic = "force-dynamic";

export default async function SignalsPage() {
  const initial = await recentSignals(200);
  return (
    <>
      <h1>Лента сигналов</h1>
      <p className="sub">
        Все сигналы, включая отфильтрованные, с причиной отказа. Без отфильтрованных
        невозможно понять, фильтры спасают прибыль или режут её.
      </p>
      {initial.length === 0 && (
        <div className="empty">
          <p>Сигналов не было.</p>
          <p className="mono-sm">
            Трекер слушает только кошельки активных кластеров. Пока скоринг не выдал активный
            список, слушать нечего и сигналов не будет: <code>pnpm jobs:daily</code>.
            Состояние цепочки — на странице <Link href="/data">Данные</Link>.
          </p>
        </div>
      )}
      <SignalFeed initial={initial} />
    </>
  );
}
