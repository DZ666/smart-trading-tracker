import { createPrivateKey, createPublicKey, sign as nodeSign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { decodeBase58, encodeBase58 } from "@stt/decoders";

/**
 * Единственное место, где живёт приватный ключ (раздел 9 ТЗ).
 *
 * Сознательно без @solana/web3.js: процесс, держащий ключ, должен тянуть
 * как можно меньше чужого кода. Всё, что нужно, — ed25519-подпись, а она
 * есть в Node из коробки, и подстановка подписи в уже собранную
 * транзакцию, которую отдаёт агрегатор.
 */

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export class Keypair {
  private constructor(
    private readonly seed: Buffer,
    readonly publicKey: string,
  ) {}

  /**
   * Формат файла — как у solana-keygen: JSON-массив из 64 байт
   * (32 seed + 32 public key). Права должны быть 600.
   */
  static fromFile(path: string, requireStrictMode = true): Keypair {
    const mode = statSync(path).mode & 0o777;
    if (requireStrictMode && (mode & 0o077) !== 0) {
      throw new Error(
        `ключ ${path} доступен не только владельцу (права ${mode.toString(8)}). ` +
          `Раздел 9 ТЗ требует 600: chmod 600 ${path}`,
      );
    }
    const raw = JSON.parse(readFileSync(path, "utf8")) as number[];
    if (!Array.isArray(raw) || (raw.length !== 64 && raw.length !== 32)) {
      throw new Error(`ключ ${path}: ожидался JSON-массив из 64 или 32 байт`);
    }
    return Keypair.fromSecret(Uint8Array.from(raw));
  }

  static fromSecret(secret: Uint8Array): Keypair {
    const seed = Buffer.from(secret.subarray(0, 32));
    const priv = createPrivateKey({
      key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
      format: "der",
      type: "pkcs8",
    });
    const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
    const pub = Buffer.from(spki).subarray(SPKI_ED25519_PREFIX.length);
    return new Keypair(seed, encodeBase58(new Uint8Array(pub)));
  }

  sign(message: Uint8Array): Uint8Array {
    const priv = createPrivateKey({
      key: Buffer.concat([PKCS8_ED25519_PREFIX, this.seed]),
      format: "der",
      type: "pkcs8",
    });
    return new Uint8Array(nodeSign(null, Buffer.from(message), priv));
  }

  /** Ключ не должен попадать в логи даже случайно. */
  toString(): string {
    return `Keypair(${this.publicKey})`;
  }
  toJSON(): string {
    return this.toString();
  }
}

/** compact-u16 из формата транзакций Solana. */
function readCompactU16(buf: Buffer, offset: number): { value: number; size: number } {
  let value = 0;
  let size = 0;
  for (;;) {
    const byte = buf[offset + size];
    if (byte === undefined) throw new Error("compact-u16 за границей буфера");
    value |= (byte & 0x7f) << (7 * size);
    size++;
    if ((byte & 0x80) === 0) break;
    if (size > 3) throw new Error("compact-u16 слишком длинный");
  }
  return { value, size };
}

/**
 * Подставляет подпись в транзакцию, собранную агрегатором.
 * Формат: [compact-u16 количество подписей][подписи по 64 байта][сообщение].
 * Мы подписываем сообщение и кладём подпись в слот нашего аккаунта —
 * обычно нулевой, потому что мы же и fee payer.
 */
export function signSerializedTransaction(
  base64Tx: string,
  keypair: Keypair,
  signatureIndex = 0,
): string {
  const buf = Buffer.from(base64Tx, "base64");
  const { value: count, size } = readCompactU16(buf, 0);
  if (signatureIndex >= count) {
    throw new Error(`в транзакции ${count} слотов подписи, запрошен ${signatureIndex}`);
  }
  const sigStart = size + signatureIndex * 64;
  const messageStart = size + count * 64;
  const signature = keypair.sign(buf.subarray(messageStart));
  Buffer.from(signature).copy(buf, sigStart);
  return buf.toString("base64");
}

/** Первая подпись — это и есть signature транзакции в explorer. */
export function transactionSignature(base64Tx: string): string {
  const buf = Buffer.from(base64Tx, "base64");
  const { size } = readCompactU16(buf, 0);
  return encodeBase58(new Uint8Array(buf.subarray(size, size + 64)));
}

export { decodeBase58, encodeBase58 };
