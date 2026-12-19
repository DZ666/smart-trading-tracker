import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseCsv } from './csv.js';

const REQUIRED: Record<string, string[]> = {
  'launches.csv': ['mint', 'creator', 'created_slot', 'created_at', 'symbol', 'migrated_at'],
  'roles.csv': ['mint', 'wallet', 'role', 'slot_delta', 'supply_pct', 'spent_sol'],
  'token_fate.csv': ['mint', 'peak_multiple', 'time_to_peak_sec', 'lifetime_sec', 'is_rug', 'volume_sol'],
  'edges_funding.csv': ['src', 'dst', 'weight', 'evidence_count'],
  'edges_cex.csv': ['src', 'dst', 'weight', 'evidence_count'],
  'edges_co_entry.csv': ['src', 'dst', 'weight', 'evidence_count'],
  'wallet_trades.csv': ['wallet', 'mint', 'side', 'sol_amount', 'token_amount', 'block_time'],
  'exclusions.csv': ['address']
};

export async function checkDataset(dir: string): Promise<string[]> {
  const problems: string[] = [];

  for (const [file, requiredHeaders] of Object.entries(REQUIRED)) {
    const filePath = `${dir}/${file}`;
    if (!existsSync(filePath)) {
      problems.push(`нет файла ${file}`);
      continue;
    }

    try {
      const csvData = await readFile(filePath, 'utf8');

      if (csvData.trim() === '') {
        problems.push(`${file}: файл пустой`);
        continue;
      }

      const rows = parseCsv(csvData);
      const headers = rows[0] ? Object.keys(rows[0]) : [];

      if (headers.length === 0) {
        problems.push(`${file}: нет строк данных`);
        continue;
      }

      for (const header of requiredHeaders) {
        if (!headers.includes(header)) {
          problems.push(`${file}: нет колонки ${header}`);
        }
      }
    } catch (error) {
      console.error(`Ошибка при чтении файла ${file}:`, error);
      problems.push(`ошибка при чтении файла ${file}`);
    }
  }

  return problems;
}
