// migration.tenant-watch.ts
// New tenant -> promote the tenants z-order on its database (what the migrations service did on a tenants change).
// Multi-tenant only, and only when config db.isTenantEventsEnabled (shared-lib-pg then keeps the trigger that sends
// pg_notify("tenant_change") on every change of the tenants table).
// One connection of shared-lib-pg's core pool LISTENs on "tenant_change". The first read of the registry is the
// baseline; on every notify the active tenant ids are read again and every id not seen before (new or re-activated)
// gets "promote z-order" of pg/tenants, one tenant at a time. A lost connection is opened again after 30 seconds
// (missed tenants are caught up then). Stop() closes the connection; the module calls it when the app stops.

import type { Notification, PoolClient } from "pg";
import { TENANT_CHANGE_CHANNEL, appLogger, isCoreTenant, readErrorText, type Database } from "shared-lib-pg";
import type { MigrationService } from "./migration.service.ts";

type TenantIdRow = {
  id: string;
};

const RETRY_DELAY_MS = 30_000;

/** Ids in activeIds that are not in knownIds. */
function readAddedIds(knownIds: Set<string>, activeIds: Set<string>): string[] {
  const addedIds: string[] = [];
  for (const tenantId of activeIds) {
    const isKnown = knownIds.has(tenantId);
    if (!isKnown) {
      addedIds.push(tenantId);
    }
  }
  return addedIds;
}

function logWatchError(message: string, error: unknown, tenantId?: string): void {
  const errorText = readErrorText(error);
  const logData: Record<string, unknown> = { error: errorText };
  if (tenantId !== undefined) {
    logData.tenant_id = tenantId;
  }
  appLogger.error(message, logData);
}

function handleOpenError(error: unknown): void {
  logWatchError("migration: tenant watch failed to start", error);
}

export class MigrationTenantWatch {
  private readonly database: Database;

  private readonly service: MigrationService;

  private readonly isEnabled: boolean;

  private client: PoolClient | null = null;

  /** Active tenant ids seen so far; null until the baseline is read. */
  private knownIds: Set<string> | null = null;

  private isStarted = false;

  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  /** Registry reads and promotes run one after the other, never at the same time. */
  private syncChain: Promise<void> = Promise.resolve();

  constructor(database: Database, service: MigrationService, isEnabled: boolean) {
    this.database = database;
    this.service = service;
    this.isEnabled = isEnabled;
  }

  /** Starts watching in the background (once); errors are logged, never thrown. */
  Start(): void {
    if (!this.isEnabled || this.isStarted) {
      return;
    }
    this.isStarted = true;
    const openPromise = this.open();
    openPromise.catch(handleOpenError);
  }

  /** Stops watching and closes the LISTEN connection (it never goes back to the pool). */
  async Stop(): Promise<void> {
    this.isStarted = false;
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.closeClient();
  }

  private closeClient(): void {
    const client = this.client;
    this.client = null;
    if (client !== null) {
      client.release(true);
    }
  }

  private async open(): Promise<void> {
    if (!this.isStarted || this.client !== null) {
      return;
    }
    try {
      await this.database.init();
    } catch (error) {
      logWatchError("migration: tenant watch waits for the database", error);
      this.scheduleRetry();
      return;
    }
    if (!this.database.isMultiTenant) {
      this.isStarted = false;
      appLogger.info("migration: tenant watch off (single tenant)");
      return;
    }
    const isListening = await this.listen();
    if (!isListening) {
      this.scheduleRetry();
      return;
    }
    this.queueSync();
  }

  /** Takes a connection of the core pool and LISTENs on it; false when that failed. */
  private async listen(): Promise<boolean> {
    let client: PoolClient;
    try {
      const pool = this.database.corePool();
      client = await pool.connect();
    } catch (error) {
      logWatchError("migration: tenant watch connect failed", error);
      return false;
    }
    if (!this.isStarted) {
      client.release(true);
      return true;
    }
    this.client = client;
    const onNotification = this.handleNotification.bind(this);
    const onError = this.handleError.bind(this, client);
    client.on("notification", onNotification);
    client.on("error", onError);
    try {
      await client.query(`LISTEN ${TENANT_CHANGE_CHANNEL}`);
    } catch (error) {
      logWatchError("migration: tenant watch LISTEN failed", error);
      this.closeClient();
      return false;
    }
    const logData = { channel: TENANT_CHANGE_CHANNEL };
    appLogger.info("migration: tenant watch listening", logData);
    return true;
  }

  private handleNotification(message: Notification): void {
    if (message.channel !== TENANT_CHANGE_CHANNEL) {
      return;
    }
    this.queueSync();
  }

  private handleError(client: PoolClient, error: Error): void {
    if (this.client !== client) {
      return;
    }
    logWatchError("migration: tenant watch connection lost", error);
    this.closeClient();
    this.scheduleRetry();
  }

  private handleRetryTimer(): void {
    this.retryTimer = null;
    const openPromise = this.open();
    openPromise.catch(handleOpenError);
  }

  private scheduleRetry(): void {
    if (!this.isStarted || this.retryTimer !== null) {
      return;
    }
    const onTimer = this.handleRetryTimer.bind(this);
    this.retryTimer = setTimeout(onTimer, RETRY_DELAY_MS);
    this.retryTimer.unref();
  }

  private queueSync(): void {
    const onSync = this.syncTenants.bind(this);
    this.syncChain = this.syncChain.then(onSync);
  }

  /** Never throws: it runs in the sync chain. */
  private async syncTenants(): Promise<void> {
    let activeIds: Set<string>;
    try {
      activeIds = await this.loadActiveIds();
    } catch (error) {
      logWatchError("migration: tenant watch registry read failed", error);
      return;
    }
    const knownIds = this.knownIds;
    this.knownIds = activeIds;
    if (knownIds === null) {
      const tenantIds = Array.from(activeIds);
      const logData = { tenant_ids: tenantIds };
      appLogger.info("migration: tenant watch baseline", logData);
      return;
    }
    const addedIds = readAddedIds(knownIds, activeIds);
    for (const tenantId of addedIds) {
      await this.promoteTenant(tenantId);
    }
  }

  private async loadActiveIds(): Promise<Set<string>> {
    const pool = this.database.corePool();
    const result = await pool.query<TenantIdRow>("SELECT id FROM tenants WHERE active = true");
    const tenantIds = new Set<string>();
    for (const row of result.rows) {
      const isCore = isCoreTenant(row.id);
      if (!isCore) {
        tenantIds.add(row.id);
      }
    }
    return tenantIds;
  }

  /** Promote z-order with the tenant's context (its logger and request id), like a request of that tenant. */
  private async promoteTenant(tenantId: string): Promise<void> {
    const logData = { tenant_id: tenantId };
    appLogger.info("migration: new tenant, promoting tenants z-order", logData);
    const promoteTask = this.service.PromoteZOrderService.bind(this.service);
    try {
      await this.database.runWithTenant(tenantId, promoteTask, tenantId);
      appLogger.info("migration: new tenant promoted", logData);
    } catch (error) {
      logWatchError("migration: new tenant promote failed", error, tenantId);
    }
  }
}
