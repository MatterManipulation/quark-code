// Adapted from T3 Code (MIT, © T3 Tools Inc.):
// apps/web/src/components/pullRequest/pullRequestFileOrder.logic.ts and
// apps/web/src/components/diffs/diffFileTree.logic.ts (diffFileTreePositions,
// orderDiffFilesLikeTree).
//
// The order a pull request's files are read in: source files after the
// files they import, then tests by the source they cover, then generated
// files; then laid out as the file tree lays them, each folder together, so
// the list never disagrees with the tree. The window imports this file: no
// Node here.

export type DiffFileTier = "source" | "test" | "generated";

const GENERATED_FILE_NAMES = new Set([
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "bun.lockb",
  "Cargo.lock",
  "go.sum",
  "composer.lock",
  "Gemfile.lock",
]);
const GENERATED_DIRECTORIES = new Set([
  "__snapshots__",
  "__generated__",
  "dist",
  "build",
  "vendor",
]);
const TEST_DIRECTORIES = new Set(["__tests__", "tests", "test"]);
// `.mts` also ends in `.ts`, so longer extensions come first.
const MODULE_EXTENSIONS = [".mts", ".cts", ".mjs", ".cjs", ".tsx", ".jsx", ".ts", ".js"];

export const diffFileTier = (path: string): DiffFileTier => {
  const segments = path.split("/");
  const name = segments.at(-1) ?? "";
  if (
    GENERATED_FILE_NAMES.has(name) ||
    name.endsWith(".snap") ||
    name.endsWith(".min.js") ||
    name.endsWith(".min.css") ||
    /\.generated\./.test(name) ||
    segments.slice(0, -1).some((segment) => GENERATED_DIRECTORIES.has(segment))
  )
    return "generated";
  if (
    /\.(?:test|spec)\./.test(name) ||
    segments.slice(0, -1).some((segment) => TEST_DIRECTORIES.has(segment))
  )
    return "test";
  return "source";
};

const stripExtension = (path: string): string => {
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  return dot > slash ? path.slice(0, dot) : path;
};

const baseName = (path: string): string => stripExtension(path.split("/").at(-1) ?? "");

// Import specifiers omit module extensions but keep dotted names such as `b.logic`, so module-map
// keys strip only the extensions an import could omit.
const stripModuleExtension = (path: string): string => {
  const extension = MODULE_EXTENSIONS.find((candidate) => path.endsWith(candidate));
  return extension === undefined ? path : path.slice(0, -extension.length);
};

const moduleName = (path: string): string => stripModuleExtension(path.split("/").at(-1) ?? "");

const resolveRelative = (fromPath: string, specifier: string): string => {
  const segments = fromPath.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  return segments.join("/");
};

const IMPORT_SPECIFIER = /(?:\bfrom|\bimport|\brequire\s*\()\s*\(?\s*["']([^"']+)["']/g;

const importedPaths = (
  path: string,
  lines: readonly string[],
  byModulePath: ReadonlyMap<string, string>,
  byModuleName: ReadonlyMap<string, string>,
): ReadonlySet<string> => {
  const imported = new Set<string>();
  for (const line of lines)
    for (const match of line.matchAll(IMPORT_SPECIFIER)) {
      // Bundler queries such as `?worker` or `?url` name the same file.
      const specifier = (match[1] ?? "").replace(/\?.*$/, "");
      const resolved = stripModuleExtension(
        specifier.startsWith(".") ? resolveRelative(path, specifier) : specifier,
      );
      const target =
        byModulePath.get(resolved) ??
        byModulePath.get(`${resolved}/index`) ??
        byModuleName.get(moduleName(resolved));
      if (target !== undefined && target !== path) imported.add(target);
    }
  return imported;
};

/** Kahn's topological sort with min-heap tie-breaking in lexicographical order. */
const orderByImports = (
  paths: readonly string[],
  imports: ReadonlyMap<string, ReadonlySet<string>>,
): string[] => {
  const sorted = [...paths].sort((left, right) => left.localeCompare(right));
  const count = sorted.length;
  const indexOf = new Map<string, number>();
  for (let i = 0; i < count; i += 1) indexOf.set(sorted[i] as string, i);
  const inDegree = new Int32Array(count);
  const dependents: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < count; i += 1) {
    const deps = imports.get(sorted[i] as string);
    if (deps === undefined) continue;
    for (const dependency of deps) {
      const depIndex = indexOf.get(dependency);
      if (depIndex === undefined || depIndex === i) continue;
      dependents[depIndex]?.push(i);
      inDegree[i] = (inDegree[i] ?? 0) + 1;
    }
  }
  // Binary min-heap over sorted indices so the lexicographically smallest ready path goes next.
  const heap: number[] = [];
  const push = (value: number) => {
    heap.push(value);
    let pos = heap.length - 1;
    while (pos > 0) {
      const parent = (pos - 1) >> 1;
      if ((heap[parent] as number) <= (heap[pos] as number)) break;
      const tmp = heap[parent] as number;
      heap[parent] = heap[pos] as number;
      heap[pos] = tmp;
      pos = parent;
    }
  };
  const pop = (): number => {
    const top = heap[0] as number;
    const last = heap.pop() as number;
    if (heap.length > 0) {
      heap[0] = last;
      let pos = 0;
      const len = heap.length;
      while (true) {
        const left = pos * 2 + 1;
        const right = left + 1;
        let smallest = pos;
        if (left < len && (heap[left] as number) < (heap[smallest] as number)) smallest = left;
        if (right < len && (heap[right] as number) < (heap[smallest] as number)) smallest = right;
        if (smallest === pos) break;
        const tmp = heap[pos] as number;
        heap[pos] = heap[smallest] as number;
        heap[smallest] = tmp;
        pos = smallest;
      }
    }
    return top;
  };
  for (let i = 0; i < count; i += 1) if (inDegree[i] === 0) heap.push(i);

  const remaining = new Uint8Array(count).fill(1);
  const ordered: string[] = [];
  let cycleCursor = 0;
  while (ordered.length < count) {
    let next = -1;
    while (heap.length > 0) {
      const candidate = pop();
      if (remaining[candidate] === 1) {
        next = candidate;
        break;
      }
    }
    if (next === -1) {
      while (cycleCursor < count && remaining[cycleCursor] === 0) cycleCursor += 1;
      next = cycleCursor;
    }
    remaining[next] = 0;
    ordered.push(sorted[next] as string);
    for (const dependent of dependents[next] ?? []) {
      const degree = (inDegree[dependent] ?? 0) - 1;
      inDegree[dependent] = degree;
      if (degree === 0 && remaining[dependent] === 1) push(dependent);
    }
  }
  return ordered;
};

// `a.logic.test.ts` covers `a.logic.ts` while `a.browser.test.ts` covers `a.ts`, so the longest
// dotted prefix that names a source file wins.
const testedSourcePosition = (path: string, sourcePositions: ReadonlyMap<string, number>) => {
  let name = (path.split("/").at(-1) ?? "").replace(/\.(?:test|spec)\..*$/, "");
  while (true) {
    const position = sourcePositions.get(name);
    if (position !== undefined) return position;
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return Number.MAX_SAFE_INTEGER;
    name = name.slice(0, dot);
  }
};

/** What ordering reads of a file: its path and the lines it adds and removes. */
export interface OrderedFile {
  readonly path: string;
  readonly changed: readonly string[];
}

/** T3's `orderDiffFiles`. */
export const orderDiffFiles = <F extends OrderedFile>(files: readonly F[]): F[] => {
  const byPath = new Map<string, F>();
  for (const file of files) byPath.set(file.path, file);
  const tiers = new Map<string, DiffFileTier>();
  for (const path of byPath.keys()) tiers.set(path, diffFileTier(path));
  const sourcePaths = [...byPath.keys()].filter((path) => tiers.get(path) === "source");
  const byModulePath = new Map<string, string>();
  const ambiguous = new Set<string>();
  const byModuleName = new Map<string, string>();
  for (const path of sourcePaths) {
    byModulePath.set(stripModuleExtension(path), path);
    const name = moduleName(path);
    if (byModuleName.has(name)) ambiguous.add(name);
    byModuleName.set(name, path);
  }
  for (const name of ambiguous) byModuleName.delete(name);
  const imports = new Map<string, ReadonlySet<string>>();
  for (const path of sourcePaths)
    imports.set(
      path,
      importedPaths(path, byPath.get(path)?.changed ?? [], byModulePath, byModuleName),
    );
  const orderedSource = orderByImports(sourcePaths, imports);
  const sourcePositions = new Map<string, number>();
  orderedSource.forEach((path, index) => {
    const base = baseName(path);
    if (!sourcePositions.has(base)) sourcePositions.set(base, index);
  });
  const orderedTests = [...byPath.keys()]
    .filter((path) => tiers.get(path) === "test")
    .sort(
      (left, right) =>
        testedSourcePosition(left, sourcePositions) -
          testedSourcePosition(right, sourcePositions) || left.localeCompare(right),
    );
  const orderedGenerated = [...byPath.keys()]
    .filter((path) => tiers.get(path) === "generated")
    .sort((left, right) => left.localeCompare(right));
  return [...orderedSource, ...orderedTests, ...orderedGenerated].map(
    (path) => byPath.get(path) as F,
  );
};

const treePositions = (paths: readonly string[]): ReadonlyMap<string, number> => {
  const positions = new Map<string, number>();
  paths.forEach((path, index) => {
    positions.set(path, index);
    let directory = "";
    for (const segment of path.split("/").slice(0, -1)) {
      directory += `${segment}/`;
      if (!positions.has(directory)) positions.set(directory, index);
    }
  });
  return positions;
};

/** T3's `orderDiffFilesLikeTree`: a flat list in tree order, each folder
 * together, siblings in the order given. */
export const orderLikeTree = <F extends { readonly path: string }>(files: readonly F[]): F[] => {
  const positions = treePositions(files.map((file) => file.path));
  const keys = files.map((file) => {
    const key: number[] = [];
    let directory = "";
    for (const segment of file.path.split("/").slice(0, -1)) {
      directory += `${segment}/`;
      key.push(positions.get(directory) ?? 0);
    }
    key.push(positions.get(file.path) ?? 0);
    return key;
  });
  return files
    .map((file, index) => ({ file, key: keys[index] as number[] }))
    .toSorted((left, right) => {
      const length = Math.min(left.key.length, right.key.length);
      for (let index = 0; index < length; index += 1) {
        const difference = (left.key[index] as number) - (right.key[index] as number);
        if (difference !== 0) return difference;
      }
      return left.key.length - right.key.length;
    })
    .map(({ file }) => file);
};
