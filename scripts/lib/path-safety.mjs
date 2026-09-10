import { lstat, mkdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

async function missingPathIdentity(path) {
  const suffix = [];
  let current = path;
  while (true) {
    try {
      return join(await realpath(current), ...suffix);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      suffix.unshift(basename(current));
      current = parent;
    }
  }
}

export async function filesystemIdentity(path, seen = new Set()) {
  try {
    const details = await stat(path);
    return `inode:${details.dev}:${details.ino}`;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    try {
      const details = await lstat(path);
      if (details.isSymbolicLink()) {
        if (seen.has(path)) throw new Error(`Filesystem alias cycle at ${path}`);
        seen.add(path);
        const target = await readlink(path);
        return filesystemIdentity(isAbsolute(target) ? target : resolve(dirname(path), target), seen);
      }
    } catch (linkError) {
      if (linkError.code !== "ENOENT") throw linkError;
    }
    return `path:${await missingPathIdentity(path)}`;
  }
}

export async function canonicalFilesystemPath(path, seen = new Set()) {
  try {
    return await realpath(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    try {
      const details = await lstat(path);
      if (details.isSymbolicLink()) {
        if (seen.has(path)) throw new Error(`Filesystem alias cycle at ${path}`);
        seen.add(path);
        const target = await readlink(path);
        return canonicalFilesystemPath(isAbsolute(target) ? target : resolve(dirname(path), target), seen);
      }
    } catch (linkError) {
      if (linkError.code !== "ENOENT") throw linkError;
    }
    return missingPathIdentity(path);
  }
}

export async function assertSafeOutputPaths(inputs, outputs, message = "Output paths must not overwrite inputs or each other") {
  const inputIdentities = new Map();
  for (const [name, path] of Object.entries(inputs)) {
    if (!path) continue;
    const identity = await filesystemIdentity(path);
    if (!inputIdentities.has(identity)) inputIdentities.set(identity, name);
  }
  const outputIdentities = new Map();
  for (const [name, path] of Object.entries(outputs)) {
    if (!path) continue;
    const identity = await filesystemIdentity(path);
    const input = inputIdentities.get(identity);
    if (input) throw new Error(`${message}: ${name} aliases ${input}`);
    const previous = outputIdentities.get(identity);
    if (previous) throw new Error(`${message}: ${name} aliases ${previous}`);
    outputIdentities.set(identity, name);
  }
}

export async function assertOutputsNotNestedUnderInputs(inputs, outputs, message = "Output paths must not be nested under inputs") {
  const inputPaths = await Promise.all(Object.entries(inputs).filter(([, path]) => path)
    .map(async ([name, path]) => [name, await canonicalFilesystemPath(path)]));
  for (const [outputName, output] of Object.entries(outputs)) {
    if (!output) continue;
    const outputPath = await canonicalFilesystemPath(output);
    for (const [inputName, inputPath] of inputPaths) {
      const relationship = relative(inputPath, outputPath);
      if (relationship && !relationship.startsWith("..") && !isAbsolute(relationship)) {
        throw new Error(`${message}: ${outputName} is nested under ${inputName}`);
      }
    }
  }
}

export async function prepareDirectories(paths) {
  for (const path of new Set(paths.filter(Boolean))) await mkdir(path, { recursive: true });
}
