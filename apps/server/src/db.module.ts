import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createDb, GitHub, type Db } from "@shipyard/core";
import { config } from "./config.js";

export const DB = Symbol("DB");
export const GITHUB = Symbol("GITHUB");

@Global()
@Module({
  providers: [
    { provide: DB, useFactory: () => createDb(config.databaseUrl) },
    { provide: GITHUB, useFactory: () => new GitHub({ apiUrl: config.githubApiUrl }) },
  ],
  exports: [DB, GITHUB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationShutdown() {
    await this.db.$client.end();
  }
}
