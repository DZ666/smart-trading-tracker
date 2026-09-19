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
      <SignalFeed initial={initial} />
    </>
  );
}
