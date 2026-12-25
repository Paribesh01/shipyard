import { Controller, Get } from "@nestjs/common";
import { checkSystem } from "@shipyard/core";
import { config } from "./config.js";

@Controller("system")
export class SystemController {
  /** First-run checks: git, and whether the agent CLIs are installed and logged in. */
  @Get("check")
  check() {
    return checkSystem(config.bins);
  }
}
