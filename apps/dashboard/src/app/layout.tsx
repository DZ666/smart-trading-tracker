import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "smart-trading-tracker",
  description: "Внутренний дашборд: разбор кластеров, сигналов и позиций",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <body>
        <nav>
          <span className="brand">smart-trading-tracker</span>
          <Link href="/data">Данные</Link>
          <Link href="/">Кластеры</Link>
          <Link href="/flows">Потоки денег</Link>
        <Link href="/links">Связи</Link>
          <Link href="/watch">Наблюдение</Link>
          <Link href="/signals">Сигналы</Link>
          <Link href="/positions">Позиции и PnL</Link>
          <Link href="/backtest">Бэктест</Link>
          <Link href="/glossary">Термины</Link>
          <span className="spacer" />
          <span className="note">доступ только через VPN или SSH-туннель</span>
        </nav>
        <main>{children}</main>
      </body>
    </html>
  );
}
