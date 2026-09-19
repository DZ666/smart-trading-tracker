import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { BadEndpointError, JsonRpcProvider } from "./free/json-rpc.ts";

async function serve(handler: (req: unknown, res: import("node:http").ServerResponse) => void): Promise<{ url: string; close: () => void }> {
  const server: Server = createServer((req, res) => handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

test("сайт вместо RPC-эндпоинта распознаётся, а не выглядит лимитом", async () => {
  const s = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!DOCTYPE html><html><body>Solana RPCs and APIs</body></html>");
  });
  const rpc = new JsonRpcProvider(s.url, { maxRps: 50 });
  await assert.rejects(() => rpc.getSlot(), (err: Error) => {
    assert.ok(err instanceof BadEndpointError);
    assert.match(err.message, /вернул не JSON/);
    assert.match(err.message, /сайт провайдера вместо RPC-эндпоинта/);
    return true;
  });
  s.close();
});

test("битый ключ не ретраится пять раз", async () => {
  let hits = 0;
  const s = await serve((_req, res) => {
    hits++;
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
  });
  const rpc = new JsonRpcProvider(s.url, { maxRps: 50 });
  await assert.rejects(() => rpc.getSlot(), (err: Error) => {
    assert.ok(err instanceof BadEndpointError);
    assert.match(err.message, /ключ неверный/);
    return true;
  });
  assert.equal(hits, 1, "повторять запрос с плохим ключом бессмысленно");
  s.close();
});

test("ключ не утекает в текст ошибки", async () => {
  const s = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("nope");
  });
  const rpc = new JsonRpcProvider(`${s.url}/?api_key=SUPERSECRET123`, { maxRps: 50 });
  await assert.rejects(() => rpc.getSlot(), (err: Error) => {
    assert.ok(!err.message.includes("SUPERSECRET123"), "ключ не должен попасть в сообщение");
    return true;
  });
  s.close();
});
