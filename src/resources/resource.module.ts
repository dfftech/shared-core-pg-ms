// resource.module.ts
// Resources of the service (folder src/resources): JSON content and media files from the migration repo clone
// (locales/, media/, theme/ ...). No database and no tenantPlugin. register() also starts the repo clone
// (shared with src/migrations, so it runs once).

import { Elysia, type AnyElysia } from "elysia";
import type { IModule } from "shared-lib-pg";
import { readMigrationRepo, type MigrationRepo } from "../shared/migration-repo.ts";
import { ResourceController } from "./resource.controller.ts";
import { ResourceService } from "./resource.service.ts";

export class ResourceModule implements IModule {
  private readonly repo: MigrationRepo;

  private readonly controller: ResourceController;

  constructor() {
    this.repo = readMigrationRepo();
    const service = new ResourceService(this.repo);
    this.controller = new ResourceController(service);
  }

  register(app: AnyElysia): void {
    const routes = new Elysia({ name: "resource-routes" });
    this.controller.register(routes);
    app.use(routes);
    this.repo.Start();
  }
}
