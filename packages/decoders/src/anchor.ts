import { createHash } from "node:crypto";

/**
 * Раздел 4 ТЗ: декодируем по дискриминаторам инструкций, а не по логам.
 * Логи меняются между релизами программы, дискриминаторы — нет.
 * Anchor: sha256("global:<ix_name>")[0..8].
 */
export function anchorDiscriminator(ixName: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(`global:${ixName}`).digest().subarray(0, 8));
}

export function matchesDiscriminator(data: Uint8Array, disc: Uint8Array): boolean {
  if (data.length < 8) return false;
  for (let i = 0; i < 8; i++) if (data[i] !== disc[i]) return false;
  return true;
}

/** Анкоровский Borsh-ридер ровно в том объёме, который нужен для свопов. */
export class BorshReader {
  private offset = 8; // пропускаем дискриминатор

  constructor(private readonly data: Uint8Array) {}

  get rest(): number {
    return this.data.length - this.offset;
  }

  u64(): bigint {
    if (this.rest < 8) throw new RangeError("borsh: u64 за границей буфера");
    let value = 0n;
    for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(this.data[this.offset + i] as number);
    this.offset += 8;
    return value;
  }

  u8(): number {
    if (this.rest < 1) throw new RangeError("borsh: u8 за границей буфера");
    return this.data[this.offset++] as number;
  }

  string(): string {
    if (this.rest < 4) throw new RangeError("borsh: длина строки за границей буфера");
    const len =
      (this.data[this.offset] as number) |
      ((this.data[this.offset + 1] as number) << 8) |
      ((this.data[this.offset + 2] as number) << 16) |
      ((this.data[this.offset + 3] as number) << 24);
    this.offset += 4;
    if (this.rest < len) throw new RangeError("borsh: строка за границей буфера");
    const out = new TextDecoder().decode(this.data.subarray(this.offset, this.offset + len));
    this.offset += len;
    return out;
  }
}
