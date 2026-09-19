/** @type {import('next').NextConfig} */
const nextConfig = {
  // Раздел 12.2 ТЗ: дашборд доступен только по VPN или SSH-туннелю,
  // без аутентификации наружу. Поэтому слушаем loopback и не
  // публикуем ничего в интернет.
  reactStrictMode: true,
  serverExternalPackages: ["pg"],
  output: "standalone",
};
export default nextConfig;
