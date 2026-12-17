// migration.module.ts
// Migrations of the service (folder src/migrations): promote / rollback the SQL of the migration repo (pg/) on the
// core database and on tenant databases, with plain pg on shared-lib-pg's pools (database.corePool(),
// database.tenantPool(id)); no Drizzle. register() also starts the repo clone and, when multi-tenant, the
// new-tenant watch (stopped when the app stops).
// No tenantPlugin: the target database comes from the route (track / tenant), not from x-tenant-id.

import { Elysia, type AnyElysia } from "elysia";
import type { Database, IModule } from "shared-lib-pg";
import { appConfig } from "../config.ts";
import { readMigrationRepo, type MigrationRepo } from "../shared/migration-repo.ts";
import { MigrationController } from "./migration.controller.ts";
import { MigrationLog } from "./migration.log.ts";
import { MigrationOrder } from "./migration.order.ts";
import { MigrationRunner } from "./migration.runner.ts";
import { MigrationService } from "./migration.service.ts";
import { MigrationTenantWatch } from "./migration.tenant-watch.ts";

export class MigrationModule implements IModule {
  private readonly repo: MigrationRepo;

  private readonly controller: MigrationController;

  private readonly tenantWatch: MigrationTenantWatch;

  constructor(database: Database) {
    this.repo = readMigrationRepo();
    const log = new MigrationLog(database);
    const order = new MigrationOrder(this.repo, log);
    const runner = new MigrationRunner(order, log);
    const service = new MigrationService(database, this.repo, order, runner, log);
    this.controller = new MigrationController(service);
    const isWatchEnabled = appConfig.db.isTenantEventsEnabled;
    this.tenantWatch = new MigrationTenantWatch(database, service, isWatchEnabled);
  }

  register(app: AnyElysia): void {
    const routes = new Elysia({ name: "migration-routes" });
    this.controller.register(routes);
    app.use(routes);
    const stopTenantWatch = this.tenantWatch.Stop.bind(this.tenantWatch);
    app.onStop(stopTenantWatch);
    this.repo.Start();
    this.tenantWatch.Start();
  }
}
