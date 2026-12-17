// migration.dto.ts
// Route schemas, names and result types of the migrations. The migration repo holds the SQL in
// pg/{folder}/{version}/{promote|rollback}/ with a z-order.yaml that lists the .sql files in order.

import { t } from "elysia";
import type { Static } from "shared-lib-pg";

export type MigrationAction = "promote" | "rollback";

/**
 * The pg/ folder a run reads:
 *   "admin"   -> pg/core     (core database)
 *   "tenants" -> pg/tenants  (shared by every tenant)
 *   any other -> pg/{tenant} (folder of one tenant, e.g. "local")
 */
export type MigrationTrack = "admin" | "tenants" | (string & {});

export const ADMIN_TRACK: MigrationTrack = "admin";

export const TENANTS_TRACK: MigrationTrack = "tenants";

/** Route name of the admin track: /migration/core/... */
export const CORE_TRACK_NAME = "core";

/** Version that means every version of the folder's z-order.yaml. */
export const Z_ORDER = "z-order";

/** Tenant that means every tenant (tenants track only). */
export const ALL_TENANTS = "all";

export class MigrationDto {
  static readonly VersionParamsSchema = t.Object({ track: t.String(), version: t.String() });

  static readonly TenantParamsSchema = t.Object({ track: t.String(), version: t.String(), tenant: t.String() });

  static readonly TenantQuerySchema = t.Object({ id: t.String() });
}

export type MigrationVersionParams = Static<typeof MigrationDto.VersionParamsSchema>;

export type MigrationTenantParams = Static<typeof MigrationDto.TenantParamsSchema>;

export type MigrationTenantQuery = Static<typeof MigrationDto.TenantQuerySchema>;

/** Versions and actions found in one pg/ folder ("z-order" is listed when a z-order.yaml applies). */
export type MigrationCatalog = {
  versions: string[];
  actions: MigrationAction[];
};

export type MigrationCatalogView = MigrationCatalog & {
  track: string;
  list?: string[];
};

export type VersionResult = {
  version: string;
  action: MigrationAction;
  files: string[];
};

export type TargetResult = {
  tenant: string;
  schema?: string;
  versions: VersionResult[];
};

export type MigrationRunView = {
  message: string;
  action: MigrationAction;
  version: string;
  track: MigrationTrack;
  versions: string[];
  tenants: string[];
  results: TargetResult[];
};

export type ResyncView = {
  message: string;
};
