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
          <b>stt</b>
          <Link href="/data">Данные</Link>
          <Link href="/">Кластеры</Link>
          <Link href="/signals">Лента сигналов</Link>
          <Link href="/positions">Позиции и PnL</Link>
          <Link href="/backtest">Бэктест</Link>
          <span className="muted" style={{ marginLeft: "auto" }}>
            только через VPN или SSH-туннель
          </span>
        </nav>
        <main>{children}</main>
      </body>
    </html>
  );
}
