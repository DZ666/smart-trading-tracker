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
