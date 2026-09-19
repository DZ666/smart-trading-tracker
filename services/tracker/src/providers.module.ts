import { Module } from "@nestjs/common";
import { config } from "@stt/config";
import { createRpcProvider, createStream, type RpcProvider } from "@stt/providers";
import { CONFIG, RPC, STREAM } from "./tokens.js";

@Module({
  providers: [
    { provide: CONFIG, useFactory: () => config() },
    { provide: RPC, useFactory: () => createRpcProvider() },
    { provide: STREAM, useFactory: (rpc: RpcProvider) => createStream(rpc), inject: [RPC] },
  ],
  exports: [CONFIG, RPC, STREAM],
})
export class ProvidersModule {}
