// resource.helper.ts
// File reads of the resources in the migration repo clone:
//   resolveContent(root, "locales.en-US.app.name")  folders -> <segment>.json -> keys inside that JSON
//   findMediaFile(roots, "photo-3.jpg")             exact file name: top level of a root first, then its sub-folders
// Errors are AppError replies: 400 INVALID_DATA (bad query) and 404 NOT_FOUND, with the message in details.

import { ConstKeys } from "dff-util";
import { basename, join } from "node:path";
import { AppError, readErrorText, readLogger } from "shared-lib-pg";
import { isDirectory, readDirEntries } from "../shared/fs-util.ts";

const JSON_EXTENSION = ".json";

/** Folders (directly under the clone root) searched for media, in this order. */
const MEDIA_FOLDERS = ["media", "assets", "public"];

const ALL_FILES = new Bun.Glob("**/*");

type JsonObject = Record<string, unknown>;

/** Walk state while a dotted path is resolved: folders first, then keys of the JSON file found. */
type ResolveState = {
  dir: string;
  value: unknown;
  isValue: boolean;
};

/** 400 INVALID_DATA with a message. */
export function toInvalidQueryError(message: string): AppError {
  const details = { message };
  return new AppError(ConstKeys.INVALID_DATA, 400, details);
}

/** 404 NOT_FOUND with a message. */
export function toNotFoundError(message: string): AppError {
  const details = { message };
  return new AppError(ConstKeys.NOT_FOUND, 404, details);
}

async function readNamespace(dir: string, fileName: string, merged: JsonObject): Promise<void> {
  const path = join(dir, fileName);
  const namespace = fileName.slice(0, -JSON_EXTENSION.length);
  try {
    const file = Bun.file(path);
    merged[namespace] = await file.json();
  } catch (error) {
    const errorText = readErrorText(error);
    const logData = { path, error: errorText };
    const log = readLogger();
    log.error("resource: JSON file could not be parsed", logData);
  }
}

async function mergeSubDirs(dir: string, subDirs: string[], merged: JsonObject): Promise<void> {
  for (const name of subDirs) {
    const subDir = join(dir, name);
    const subMerged = await mergeJsonFilesInDir(subDir);
    const hasData = Object.keys(subMerged).length > 0;
    if (hasData) {
      merged[name] = subMerged;
    }
  }
}

/**
 * Every *.json directly in dir as { namespace: data }. A folder with no JSON but sub-folders
 * (locales -> en-US/, fr-FR/) merges each sub-folder the same way, keyed by folder name.
 */
async function mergeJsonFilesInDir(dir: string): Promise<JsonObject> {
  const merged: JsonObject = {};
  const subDirs: string[] = [];
  const entries = await readDirEntries(dir);
  for (const entry of entries) {
    const isHidden = entry.name.startsWith(".");
    if (isHidden) {
      continue;
    }
    if (entry.isDirectory()) {
      subDirs.push(entry.name);
      continue;
    }
    const isJson = entry.isFile() && entry.name.endsWith(JSON_EXTENSION);
    if (isJson) {
      await readNamespace(dir, entry.name, merged);
    }
  }
  const hasJson = Object.keys(merged).length > 0;
  if (!hasJson) {
    await mergeSubDirs(dir, subDirs, merged);
  }
  return merged;
}

function splitPath(dataPath: string): string[] {
  const segments: string[] = [];
  const parts = dataPath.split(".");
  for (const part of parts) {
    const segment = part.trim();
    if (segment !== "") {
      segments.push(segment);
    }
  }
  if (segments.length === 0) {
    throw toInvalidQueryError("query parameter is required");
  }
  return segments;
}

function toNoDataError(segments: string[], index: number): AppError {
  const resolvedSegments = segments.slice(0, index + 1);
  const resolvedPath = resolvedSegments.join(".");
  return toNotFoundError(`[content-load] no data found for "${resolvedPath}"`);
}

/** Folder phase: segment -> child folder, else <segment>.json. */
async function stepIntoFolder(state: ResolveState, segments: string[], index: number): Promise<void> {
  const segment = segments[index] ?? "";
  const childDir = join(state.dir, segment);
  const isChildDir = await isDirectory(childDir);
  if (isChildDir) {
    state.dir = childDir;
    return;
  }
  const jsonPath = join(state.dir, segment + JSON_EXTENSION);
  const jsonFile = Bun.file(jsonPath);
  const exists = await jsonFile.exists();
  if (!exists) {
    throw toNoDataError(segments, index);
  }
  state.value = await jsonFile.json();
  state.isValue = true;
}

/** Value phase: segment -> key inside the JSON read so far. */
function stepIntoValue(state: ResolveState, segments: string[], index: number): void {
  const segment = segments[index] ?? "";
  const value = state.value;
  if (value === null || typeof value !== "object") {
    const parentSegments = segments.slice(0, index);
    const parentPath = parentSegments.join(".");
    throw toNotFoundError(`[content-load] "${parentPath}" has no key "${segment}"`);
  }
  const next = (value as JsonObject)[segment];
  if (next === undefined) {
    throw toNoDataError(segments, index);
  }
  state.value = next;
}

/**
 * Data at a dotted path under root:
 *   locales                -> merged namespaces of every locale folder
 *   locales.en-US          -> merged *.json of that folder
 *   locales.en-US.app      -> app.json
 *   locales.en-US.app.name -> key "name" in app.json
 */
export async function resolveContent(root: string, dataPath: string): Promise<unknown> {
  const segments = splitPath(dataPath);
  const state: ResolveState = { dir: root, value: undefined, isValue: false };
  for (let index = 0; index < segments.length; index++) {
    if (state.isValue) {
      stepIntoValue(state, segments, index);
    } else {
      await stepIntoFolder(state, segments, index);
    }
  }
  if (!state.isValue) {
    state.value = await mergeJsonFilesInDir(state.dir);
  }
  return state.value;
}

/** True for undefined / null, {} / [] and blank text. */
export function isEmptyData(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value === "object") {
    return Object.keys(value).length === 0;
  }
  if (typeof value === "string") {
    return value.trim() === "";
  }
  return false;
}

/** The media name: a plain file name, never a path. */
export function readPlainName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") {
    throw toInvalidQueryError("query parameter is required");
  }
  const isPath = trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..");
  if (isPath) {
    throw toInvalidQueryError("media must be a plain file name, not a path");
  }
  return trimmed;
}

/** media/, assets/ and public/ folders that exist under root, in that order. */
export async function readMediaRoots(root: string): Promise<string[]> {
  const roots: string[] = [];
  for (const folder of MEDIA_FOLDERS) {
    const mediaRoot = join(root, folder);
    const exists = await isDirectory(mediaRoot);
    if (exists) {
      roots.push(mediaRoot);
    }
  }
  return roots;
}

/** Exact file name in root: the top level first, then every sub-folder. */
async function findInRoot(root: string, name: string): Promise<string | undefined> {
  const directPath = join(root, name);
  const directFile = Bun.file(directPath);
  const isDirect = await directFile.exists();
  if (isDirect) {
    return directPath;
  }
  const scanOptions = { cwd: root, onlyFiles: true, dot: true };
  for await (const relativePath of ALL_FILES.scan(scanOptions)) {
    const fileName = basename(relativePath);
    if (fileName === name) {
      return join(root, relativePath);
    }
  }
  return undefined;
}

/** Path of the first file named name in the roots; 404 NOT_FOUND when there is none. */
export async function findMediaFile(roots: string[], name: string): Promise<string> {
  for (const root of roots) {
    const found = await findInRoot(root, name);
    if (found !== undefined) {
      return found;
    }
  }
  throw toNotFoundError(`[media-load] no media file named "${name}" found`);
}
