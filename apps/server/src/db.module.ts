import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createDb, type Db } from "@shipyard/core";
import { config } from "./config.js";

export const DB = Symbol("DB");

@Global()
@Module({
  providers: [{ provide: DB, useFactory: () => createDb(config.databaseUrl) }],
  exports: [DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationShutdown() {
    await this.db.$client.end();
  }
}
