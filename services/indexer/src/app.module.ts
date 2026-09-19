import { Module } from "@nestjs/common";
import { BackfillService } from "./backfill.service.js";
import { IngestService } from "./ingest.service.js";
import { MigrationWorker } from "./migration.worker.js";
import { ProvidersModule } from "./providers.module.js";
import { RolesWorker } from "./roles.worker.js";

@Module({
  imports: [ProvidersModule],
  providers: [IngestService, BackfillService, RolesWorker, MigrationWorker],
})
export class AppModule {}
