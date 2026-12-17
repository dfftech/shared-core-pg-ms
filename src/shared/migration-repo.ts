// migration-repo.ts
// The git clone of the migration repo, shared by src/migrations (SQL under pg/) and src/resources (locales/, media/ ...).
// Config repo (CORE_REPO_URL, CORE_REPO_TOKEN, CORE_REPO_BRANCH, MIGRATION_DIR) is read in src/config.ts.
//   const repo = readMigrationRepo();
//   repo.Start();          // clone in the background when the service starts
//   await repo.Pull();     // fetch + hard reset to origin/<branch> (one pull at a time)
//   await repo.Refresh();  // Pull, but keep the local clone when the remote cannot be reached
//   await repo.Reclone();  // delete the clone and clone again
// A real server start empties the clone dir and clones fresh; a bun --hot reload keeps the clone.
// The token never reaches the logs (the logged URL has no user / password).

import git, { type GitAuth, type GitProgressEvent, type HttpClient } from "isomorphic-git";
import gitHttp from "isomorphic-git/http/node";
import fs from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { readErrorText, readLogger } from "shared-lib-pg";
import { serviceConfig, type RepoConfig } from "../config.ts";
import { fileExists, isDirectory } from "./fs-util.ts";

const HTTP_TIMEOUT_MS = 100 * 60 * 1000;

const PG_FOLDER = "pg";

const SESSION_FILE = ".server-session";

type RepoAuth = {
  url: string;
  token: string;
};

type GitRequest = Parameters<HttpClient["request"]>[0];

type GlobalWithSession = typeof globalThis & { __DFF_SERVER_SESSION__?: string };

function requestWithTimeout(request: GitRequest) {
  const timedRequest = { ...request, timeout: HTTP_TIMEOUT_MS } as GitRequest;
  return gitHttp.request(timedRequest);
}

const gitHttpClient: HttpClient = { request: requestWithTimeout };

/** Id of this process: kept across bun --hot reloads (globalThis), new on every real start. */
function readServerSessionId(): string {
  const scope = globalThis as GlobalWithSession;
  if (scope.__DFF_SERVER_SESSION__ === undefined) {
    scope.__DFF_SERVER_SESSION__ = Bun.randomUUIDv7();
  }
  return scope.__DFF_SERVER_SESSION__;
}

/** Repo URL without user and password, for logs. */
function toPublicUrl(repoUrl: string): string {
  try {
    const url = new URL(repoUrl);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return repoUrl;
  }
}

/** Token login for GitLab, Bitbucket or GitHub (default). */
function readGitAuth(auth: RepoAuth): GitAuth {
  const url = new URL(auth.url);
  const host = url.hostname;
  if (host.includes("gitlab")) {
    return { username: "oauth2", password: auth.token };
  }
  if (host.includes("bitbucket")) {
    return { username: "x-token-auth", password: auth.token };
  }
  return { username: "x-access-token", password: auth.token };
}

function ignoreError(): void {
  // The clone / pull that failed was logged by its caller; the next one starts fresh.
}

/** Empties dir but keeps it (so a mounted volume can be reset too); creates it when missing. */
async function resetDir(dir: string): Promise<void> {
  const mkdirOptions = { recursive: true };
  await mkdir(dir, mkdirOptions);
  const names = await readdir(dir);
  const rmOptions = { recursive: true, force: true };
  for (const name of names) {
    const path = join(dir, name);
    await rm(path, rmOptions);
  }
}

function logCloneDone(): void {
  const log = readLogger();
  log.info("migration-repo: clone ready");
}

function logCloneFailed(error: unknown): void {
  const errorText = readErrorText(error);
  const logData = { error: errorText };
  const log = readLogger();
  log.error("migration-repo: clone failed, the next request tries again", logData);
}

export class MigrationRepo {
  /** Clone root (.git lives here); resources are read from here. */
  readonly dir: string;

  /** SQL migrations: pg/{folder}/{version}/{promote|rollback}. */
  readonly pgDir: string;

  private readonly config: RepoConfig;

  private readonly sessionFile: string;

  private clonePromise: Promise<void> | null = null;

  private pullPromise: Promise<void> | null = null;

  private lastClonePhase = "";

  private isStarted = false;

  constructor(config: RepoConfig) {
    this.config = config;
    this.dir = config.dir;
    this.pgDir = join(config.dir, PG_FOLDER);
    this.sessionFile = join(config.dir, SESSION_FILE);
  }

  /** True when repo.url is set. */
  get isConfigured(): boolean {
    return this.config.url !== "";
  }

  /** Starts the clone in the background when the service starts (once); the result is logged. */
  Start(): void {
    if (this.isStarted) {
      return;
    }
    this.isStarted = true;
    if (!this.isConfigured) {
      const log = readLogger();
      log.warn("migration-repo: REPO_URL is not set (config repo.url), migrations and resources have no repo");
      return;
    }
    const clonePromise = this.Clone();
    clonePromise.then(logCloneDone, logCloneFailed);
  }

  /** Clones repo.url (branch repo.branch) into dir, once per process; after a failure the next call tries again. */
  Clone(): Promise<void> {
    if (this.clonePromise === null) {
      const runPromise = this.runClone();
      const onFailure = this.handleCloneFailure.bind(this);
      this.clonePromise = runPromise.catch(onFailure);
    }
    return this.clonePromise;
  }

  /** Fetches origin and resets the clone to the head of the remote branch (callers at the same time share one pull). */
  Pull(): Promise<void> {
    if (this.pullPromise === null) {
      const runPromise = this.runPull();
      const onSettled = this.clearPull.bind(this);
      this.pullPromise = runPromise.finally(onSettled);
    }
    return this.pullPromise;
  }

  /** Pull, but keep serving the local clone when the remote cannot be reached (resource reads). */
  async Refresh(): Promise<void> {
    try {
      await this.Pull();
    } catch (error) {
      const hasClone = await this.hasLocalClone();
      if (!hasClone) {
        throw error;
      }
      const errorText = readErrorText(error);
      const logData = { error: errorText };
      const log = readLogger();
      log.warn("migration-repo: pull failed, serving the local clone", logData);
    }
  }

  /** Deletes the clone and clones repo.url again. */
  async Reclone(): Promise<void> {
    await this.waitForPending();
    const log = readLogger();
    const logData = { dir: this.dir };
    log.info("migration-repo: reclone, clearing the clone dir", logData);
    await resetDir(this.dir);
    this.clonePromise = null;
    await this.Clone();
    log.info("migration-repo: reclone completed");
  }

  private async waitForPending(): Promise<void> {
    if (this.clonePromise !== null) {
      await this.clonePromise.catch(ignoreError);
    }
    if (this.pullPromise !== null) {
      await this.pullPromise.catch(ignoreError);
    }
  }

  private handleCloneFailure(error: unknown): never {
    this.clonePromise = null;
    throw error;
  }

  private clearPull(): void {
    this.pullPromise = null;
  }

  private readAuth(): RepoAuth | null {
    if (!this.isConfigured) {
      return null;
    }
    if (this.config.token === "") {
      throw new Error("REPO_TOKEN is not set (config repo.token)");
    }
    return { url: this.config.url, token: this.config.token };
  }

  private async hasLocalClone(): Promise<boolean> {
    const headPath = join(this.dir, ".git", "HEAD");
    return fileExists(headPath);
  }

  private async isSameServerSession(): Promise<boolean> {
    const stampFile = Bun.file(this.sessionFile);
    const hasStamp = await stampFile.exists();
    if (!hasStamp) {
      return false;
    }
    const stampText = await stampFile.text();
    const previousId = stampText.trim();
    const sessionId = readServerSessionId();
    return previousId === sessionId;
  }

  private logClonePhase(event: GitProgressEvent): void {
    if (event.phase === this.lastClonePhase) {
      return;
    }
    this.lastClonePhase = event.phase;
    const log = readLogger();
    log.info(`migration-repo: ${event.phase}`);
  }

  private async runClone(): Promise<void> {
    const auth = this.readAuth();
    const log = readLogger();
    if (auth === null) {
      log.warn("migration-repo: clone skipped, REPO_URL is not set (config repo.url)");
      return;
    }
    const hasClone = await this.hasLocalClone();
    const isSameSession = hasClone && (await this.isSameServerSession());
    if (isSameSession) {
      log.info("migration-repo: hot reload, keeping the clone");
      return;
    }
    await resetDir(this.dir);
    const publicUrl = toPublicUrl(auth.url);
    const cloneData = { url: publicUrl, branch: this.config.branch, dir: this.dir };
    log.info("migration-repo: cloning", cloneData);
    this.lastClonePhase = "";
    const onAuth = readGitAuth.bind(null, auth);
    const onProgress = this.logClonePhase.bind(this);
    const cloneOptions = {
      fs,
      http: gitHttpClient,
      dir: this.dir,
      url: auth.url,
      ref: this.config.branch,
      singleBranch: true,
      depth: 1,
      onAuth,
      onProgress,
    };
    await git.clone(cloneOptions);
    const sessionId = readServerSessionId();
    await Bun.write(this.sessionFile, sessionId);
    log.info("migration-repo: clone completed");
  }

  private async runPull(): Promise<void> {
    await this.Clone();
    const auth = this.readAuth();
    const log = readLogger();
    if (auth === null) {
      log.warn("migration-repo: pull skipped, REPO_URL is not set (config repo.url)");
      return;
    }
    const gitDir = join(this.dir, ".git");
    const hasGitDir = await isDirectory(gitDir);
    if (!hasGitDir) {
      log.warn("migration-repo: pull skipped, the clone is missing");
      return;
    }
    await this.resetToRemote(auth);
  }

  /** git fetch --depth 1 origin <branch> && git reset --hard origin/<branch>. */
  private async resetToRemote(auth: RepoAuth): Promise<void> {
    const branch = this.config.branch;
    const publicUrl = toPublicUrl(auth.url);
    const fetchData = { url: publicUrl, branch };
    const log = readLogger();
    log.info("migration-repo: fetch", fetchData);
    const onAuth = readGitAuth.bind(null, auth);
    const fetchOptions = {
      fs,
      http: gitHttpClient,
      dir: this.dir,
      url: auth.url,
      remote: "origin",
      ref: branch,
      singleBranch: true,
      depth: 1,
      onAuth,
    };
    await git.fetch(fetchOptions);
    const remoteRefOptions = { fs, dir: this.dir, ref: `refs/remotes/origin/${branch}` };
    const commitId = await git.resolveRef(remoteRefOptions);
    const localRefOptions = { fs, dir: this.dir, ref: `refs/heads/${branch}`, value: commitId, force: true };
    await git.writeRef(localRefOptions);
    const checkoutOptions = { fs, dir: this.dir, ref: branch, force: true };
    await git.checkout(checkoutOptions);
    const shortCommit = commitId.slice(0, 8);
    const resetData = { branch, commit: shortCommit };
    log.info("migration-repo: reset to origin", resetData);
  }
}

let sharedRepo: MigrationRepo | null = null;

/** The one clone of the service, shared by the migrations and resources modules (created on first use). */
export function readMigrationRepo(): MigrationRepo {
  if (sharedRepo === null) {
    sharedRepo = new MigrationRepo(serviceConfig.repo);
  }
  return sharedRepo;
}
