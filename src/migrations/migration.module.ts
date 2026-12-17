// migration.module.ts
// Migrations of the service (folder src/migrations): promote / rollback the SQL of the migration repo (pg/) on the
// core database and on tenant databases, with plain pg on shared-lib-pg's pools (database.corePool(),
// database.tenantPool(id)); no Drizzle. register() also starts the repo clone.
// No tenantPlugin: the target database comes from the route (track / tenant), not from x-tenant-id.
// New tenants are not auto-detected (no LISTEN/NOTIFY): promote the tenants z-order for a new tenant explicitly via
// GET /migration/tenants/z-order/promote/:tenant.

import { Elysia, type AnyElysia } from "elysia";
import type { Database, IModule } from "shared-lib-pg";
import { readMigrationRepo, type MigrationRepo } from "../shared/migration-repo.ts";
import { MigrationController } from "./migration.controller.ts";
import { MigrationLog } from "./migration.log.ts";
import { MigrationOrder } from "./migration.order.ts";
import { MigrationRunner } from "./migration.runner.ts";
import { MigrationService } from "./migration.service.ts";

export class MigrationModule implements IModule {
  private readonly repo: MigrationRepo;

  private readonly controller: MigrationController;

  constructor(database: Database) {
    this.repo = readMigrationRepo();
    const log = new MigrationLog(database);
    const order = new MigrationOrder(this.repo, log);
    const runner = new MigrationRunner(order, log);
    const service = new MigrationService(database, this.repo, order, runner, log);
    this.controller = new MigrationController(service);
  }

  register(app: AnyElysia): void {
    const routes = new Elysia({ name: "migration-routes" });
    this.controller.register(routes);
    app.use(routes);
    this.repo.Start();
  }
}
