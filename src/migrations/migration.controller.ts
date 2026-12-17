// migration.controller.ts
// Routes of the migrations (GET, the same paths as the migrations service):
//   /migration/catalog                             versions and actions of every pg/ folder
//   /migration/resync                              delete the clone and clone the repo again
//   /migration/:track/:version/promote[/:tenant]   run a version (or z-order)
//   /migration/:track/:version/rollback[/:tenant]
// A run can take long, so these requests get a long idle timeout.

import type { ResponseType } from "dff-util";
import type { Elysia } from "elysia";
import { keepRequestOpen, type ServerRequest } from "../shared/request-timeout.ts";
import { MigrationDto, type MigrationTenantParams, type MigrationVersionParams } from "./migration.dto.ts";
import type { MigrationService } from "./migration.service.ts";

type VersionContext = ServerRequest & { params: MigrationVersionParams };

type TenantContext = ServerRequest & { params: MigrationTenantParams };

export class MigrationController {
  private readonly service: MigrationService;

  constructor(service: MigrationService) {
    this.service = service;
  }

  async PromoteMigration(context: VersionContext): Promise<ResponseType> {
    keepRequestOpen(context);
    const params = context.params;
    const data = await this.service.PromoteService(params.track, params.version);
    return { status: 200, data };
  }

  async PromoteMigrationTenant(context: TenantContext): Promise<ResponseType> {
    keepRequestOpen(context);
    const params = context.params;
    const data = await this.service.PromoteService(params.track, params.version, params.tenant);
    return { status: 200, data };
  }

  async RollbackMigration(context: VersionContext): Promise<ResponseType> {
    keepRequestOpen(context);
    const params = context.params;
    const data = await this.service.RollbackService(params.track, params.version);
    return { status: 200, data };
  }

  async RollbackMigrationTenant(context: TenantContext): Promise<ResponseType> {
    keepRequestOpen(context);
    const params = context.params;
    const data = await this.service.RollbackService(params.track, params.version, params.tenant);
    return { status: 200, data };
  }

  async CatalogMigration(context: ServerRequest): Promise<ResponseType> {
    keepRequestOpen(context);
    const data = await this.service.CatalogService();
    return { status: 200, data };
  }

  async ResyncMigration(context: ServerRequest): Promise<ResponseType> {
    keepRequestOpen(context);
    const data = await this.service.ResyncService();
    return { status: 200, data };
  }

  register(app: Elysia): void {
    const promoteMigration = this.PromoteMigration.bind(this);
    const promoteMigrationTenant = this.PromoteMigrationTenant.bind(this);
    const rollbackMigration = this.RollbackMigration.bind(this);
    const rollbackMigrationTenant = this.RollbackMigrationTenant.bind(this);
    const catalogMigration = this.CatalogMigration.bind(this);
    const resyncMigration = this.ResyncMigration.bind(this);
    const versionOptions = { params: MigrationDto.VersionParamsSchema };
    const tenantOptions = { params: MigrationDto.TenantParamsSchema };
    app.get("/migration/catalog", catalogMigration);
    app.get("/migration/resync", resyncMigration);
    app.get("/migration/:track/:version/promote", versionOptions, promoteMigration);
    app.get("/migration/:track/:version/promote/:tenant", tenantOptions, promoteMigrationTenant);
    app.get("/migration/:track/:version/rollback", versionOptions, rollbackMigration);
    app.get("/migration/:track/:version/rollback/:tenant", tenantOptions, rollbackMigrationTenant);
  }
}
