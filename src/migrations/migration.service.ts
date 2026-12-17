// migration.service.ts
// Promote / rollback runs, the catalog, and the resync of the migration repo.
//   track "core" / "admin" -> pg/core on the core database
//   track "tenants"        -> pg/tenants on one tenant, or on every tenant with tenant "all"
//   any other track        -> pg/{tenant}, that tenant's own folder, on that tenant's database
// Version "z-order" runs every version of the folder's z-order.yaml (in reverse for rollback).
// Connections come only from shared-lib-pg: database.corePool() and database.tenantPool(id) (plain pg pools).
// Single-tenant (no tenants table): every target runs on the core database.

import type { Pool } from "pg";
import { CORE_TENANT_ID, isCoreTenant, type Database } from "shared-lib-pg";
import type { MigrationRepo } from "../shared/migration-repo.ts";
import {
  ADMIN_TRACK,
  ALL_TENANTS,
  CORE_TRACK_NAME,
  TENANTS_TRACK,
  Z_ORDER,
  type MigrationAction,
  type MigrationCatalogView,
  type MigrationRunView,
  type MigrationTrack,
  type ResyncView,
  type TargetResult,
} from "./migration.dto.ts";
import type { MigrationLog, MigrationLogFields } from "./migration.log.ts";
import { isZOrderRef, type MigrationOrder } from "./migration.order.ts";
import type { MigrationRunner } from "./migration.runner.ts";

/** A database a run goes to. */
type RunTarget = {
  pool: Pool;
  tenant: string;
  schema?: string;
};

type ResolvedTrack = {
  track: MigrationTrack;
  tenant: string | undefined;
};

/** tenants track: tenant is required; "all" means every tenant. */
function resolveTenantsTrack(tenant: string | undefined): ResolvedTrack {
  const tenantName = tenant?.trim() ?? "";
  if (tenantName === "") {
    throw new Error(
      'tenant is required for the tenants track: pass "all" for every tenant (e.g. /migration/tenants/:version/:action/all) or a tenant id',
    );
  }
  const lowerName = tenantName.toLowerCase();
  const resolvedTenant = lowerName === ALL_TENANTS ? undefined : tenantName;
  return { track: TENANTS_TRACK, tenant: resolvedTenant };
}

/** The z-order of pg/core only runs on core. */
function assertCoreZOrderTarget(
  action: MigrationAction,
  version: string,
  track: MigrationTrack,
  tenant: string | undefined,
): void {
  const isZOrder = isZOrderRef(version);
  if (track !== ADMIN_TRACK || !isZOrder) {
    return;
  }
  const tenantName = tenant?.trim() ?? "";
  const isOtherTenant = tenantName !== "" && !isCoreTenant(tenantName);
  if (isOtherTenant) {
    throw new Error(`core z-order only targets core (GET /migration/core/z-order/${action})`);
  }
}

function readResultTenants(results: TargetResult[]): string[] {
  const tenants: string[] = [];
  for (const result of results) {
    tenants.push(result.tenant);
  }
  return tenants;
}

export class MigrationService {
  private readonly database: Database;

  private readonly repo: MigrationRepo;

  private readonly order: MigrationOrder;

  private readonly runner: MigrationRunner;

  private readonly log: MigrationLog;

  constructor(database: Database, repo: MigrationRepo, order: MigrationOrder, runner: MigrationRunner, log: MigrationLog) {
    this.database = database;
    this.repo = repo;
    this.order = order;
    this.runner = runner;
    this.log = log;
  }

  /** Promote a version (or "z-order") of a track; tenant as in the file header. */
  PromoteService(track: string, version: string, tenant?: string): Promise<MigrationRunView> {
    return this.runAction("promote", track, version, tenant);
  }

  /** Roll back a version (or "z-order", newest first) of a track. */
  RollbackService(track: string, version: string, tenant?: string): Promise<MigrationRunView> {
    return this.runAction("rollback", track, version, tenant);
  }

  /** New tenant: promote every version of the tenants z-order on that tenant's database. */
  async PromoteZOrderService(tenant: string): Promise<MigrationRunView> {
    const fields: MigrationLogFields = { action: "promote", version: Z_ORDER, tenant, track: TENANTS_TRACK };
    this.log.Info(fields, "new tenant z-order begin");
    const view = await this.run("promote", Z_ORDER, tenant, TENANTS_TRACK);
    this.log.Info(fields, "new tenant z-order end");
    return view;
  }

  /** Pulls the repo, then lists { track, versions, actions } of tenants, core and every tenant folder. */
  async CatalogService(): Promise<MigrationCatalogView[]> {
    await this.repo.Pull();
    const tenantsCatalog = await this.order.CatalogForTrack(TENANTS_TRACK);
    const coreCatalog = await this.order.CatalogForTrack(ADMIN_TRACK);
    const tenantIds = this.database.tenantIds();
    const tenantList = [ALL_TENANTS, ...tenantIds];
    const views: MigrationCatalogView[] = [];
    const tenantsView = { track: TENANTS_TRACK, ...tenantsCatalog, list: tenantList };
    views.push(tenantsView);
    const coreView = { track: CORE_TRACK_NAME, ...coreCatalog };
    views.push(coreView);
    const folders = await this.order.ListTenantFolders();
    for (const folder of folders) {
      const folderCatalog = await this.order.CatalogForFolder(folder);
      const folderView = { track: folder, ...folderCatalog };
      views.push(folderView);
    }
    return views;
  }

  /** Deletes the local clone and clones the repo again. */
  async ResyncService(): Promise<ResyncView> {
    await this.repo.Reclone();
    return { message: "Migration repo re-cloned" };
  }

  private async runAction(
    action: MigrationAction,
    rawTrack: string,
    version: string,
    tenant: string | undefined,
  ): Promise<MigrationRunView> {
    const fields: MigrationLogFields = { action, version, tenant, track: rawTrack };
    try {
      const resolved = await this.resolveTrack(rawTrack, tenant);
      fields.tenant = resolved.tenant;
      fields.track = resolved.track;
      const beginFields: MigrationLogFields = { ...fields, schema: resolved.tenant, phase: "begin" };
      this.log.Info(beginFields, `processing migration ${action}`);
      const view = await this.run(action, version, resolved.tenant, resolved.track);
      const endFields: MigrationLogFields = { ...fields, schema: resolved.tenant, phase: "end" };
      this.log.Info(endFields);
      return view;
    } catch (error) {
      const failFields: MigrationLogFields = { ...fields, phase: "fail" };
      this.log.Error(failFields, "", error);
      throw error;
    }
  }

  /** Route :track -> track + tenant (see the file header). */
  private async resolveTrack(rawTrack: string, tenant: string | undefined): Promise<ResolvedTrack> {
    const trimmedTrack = rawTrack.trim();
    const trackName = trimmedTrack.toLowerCase();
    if (trackName === CORE_TRACK_NAME || trackName === ADMIN_TRACK) {
      return { track: ADMIN_TRACK, tenant };
    }
    if (trackName === TENANTS_TRACK) {
      return resolveTenantsTrack(tenant);
    }
    return this.resolveTenantFolderTrack(trimmedTrack, tenant);
  }

  /** /migration/{tenant}/... -> that tenant's folder pg/{tenant}, run on that tenant's database. */
  private async resolveTenantFolderTrack(trackName: string, tenant: string | undefined): Promise<ResolvedTrack> {
    if (trackName === "") {
      throw new Error("track/tenant is required");
    }
    const explicitTenant = tenant?.trim() ?? "";
    const isConflict = explicitTenant !== "" && explicitTenant.toLowerCase() !== trackName.toLowerCase();
    if (isConflict) {
      throw new Error(`conflicting tenant: path "${trackName}" already names a tenant (got tenant="${explicitTenant}")`);
    }
    const folder = await this.order.ResolveTenantFolder(trackName);
    return { track: folder, tenant: folder };
  }

  private async run(
    action: MigrationAction,
    version: string,
    tenant: string | undefined,
    track: MigrationTrack,
  ): Promise<MigrationRunView> {
    const folder = version.trim();
    await this.ready(action, folder, tenant);
    const fields: MigrationLogFields = { action, version: folder, tenant, track };
    this.log.Info(fields, tenant ? "start" : "start target=all");
    assertCoreZOrderTarget(action, folder, track, tenant);
    const targets = await this.readTargets(action, folder, track, tenant);
    const firstTarget = targets[0];
    const versions = await this.readVersions(action, folder, track, firstTarget?.tenant, firstTarget?.schema);
    const results = await this.runTargets(targets, versions, action, folder, track);
    const tenants = readResultTenants(results);
    const tenantText = tenants.join(",");
    this.log.Info(fields, `completed targets=${tenantText}`);
    const label = action === "promote" ? "Promote" : "Rollback";
    return { message: `${label} completed`, action, version: folder, track, versions, tenants, results };
  }

  /** Database known (single / multi-tenant) and the repo pulled. */
  private async ready(action: MigrationAction, version: string, tenant: string | undefined): Promise<void> {
    const fields: MigrationLogFields = { action, version, tenant };
    this.log.Info(fields, "ready begin");
    await this.database.init();
    await this.repo.Pull();
    const isMultiTenant = this.database.isMultiTenant;
    const schema = isMultiTenant ? undefined : this.database.schema;
    const readyFields: MigrationLogFields = { ...fields, schema };
    const mode = isMultiTenant ? "multi_tenant" : "single_db";
    this.log.Info(readyFields, `ready end mode=${mode}`);
  }

  private async readTargets(
    action: MigrationAction,
    version: string,
    track: MigrationTrack,
    tenant: string | undefined,
  ): Promise<RunTarget[]> {
    if (track === ADMIN_TRACK) {
      const adminFields: MigrationLogFields = { action, version, tenant, track };
      this.log.Info(adminFields, "target admin core db");
      const name = tenant?.trim() || CORE_TENANT_ID;
      const pool = this.database.corePool();
      const adminTarget = { pool, tenant: name };
      return [adminTarget];
    }
    const tenantName = tenant?.trim() ?? "";
    if (tenantName !== "") {
      const tenantTarget = await this.readTenantTarget(tenantName, action, version, track);
      return [tenantTarget];
    }
    if (track !== TENANTS_TRACK) {
      throw new Error(`tenant is required for folder pg/${track}`);
    }
    return this.readAllTenantTargets(action, version);
  }

  private async readTenantTarget(
    tenant: string,
    action: MigrationAction,
    version: string,
    track: MigrationTrack,
  ): Promise<RunTarget> {
    if (isCoreTenant(tenant)) {
      throw new Error("use /migration/core/... for the core database");
    }
    const fields: MigrationLogFields = { action, version, tenant, track };
    this.log.Info(fields, "target tenant");
    const pool = await this.readTenantPool(tenant);
    return { pool, tenant };
  }

  /** shared-lib-pg pool of a tenant; the core pool when single-tenant. Unknown tenant -> 404 TENANT_NOT_FOUND. */
  private async readTenantPool(tenant: string): Promise<Pool> {
    if (!this.database.isMultiTenant) {
      return this.database.corePool();
    }
    return this.database.tenantPool(tenant);
  }

  private async readAllTenantTargets(action: MigrationAction, version: string): Promise<RunTarget[]> {
    if (!this.database.isMultiTenant) {
      throw new Error("tenant migrations require a tenants table");
    }
    const tenantIds = this.database.tenantIds();
    if (tenantIds.length === 0) {
      throw new Error("[migration] no tenants to run against");
    }
    const tenantText = tenantIds.join(",");
    const fields: MigrationLogFields = { action, version, track: TENANTS_TRACK };
    this.log.Info(fields, `all targets tenants=${tenantText}`);
    const targets: RunTarget[] = [];
    for (const tenantId of tenantIds) {
      const target = await this.readTenantTarget(tenantId, action, version, TENANTS_TRACK);
      targets.push(target);
    }
    return targets;
  }

  /** [version], or the z-order versions of the track (newest first for rollback). */
  private async readVersions(
    action: MigrationAction,
    version: string,
    track: MigrationTrack,
    tenant: string | undefined,
    schema: string | undefined,
  ): Promise<string[]> {
    if (version === "") {
      throw new Error("version is required");
    }
    const isZOrder = isZOrderRef(version);
    if (!isZOrder) {
      return [version];
    }
    const fields: MigrationLogFields = { tenant, schema, track };
    const versions = await this.order.LoadTopVersionOrder(track, action, fields);
    const ordered = action === "rollback" ? versions.toReversed() : versions;
    const orderText = ordered.join(" → ");
    const orderFields: MigrationLogFields = { ...fields, action };
    this.log.Info(orderFields, `z-order ${orderText}`);
    return ordered;
  }

  private async runTargets(
    targets: RunTarget[],
    versions: string[],
    action: MigrationAction,
    version: string,
    track: MigrationTrack,
  ): Promise<TargetResult[]> {
    const results: TargetResult[] = [];
    const versionText = versions.join(",");
    for (const target of targets) {
      const fields: MigrationLogFields = { action, version, tenant: target.tenant, schema: target.schema, track };
      this.log.Info(fields, `run begin versions=${versionText}`);
      const ran = await this.runner.RunVersions(target.pool, versions, action, target.tenant, target.schema, track);
      this.log.Info(fields, "run end");
      const result = { tenant: target.tenant, schema: target.schema, versions: ran };
      results.push(result);
    }
    return results;
  }
}
