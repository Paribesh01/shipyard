import { Controller, Get, Module } from "@nestjs/common";
import { CardsController } from "./cards.controller.js";
import { DbModule } from "./db.module.js";
import { GitHubController } from "./github.controller.js";
import { SystemController } from "./system.controller.js";
import { EventsHub } from "./events/hub.service.js";
import { ReposController } from "./repos.controller.js";
import { WorkerService } from "./worker.service.js";

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { ok: true };
  }
}

@Module({
  imports: [DbModule],
  controllers: [HealthController, ReposController, CardsController, GitHubController, SystemController],
  providers: [EventsHub, WorkerService],
})
export class AppModule {}
