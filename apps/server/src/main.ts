import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { createDb, runMigrations } from "@shipyard/core";
import { AppModule } from "./app.module.js";
import { config } from "./config.js";

async function bootstrap() {
  const migrator = createDb(config.databaseUrl, 1);
  await runMigrations(migrator);
  await migrator.$client.end();

  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: config.corsOrigin.split(",") });
  app.enableShutdownHooks();
  await app.listen(config.port);
  console.log(`shipyard api on http://localhost:${config.port}`);
}

void bootstrap();
