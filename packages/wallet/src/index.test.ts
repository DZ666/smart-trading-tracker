import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createPublicKey, createPrivateKey, verify } from "node:crypto";
import { Keypair, signSerializedTransaction, transactionSignature, decodeBase58 } from "./index.ts";

test("ключ из seed даёт валидный публичный ключ и подпись", () => {
  const seed = randomBytes(32);
  const kp = Keypair.fromSecret(new Uint8Array(seed));
  assert.equal(decodeBase58(kp.publicKey).length, 32);

  const msg = Buffer.from("привет, солана");
  const sig = kp.sign(new Uint8Array(msg));
  const pub = createPublicKey(
    createPrivateKey({
      key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
      format: "der",
      type: "pkcs8",
    }),
  );
  assert.equal(verify(null, msg, pub, Buffer.from(sig)), true);
});

test("ключ не утекает в логи через toString", () => {
  const kp = Keypair.fromSecret(new Uint8Array(randomBytes(32)));
  assert.match(String(kp), /^Keypair\([1-9A-HJ-NP-Za-km-z]+\)$/);
  assert.equal(JSON.stringify({ kp }).includes("Keypair("), true);
});

test("подпись подставляется в сериализованную транзакцию", () => {
  const kp = Keypair.fromSecret(new Uint8Array(randomBytes(32)));
  const message = randomBytes(120);
  const tx = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), message]);
  const signed = signSerializedTransaction(tx.toString("base64"), kp);
  const out = Buffer.from(signed, "base64");

  assert.notDeepEqual(out.subarray(1, 65), Buffer.alloc(64));
  assert.deepEqual(out.subarray(65), message);
  assert.equal(decodeBase58(transactionSignature(signed)).length, 64);
});
