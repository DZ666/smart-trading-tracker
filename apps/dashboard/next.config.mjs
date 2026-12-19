import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * .env лежит в корне монорепы, а Next читает только тот, что рядом с
 * приложением. Сервисы решают это через @stt/config, который ищет файл
 * вверх по дереву; дашборду тот пакет не нужен целиком, поэтому здесь
 * тот же поиск в несколько строк и без зависимостей.
 *
 * Без этого дашборд не видит ни RPC_HTTP_URL, ни RPC_MAX_RPS: вкладка
 * «Связи» молча уходит на публичный узел Solana с темпом 2 запроса в
 * секунду и упирается в его лимиты вместо оплаченного RPC.
 *
 * Значения из окружения не перетираем: явная переменная сильнее файла.
 */
function loadRootEnv() {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let up = 0; up < 5; up++) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) {
      for (const line of readFileSync(candidate, "utf8").split("\n")) {
        const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (!m || line.trimStart().startsWith("#")) continue;
        const key = m[1];
        if (process.env[key] !== undefined) continue;
        process.env[key] = m[2].replace(/^["']|["']$/g, "");
      }
      return candidate;
    }
    dir = dirname(dir);
  }
  return null;
}

const envFile = loadRootEnv();
if (envFile) console.log(`[dashboard] конфиг: ${envFile}`);
else console.warn("[dashboard] .env не найден — используются значения по умолчанию");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Раздел 12.2 ТЗ: дашборд доступен только по VPN или SSH-туннелю,
  // без аутентификации наружу. Поэтому слушаем loopback и не
  // публикуем ничего в интернет.
  reactStrictMode: true,
  serverExternalPackages: ["pg"],

  // standalone-бандл нужен только образу из infra/Dockerfile.dashboard.
  // Локально он бесполезен, а на Windows ещё и ломает сборку: Next
  // раскладывает зависимости симлинками, которые без Developer Mode
  // создать нельзя (EPERM -4048). Поэтому включается переменной,
  // а не по умолчанию.
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" } : {}),
};
export default nextConfig;
