// fs-util.ts
// Small file system reads of the migration repo clone, used by src/migrations and src/resources.

import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";

/** True when path is an existing file. */
export async function fileExists(path: string): Promise<boolean> {
  const file = Bun.file(path);
  return file.exists();
}

/** True when path is an existing directory. */
export async function isDirectory(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch {
    return false;
  }
}

/** Entries (files and folders) of dir; [] when dir is missing. */
export async function readDirEntries(dir: string): Promise<Dirent[]> {
  const readOptions = { withFileTypes: true } as const;
  try {
    return await readdir(dir, readOptions);
  } catch {
    return [];
  }
}

/** Names of the child folders of dir (hidden ones left out), sorted; [] when dir is missing. */
export async function listChildDirs(dir: string): Promise<string[]> {
  const names: string[] = [];
  const entries = await readDirEntries(dir);
  for (const entry of entries) {
    const isHidden = entry.name.startsWith(".");
    if (entry.isDirectory() && !isHidden) {
      names.push(entry.name);
    }
  }
  names.sort();
  return names;
}

/** Names of every child of dir (files and folders); [] when dir is missing. */
export async function listChildNames(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}
