import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Проверка перед infra:up. Нужна потому, что compose при незапущенном
 * Docker Desktop выдаёт сообщение про несуществующий именованный пайп —
 * по нему невозможно догадаться, что делать. А спотыкаться об это
 * приходится после каждой перезагрузки Windows.
 */
const FIX = {
  win32: [
    "Запусти Docker Desktop и дождись, пока иконка в трее перестанет крутиться.",
    "Проверить: docker version — в выводе должен появиться раздел Server.",
  ],
  darwin: [
    "Запусти Docker Desktop (или colima start, если используешь его).",
    "Проверить: docker version — в выводе должен появиться раздел Server.",
  ],
  linux: [
    "sudo systemctl start docker",
    "Если docker вообще не установлен — поставь docker и docker-compose-plugin.",
  ],
};

function fail(title, lines) {
  console.error(`\n  ${title}\n`);
  for (const line of lines) console.error(`    ${line}`);
  console.error(
    "\n  Без Docker можно работать только офлайн-частью: этап 0 (ресёрч на Dune)\n" +
      "  БД не требует. Всё остальное — индексер, кластеризация, скоринг,\n" +
      "  бэктест, дашборд — читает и пишет Postgres.\n",
  );
  process.exit(1);
}

try {
  await run("docker", ["version", "--format", "{{.Server.Version}}"]);
} catch (err) {
  const message = String(err instanceof Error ? err.message : err);
  if (message.includes("ENOENT")) {
    fail("Docker не установлен.", [
      "Windows и macOS: поставь Docker Desktop (на Windows — с бэкендом WSL2).",
      "Postgres и Redis поднимать больше нечем: официальной сборки Redis под Windows нет.",
    ]);
  }
  fail("Docker установлен, но движок не отвечает.", FIX[process.platform] ?? FIX.linux);
}
