// migration.controller.ts
// Routes of the migrations (GET, the same paths as the migrations service):
//   /migration/catalog                             versions and actions of every pg/ folder
//   /migration/resync                              delete the clone and clone the repo again
//   /migration/:track/:version/promote[/:tenant]   run a version (or z-order)
//   /migration/:track/:version/rollback[/:tenant]
//   /migration-tenant?id=<tenant>                  promote the tenants z-order for one tenant (new tenant setup)
// A run can take long, so these requests get a long idle timeout.

import type { ResponseType } from "dff-util";
import type { Elysia } from "elysia";
import { keepRequestOpen, type ServerRequest } from "../shared/request-timeout.ts";
import {
  MigrationDto,
  TENANTS_TRACK,
  Z_ORDER,
  type MigrationTenantParams,
  type MigrationTenantQuery,
  type MigrationVersionParams,
} from "./migration.dto.ts";
import type { MigrationService } from "./migration.service.ts";

type VersionContext = ServerRequest & { params: MigrationVersionParams };

type TenantContext = ServerRequest & { params: MigrationTenantParams };

type TenantQueryContext = ServerRequest & { query: MigrationTenantQuery };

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

  /** New tenant setup: promote the tenants z-order for one tenant, e.g. GET /migration-tenant?id=acme */
  async PromoteTenant(context: TenantQueryContext): Promise<ResponseType> {
    keepRequestOpen(context);
    const tenant = context.query.id;
    const data = await this.service.PromoteService(TENANTS_TRACK, Z_ORDER, tenant);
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
    const promoteTenant = this.PromoteTenant.bind(this);
    const rollbackMigration = this.RollbackMigration.bind(this);
    const rollbackMigrationTenant = this.RollbackMigrationTenant.bind(this);
    const catalogMigration = this.CatalogMigration.bind(this);
    const resyncMigration = this.ResyncMigration.bind(this);
    const versionOptions = { params: MigrationDto.VersionParamsSchema };
    const tenantOptions = { params: MigrationDto.TenantParamsSchema };
    const tenantQueryOptions = { query: MigrationDto.TenantQuerySchema };
    app.get("/migration/catalog", catalogMigration);
    app.get("/migration/resync", resyncMigration);
    app.get("/migration-tenant", tenantQueryOptions, promoteTenant);
    app.get("/migration/:track/:version/promote", versionOptions, promoteMigration);
    app.get("/migration/:track/:version/promote/:tenant", tenantOptions, promoteMigrationTenant);
    app.get("/migration/:track/:version/rollback", versionOptions, rollbackMigration);
    app.get("/migration/:track/:version/rollback/:tenant", tenantOptions, rollbackMigrationTenant);
  }
}
