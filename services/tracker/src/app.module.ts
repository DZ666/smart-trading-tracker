import { Module } from "@nestjs/common";
import { ActiveListService } from "./active-list.service.js";
import { DedupService } from "./dedup.service.js";
import { ProvidersModule } from "./providers.module.js";
import { TrackerService } from "./tracker.service.js";

@Module({
  imports: [ProvidersModule],
  providers: [ActiveListService, DedupService, TrackerService],
})
export class AppModule {}
