// migration.log.ts
// Log lines of a migration run, e.g. "[migration] [promote 0001 acme] file=profiles.sql begin", with the fields
// (action, version, tenant, schema, track, file, phase) as log data. Writes to the logger of the request
// (request id, tenant ...), or to the app logger outside a request (new-tenant watch).
// The target in the brackets is the tenant when multi-tenant, the schema when single-tenant.

import { readErrorText, readLogger, type Database } from "shared-lib-pg";
import type { MigrationAction } from "./migration.dto.ts";

export type MigrationLogFields = {
  action?: MigrationAction | string;
  version?: string;
  tenant?: string;
  schema?: string;
  track?: string;
  file?: string;
  phase?: "begin" | "end" | "fail" | "skip";
};

const ALL_TARGETS = "all";

export class MigrationLog {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  /** "[migration] [promote 0001 acme] file=x.sql begin message" at info level. */
  Info(fields: MigrationLogFields, message = ""): void {
    const line = this.readLine(fields, message);
    const data = this.readData(fields, undefined, undefined);
    const log = readLogger();
    log.info(line, data);
  }

  /** Error line; the log data carries the error and, when given, the SQL text that failed. */
  Error(fields: MigrationLogFields, message: string, error: unknown, query?: string): void {
    const line = this.readLine(fields, message);
    const data = this.readData(fields, error, query);
    const log = readLogger();
    log.error(line, data);
  }

  /** Transaction marker "#### BEGIN TRANSACTION [promote 0001 acme] versions=0001" (error level with an error). */
  Transaction(fields: MigrationLogFields, marker: string, detail: string, error?: unknown): void {
    const bracket = this.readBracket(fields);
    const message = `#### ${marker} ${bracket} ${detail}`;
    const data = this.readData(fields, error, undefined);
    const log = readLogger();
    if (error === undefined) {
      log.info(message, data);
      return;
    }
    log.error(message, data);
  }

  private readTargetName(fields: MigrationLogFields): string {
    if (this.database.isMultiTenant) {
      return fields.tenant || fields.schema || ALL_TARGETS;
    }
    return fields.schema || fields.tenant || ALL_TARGETS;
  }

  private readBracket(fields: MigrationLogFields): string {
    const action = fields.action ?? "migrate";
    const version = fields.version?.trim() ?? "";
    const target = this.readTargetName(fields);
    if (version === "") {
      return `[${action} ${target}]`;
    }
    return `[${action} ${version} ${target}]`;
  }

  private readLine(fields: MigrationLogFields, message: string): string {
    const bracket = this.readBracket(fields);
    const parts = ["[migration]", bracket];
    if (fields.file !== undefined) {
      parts.push(`file=${fields.file}`);
    }
    if (fields.phase !== undefined) {
      parts.push(fields.phase);
    }
    if (message !== "") {
      parts.push(message);
    }
    return parts.join(" ");
  }

  private readData(fields: MigrationLogFields, error: unknown, query: string | undefined): Record<string, unknown> {
    const target = this.readTargetName(fields);
    const data: Record<string, unknown> = {
      source: "migration",
      action: fields.action,
      version: fields.version,
      tenant: fields.tenant,
      schema: fields.schema,
      track: fields.track,
      target,
      file: fields.file,
      phase: fields.phase,
    };
    if (error !== undefined) {
      data.error = readErrorText(error);
      data.error_stack = error instanceof Error ? error.stack : undefined;
    }
    if (query !== undefined) {
      data.query = query;
    }
    return data;
  }
}
