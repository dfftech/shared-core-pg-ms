// migration.runner.ts
// Runs migration versions on one database with plain pg (no Drizzle), on a connection of a shared-lib-pg pool
// (database.corePool() / database.tenantPool(id)):
//   - every version's z-order.yaml is read first, so a missing file fails before the database is touched
//   - ONE transaction for every version and .sql file of the run: BEGIN ... COMMIT, any failure rolls all of it back
//   - in the transaction: CREATE SCHEMA IF NOT EXISTS and SET LOCAL search_path to the target schema (given, or the
//     first entry of the connection's search_path), then each .sql file as one simple query (many statements allowed)
// The connection is closed after the run instead of going back to the pool, so session settings a .sql file
// changed (SET search_path, temp tables ...) never reach the other queries of the service.

import type { Pool, PoolClient } from "pg";
import { DEFAULT_SCHEMA, quoteIdentifier } from "shared-lib-pg";
import type { MigrationAction, MigrationTrack, VersionResult } from "./migration.dto.ts";
import type { MigrationLog, MigrationLogFields } from "./migration.log.ts";
import type { MigrationOrder } from "./migration.order.ts";

/** One version and its .sql files in order. */
type VersionStep = {
  version: string;
  files: string[];
};

/** Everything one run needs; currentVersion / currentFile / currentPath say where a failure happened. */
type RunPlan = {
  fields: MigrationLogFields;
  track: MigrationTrack;
  action: MigrationAction;
  schema: string | undefined;
  steps: VersionStep[];
  currentVersion: string;
  currentFile: string;
  currentPath: string;
};

type SearchPathRow = {
  search_path: string;
};

const WRAPPING_QUOTES = /^"|"$/g;

/** First schema of a search_path text; "$user" or empty -> public. */
function readFirstSchema(searchPath: string): string {
  const parts = searchPath.split(",");
  const firstPart = parts[0] ?? "";
  const trimmedPart = firstPart.trim();
  const schema = trimmedPart.replace(WRAPPING_QUOTES, "");
  if (schema === "" || schema === "$user") {
    return DEFAULT_SCHEMA;
  }
  return schema;
}

function readVersionList(plan: RunPlan): string {
  const versions: string[] = [];
  for (const step of plan.steps) {
    versions.push(step.version);
  }
  return versions.join(",");
}

function toVersionResults(plan: RunPlan): VersionResult[] {
  const results: VersionResult[] = [];
  for (const step of plan.steps) {
    const result = { version: step.version, action: plan.action, files: step.files };
    results.push(result);
  }
  return results;
}

/** SQL text of the file that failed, for the error log (best effort). */
async function readFailedSql(path: string): Promise<string | undefined> {
  if (path === "") {
    return undefined;
  }
  try {
    const file = Bun.file(path);
    return await file.text();
  } catch {
    return undefined;
  }
}

/** ROLLBACK that never throws: the connection is closed right after anyway. */
async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // The connection is broken; closing it ends the transaction on the server.
  }
}

export class MigrationRunner {
  private readonly order: MigrationOrder;

  private readonly log: MigrationLog;

  constructor(order: MigrationOrder, log: MigrationLog) {
    this.order = order;
    this.log = log;
  }

  /** Runs versions (in order) on one database inside ONE transaction; returns the files of every version. */
  async RunVersions(
    pool: Pool,
    versions: string[],
    action: MigrationAction,
    tenant: string | undefined,
    schema: string | undefined,
    track: MigrationTrack,
  ): Promise<VersionResult[]> {
    const fields: MigrationLogFields = { action, tenant, schema, track };
    const versionText = versions.join(" → ");
    this.log.Info(fields, `schema transaction begin versions=${versionText}`);
    const steps = await this.loadSteps(versions, fields, track, action);
    const plan: RunPlan = {
      fields,
      track,
      action,
      schema,
      steps,
      currentVersion: "",
      currentFile: "",
      currentPath: "",
    };
    try {
      await this.runInTransaction(pool, plan);
    } catch (error) {
      await this.logFailure(plan, error);
      throw error;
    }
    const versionList = readVersionList(plan);
    this.log.Transaction(plan.fields, "COMMIT", `versions=${versionList}`);
    return toVersionResults(plan);
  }

  private async loadSteps(
    versions: string[],
    fields: MigrationLogFields,
    track: MigrationTrack,
    action: MigrationAction,
  ): Promise<VersionStep[]> {
    const steps: VersionStep[] = [];
    for (const version of versions) {
      const versionFields = { ...fields, version };
      const files = await this.order.LoadSqlOrder(track, version, action, versionFields);
      const actionDir = this.order.VersionActionDir(track, version, action);
      this.log.Info(versionFields, `version planned files=${files.length} dir=${actionDir}`);
      const step = { version, files };
      steps.push(step);
    }
    return steps;
  }

  private async runInTransaction(pool: Pool, plan: RunPlan): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const versionList = readVersionList(plan);
      this.log.Transaction(plan.fields, "BEGIN TRANSACTION", `versions=${versionList}`);
      await this.prepareSchema(plan, client);
      for (const step of plan.steps) {
        await this.applyStep(plan, client, step);
      }
      await client.query("COMMIT");
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release(true);
    }
  }

  /** Target schema (given, or the first of search_path): created when missing and pinned for the transaction. */
  private async prepareSchema(plan: RunPlan, client: PoolClient): Promise<void> {
    let schema = plan.schema?.trim() ?? "";
    if (schema === "") {
      const result = await client.query<SearchPathRow>("SHOW search_path");
      const searchPath = result.rows[0]?.search_path ?? DEFAULT_SCHEMA;
      schema = readFirstSchema(searchPath);
    }
    plan.schema = schema;
    plan.fields.schema = schema;
    const schemaName = quoteIdentifier(schema);
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`);
    await client.query(`SET LOCAL search_path TO ${schemaName}`);
    this.log.Info(plan.fields, "schema ready (in transaction)");
  }

  private async applyStep(plan: RunPlan, client: PoolClient, step: VersionStep): Promise<void> {
    plan.currentVersion = step.version;
    const versionFields = { ...plan.fields, version: step.version };
    this.log.Info(versionFields, "version begin");
    for (const name of step.files) {
      await this.applySqlFile(plan, client, step.version, name);
    }
    this.log.Info(versionFields, "version applied");
  }

  /** One .sql file as one simple query (pg sends it as is, so it may hold many statements). */
  private async applySqlFile(plan: RunPlan, client: PoolClient, version: string, name: string): Promise<void> {
    const path = this.order.SqlFilePath(plan.track, version, plan.action, name);
    const fileName = `${name}.sql`;
    plan.currentFile = fileName;
    plan.currentPath = path;
    const fileFields: MigrationLogFields = { ...plan.fields, version, file: fileName };
    const file = Bun.file(path);
    const exists = await file.exists();
    if (!exists) {
      throw new Error(`[migration] missing file: ${path}`);
    }
    if (file.size === 0) {
      const skipFields: MigrationLogFields = { ...fileFields, phase: "skip" };
      this.log.Info(skipFields, "empty");
      return;
    }
    const beginFields: MigrationLogFields = { ...fileFields, phase: "begin" };
    this.log.Info(beginFields);
    const sqlText = await file.text();
    await client.query(sqlText);
    const endFields: MigrationLogFields = { ...fileFields, phase: "end" };
    this.log.Info(endFields);
  }

  private async logFailure(plan: RunPlan, error: unknown): Promise<void> {
    const failedSql = await readFailedSql(plan.currentPath);
    const failFields: MigrationLogFields = { ...plan.fields, phase: "fail" };
    if (plan.currentVersion !== "") {
      failFields.version = plan.currentVersion;
    }
    if (plan.currentFile !== "") {
      failFields.file = plan.currentFile;
    }
    this.log.Error(failFields, "schema transaction failed", error, failedSql);
    const versionList = readVersionList(plan);
    this.log.Transaction(plan.fields, "ROLLBACK", `versions=${versionList}`, error);
  }
}
