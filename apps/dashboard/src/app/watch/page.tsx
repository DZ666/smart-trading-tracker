import { AlertFeed } from "@/components/alert-feed";
import { WatchPanel } from "@/components/watch-panel";

export const dynamic = "force-dynamic";

/**
 * Наблюдение — то, что накапливается между обходами.
 *
 * Обход отвечает на разовый вопрос и заканчивается. Ценность даёт не он,
 * а то, что от него остаётся: список оборотных кошельков, за которыми
 * стоит следить, и список адресов, которые следующему обходу смотреть не
 * надо. Оба списка живут здесь.
 */
export default function WatchPage(): React.ReactElement {
  return (
    <>
      <h1>Наблюдение</h1>
      <p className="muted" style={{ marginBottom: 16 }}>
        Оборотные кошельки под наблюдением и справочник адресов-перекрёстков.
      </p>
      <AlertFeed />
      <WatchPanel />
    </>
  );
}
