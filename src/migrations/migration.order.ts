// migration.order.ts
// Reads the order of a run from the migration repo (repo dir pg/):
//   pg/{folder}/z-order.yaml (else pg/z-order.yaml)  version folders in order, for version "z-order"
//   pg/{folder}/{version}/{action}/z-order.yaml      .sql files of one version in order
// and the catalog (versions and actions) of every folder. Folder "core" is the admin track, "tenants" the shared
// tenants track, any other folder belongs to one tenant (e.g. "local").
// The YAML files are flat lists ("- 0001"), read by hand: a YAML parser would turn 0001 into the number 1.

import { join } from "node:path";
import { fileExists, listChildDirs, listChildNames } from "../shared/fs-util.ts";
import type { MigrationRepo } from "../shared/migration-repo.ts";
import { Z_ORDER, type MigrationAction, type MigrationCatalog, type MigrationTrack } from "./migration.dto.ts";
import type { MigrationLog, MigrationLogFields } from "./migration.log.ts";

const Z_ORDER_FILE = "z-order.yaml";

const ACTIONS: MigrationAction[] = ["promote", "rollback"];

const VERSION_NAME = /^[0-9A-Za-z._-]+$/;

const YAML_LIST_ITEM = /^-\s+(.+)$/;

const UNDERSCORES = /_/g;

/** Folder of the two shared tracks (the repo says "core", the routes say "admin" / "core"). */
const TRACK_FOLDERS: Record<string, string> = { admin: "core", tenants: "tenants" };

/** Folders of pg/ that are not a tenant folder. */
const RESERVED_FOLDERS = new Set(["core", "tenants"]);

type TopVersions = {
  versions: string[];
  source: string;
};

/** True when version means the z-order.yaml ("z-order" / "z_order", any case), not a version folder. */
export function isZOrderRef(version: string): boolean {
  const trimmed = version.trim();
  const lowerName = trimmed.toLowerCase();
  const name = lowerName.replace(UNDERSCORES, "-");
  return name === Z_ORDER;
}

function parseYamlNameList(text: string, path: string): string[] {
  const names: string[] = [];
  const lines = text.split("\n");
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const match = YAML_LIST_ITEM.exec(line);
    const name = match?.[1];
    if (name !== undefined) {
      const trimmedName = name.trim();
      names.push(trimmedName);
    }
  }
  if (names.length === 0) {
    throw new Error(`[migration] ${path} has no entries`);
  }
  return names;
}

async function readYamlList(path: string): Promise<string[]> {
  const file = Bun.file(path);
  const exists = await file.exists();
  if (!exists) {
    throw new Error(`[migration] missing ${path}`);
  }
  const text = await file.text();
  return parseYamlNameList(text, path);
}

/** Version folder name: letters, digits, "." "_" "-", not starting with "." (no ".." in a path). */
function assertVersion(version: string): string {
  const name = version.trim();
  const isValid = VERSION_NAME.test(name) && !name.startsWith(".");
  if (!isValid) {
    throw new Error(`Invalid migration version: ${version}`);
  }
  return name;
}

function assertVersions(versions: string[]): string[] {
  const names: string[] = [];
  for (const version of versions) {
    const name = assertVersion(version);
    names.push(name);
  }
  return names;
}

async function hasActionDir(dir: string): Promise<boolean> {
  const childNames = await listChildNames(dir);
  return childNames.includes("promote") || childNames.includes("rollback");
}

/** Version folders of dir: the child folders that have promote/ or rollback/. */
async function listVersionsInDir(dir: string): Promise<string[]> {
  const versions: string[] = [];
  const childDirs = await listChildDirs(dir);
  for (const name of childDirs) {
    const versionDir = join(dir, name);
    const hasAction = await hasActionDir(versionDir);
    if (hasAction) {
      versions.push(name);
    }
  }
  return versions;
}

function versionHasActionInDir(dir: string, version: string, action: MigrationAction): Promise<boolean> {
  const orderPath = join(dir, version, action, Z_ORDER_FILE);
  return fileExists(orderPath);
}

async function filterVersionsWithAction(dir: string, versions: string[], action: MigrationAction): Promise<string[]> {
  const found: string[] = [];
  for (const version of versions) {
    const hasAction = await versionHasActionInDir(dir, version, action);
    if (hasAction) {
      found.push(version);
    }
  }
  return found;
}

async function anyVersionHasAction(dir: string, versions: string[], action: MigrationAction): Promise<boolean> {
  for (const version of versions) {
    const hasAction = await versionHasActionInDir(dir, version, action);
    if (hasAction) {
      return true;
    }
  }
  return false;
}

async function hasZOrderFile(dir: string, pgDir: string): Promise<boolean> {
  const folderOrderPath = join(dir, Z_ORDER_FILE);
  const hasFolderOrder = await fileExists(folderOrderPath);
  if (hasFolderOrder) {
    return true;
  }
  const rootOrderPath = join(pgDir, Z_ORDER_FILE);
  return fileExists(rootOrderPath);
}

async function catalogForDir(dir: string, pgDir: string): Promise<MigrationCatalog> {
  const versions = await listVersionsInDir(dir);
  const actions: MigrationAction[] = [];
  for (const action of ACTIONS) {
    const hasAction = await anyVersionHasAction(dir, versions, action);
    if (hasAction) {
      actions.push(action);
    }
  }
  const hasZOrder = actions.length > 0 && (await hasZOrderFile(dir, pgDir));
  if (hasZOrder) {
    versions.push(Z_ORDER);
  }
  return { versions, actions };
}

export class MigrationOrder {
  private readonly repo: MigrationRepo;

  private readonly log: MigrationLog;

  constructor(repo: MigrationRepo, log: MigrationLog) {
    this.repo = repo;
    this.log = log;
  }

  /** pg/ folder of a track ("admin" -> pg/core, "tenants" -> pg/tenants, a tenant -> pg/{tenant}). */
  TrackDir(track: MigrationTrack): string {
    const folder = TRACK_FOLDERS[track] ?? track;
    return join(this.repo.pgDir, folder);
  }

  /** pg/{folder}/{version}/{action}. */
  VersionActionDir(track: MigrationTrack, version: string, action: MigrationAction): string {
    const trackDir = this.TrackDir(track);
    const versionName = assertVersion(version);
    return join(trackDir, versionName, action);
  }

  /** Path of {name}.sql in a version / action folder. */
  SqlFilePath(track: MigrationTrack, version: string, action: MigrationAction, name: string): string {
    const actionDir = this.VersionActionDir(track, version, action);
    return join(actionDir, `${name}.sql`);
  }

  /** Version folders of a track. */
  ListVersions(track: MigrationTrack): Promise<string[]> {
    const trackDir = this.TrackDir(track);
    return listVersionsInDir(trackDir);
  }

  /** Folders of pg/ other than core and tenants: one per tenant. */
  async ListTenantFolders(): Promise<string[]> {
    const folders: string[] = [];
    const childDirs = await listChildDirs(this.repo.pgDir);
    for (const name of childDirs) {
      const isReserved = RESERVED_FOLDERS.has(name);
      if (!isReserved) {
        folders.push(name);
      }
    }
    return folders;
  }

  /** pg/{tenant} folder of a tenant id (any case); throws when there is none. */
  async ResolveTenantFolder(tenant: string): Promise<MigrationTrack> {
    const trimmedTenant = tenant.trim();
    const wantedName = trimmedTenant.toLowerCase();
    const folders = await this.ListTenantFolders();
    for (const folder of folders) {
      const folderName = folder.toLowerCase();
      if (folderName === wantedName) {
        return folder;
      }
    }
    throw new Error(
      `[migration] no tenant folder pg/${tenant}: use /migration/tenants/:version/:action/${tenant} to run the shared tenants folder`,
    );
  }

  /** Catalog of a shared track (core / tenants). */
  CatalogForTrack(track: MigrationTrack): Promise<MigrationCatalog> {
    const trackDir = this.TrackDir(track);
    return catalogForDir(trackDir, this.repo.pgDir);
  }

  /** Catalog of a tenant folder (e.g. "local"). */
  CatalogForFolder(folder: string): Promise<MigrationCatalog> {
    const folderDir = join(this.repo.pgDir, folder);
    return catalogForDir(folderDir, this.repo.pgDir);
  }

  /** Version folders in z-order: the track's z-order.yaml, else pg/z-order.yaml, else a scan of the track. */
  async LoadTopVersionOrder(track: MigrationTrack, action: MigrationAction, fields: MigrationLogFields): Promise<string[]> {
    const trackDir = this.TrackDir(track);
    const topVersions = await this.resolveTopVersions(track, action);
    const versions = topVersions.versions;
    if (versions.length === 0) {
      throw new Error(`[migration] no ${action} versions under ${trackDir}`);
    }
    const orderText = versions.join(" → ");
    const logFields = { ...fields, action, track };
    this.log.Info(logFields, `top z-order.yaml ${topVersions.source} ${orderText}`);
    const missing: string[] = [];
    for (const version of versions) {
      const hasAction = await versionHasActionInDir(trackDir, version, action);
      if (!hasAction) {
        missing.push(version);
      }
    }
    if (missing.length > 0) {
      const missingText = missing.join(", ");
      throw new Error(
        `[migration] ${action} z-order lists versions with no ${track}/{version}/${action}/z-order.yaml: ${missingText}`,
      );
    }
    return versions;
  }

  /** .sql file names (without .sql) of one version in order: pg/{folder}/{version}/{action}/z-order.yaml. */
  async LoadSqlOrder(
    track: MigrationTrack,
    version: string,
    action: MigrationAction,
    fields: MigrationLogFields,
  ): Promise<string[]> {
    const actionDir = this.VersionActionDir(track, version, action);
    const orderPath = join(actionDir, Z_ORDER_FILE);
    const hasOrder = await fileExists(orderPath);
    if (!hasOrder) {
      const available = await this.ListVersions(track);
      const availableText = available.join(", ");
      const hint = available.length > 0 ? ` (versions: ${availableText})` : "";
      throw new Error(`[migration] ${action} track=${track} version=${version} missing ${orderPath}${hint}`);
    }
    const names = await readYamlList(orderPath);
    const orderText = names.join(" → ");
    const logFields = { ...fields, action, version, track };
    this.log.Info(logFields, `file order ${orderText}`);
    return names;
  }

  private async resolveTopVersions(track: MigrationTrack, action: MigrationAction): Promise<TopVersions> {
    const trackDir = this.TrackDir(track);
    const trackOrderPath = join(trackDir, Z_ORDER_FILE);
    const hasTrackOrder = await fileExists(trackOrderPath);
    if (hasTrackOrder) {
      const listed = await readYamlList(trackOrderPath);
      const versions = assertVersions(listed);
      return { versions, source: trackOrderPath };
    }
    const rootOrderPath = join(this.repo.pgDir, Z_ORDER_FILE);
    const hasRootOrder = await fileExists(rootOrderPath);
    if (hasRootOrder) {
      const listed = await readYamlList(rootOrderPath);
      const checked = assertVersions(listed);
      const inTrack = await filterVersionsWithAction(trackDir, checked, action);
      if (inTrack.length > 0) {
        return { versions: inTrack, source: rootOrderPath };
      }
    }
    const scanned = await listVersionsInDir(trackDir);
    const versions = await filterVersionsWithAction(trackDir, scanned, action);
    return { versions, source: `${trackDir} (scan)` };
  }
}
