// resource.service.ts
// Resources of the migration repo clone (folder src/resources): JSON content (content-load) and media files
// (media-load). Every read refreshes the clone first (pull), and keeps serving the local clone when the remote is down.
// No database.

import { readLogger } from "shared-lib-pg";
import type { MigrationRepo } from "../shared/migration-repo.ts";
import {
  findMediaFile,
  isEmptyData,
  readMediaRoots,
  readPlainName,
  resolveContent,
  toInvalidQueryError,
  toNotFoundError,
} from "./resource.helper.ts";

export class ResourceService {
  private readonly repo: MigrationRepo;

  constructor(repo: MigrationRepo) {
    this.repo = repo;
  }

  /** JSON at a dotted path under the clone root: locales, locales.en-US, locales.en-US.app, locales.en-US.app.name. */
  async LoadContentService(dataPath: string): Promise<unknown> {
    const trimmedPath = dataPath.trim();
    if (trimmedPath === "") {
      throw toInvalidQueryError("query parameter is required");
    }
    const log = readLogger();
    const logData = { query: trimmedPath };
    log.info("resource: content load", logData);
    await this.repo.Refresh();
    const data = await resolveContent(this.repo.dir, trimmedPath);
    const isEmpty = isEmptyData(data);
    if (isEmpty) {
      throw toNotFoundError(`[content-load] data for "${trimmedPath}" is empty`);
    }
    return data;
  }

  /** Path of a media file by its plain name, searched in media/, assets/ and public/ of the clone. */
  async FindMediaService(name: string): Promise<string> {
    const fileName = readPlainName(name);
    await this.repo.Refresh();
    const roots = await readMediaRoots(this.repo.dir);
    const path = await findMediaFile(roots, fileName);
    const log = readLogger();
    const logData = { name: fileName, path };
    log.info("resource: media found", logData);
    return path;
  }
}
