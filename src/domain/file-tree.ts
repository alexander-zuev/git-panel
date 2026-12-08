import {
  casesHandled,
  type CheckState,
  type DiffStat,
  type FileTreeNode,
  type FolderTreeNode,
  type GroupByMode,
  type SectionFileItem,
  type SectionGroup,
  type SectionId,
  type StatusEntry,
  type TreeNode,
  type ViewMode,
} from "./git-types.ts";

export type BuildSectionsOptions = {
  readonly groupBy: GroupByMode;
  readonly view: ViewMode;
};

type MutableFolder = {
  name: string;
  fullPath: string;
  folders: Map<string, MutableFolder>;
  files: SectionFileItem[];
};

function compareNames(a: string, b: string): number {
  const lower = a.toLowerCase().localeCompare(b.toLowerCase());
  return lower !== 0 ? lower : a.localeCompare(b);
}

function splitPath(filePath: string): { readonly dirPath: string; readonly fileName: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx === -1) {
    return { dirPath: "", fileName: filePath };
  }
  return {
    dirPath: filePath.slice(0, idx),
    fileName: filePath.slice(idx + 1),
  };
}

function combineStats(a: DiffStat, b: DiffStat): DiffStat {
  return {
    added: a.added + b.added,
    removed: a.removed + b.removed,
    binary: a.binary || b.binary,
  };
}

function aggregateCheckState(states: ReadonlyArray<CheckState>): CheckState {
  if (states.length === 0) {
    return "unchecked";
  }
  let sawChecked = false;
  let sawUnchecked = false;
  for (const st of states) {
    if (st === "indeterminate") {
      return "indeterminate";
    }
    if (st === "checked") {
      sawChecked = true;
    } else {
      sawUnchecked = true;
    }
    if (sawChecked && sawUnchecked) {
      return "indeterminate";
    }
  }
  return sawChecked ? "checked" : "unchecked";
}

function projectCombinedItem(entry: StatusEntry, section: SectionId): SectionFileItem {
  const { dirPath, fileName } = splitPath(entry.path);
  const partiallyStaged = entry.stagedKind !== null && entry.unstagedKind !== null;
  const checkState: CheckState = partiallyStaged
    ? "indeterminate"
    : entry.stagedKind !== null
      ? "checked"
      : "unchecked";
  const kind = entry.conflicted
    ? "conflicted"
    : (entry.unstagedKind ?? entry.stagedKind ?? "modified");
  const stat = combineStats(entry.stagedStat, entry.unstagedStat);

  return {
    key: `${section}:${entry.path}`,
    section,
    path: entry.path,
    origPath: entry.origPath,
    fileName,
    dirPath,
    kind,
    stat,
    checkState,
    partiallyStaged,
    conflicted: entry.conflicted,
    tracked: entry.tracked,
  };
}

function buildCompactTree(
  items: ReadonlyArray<SectionFileItem>,
  section: SectionId,
): ReadonlyArray<TreeNode> {
  const root: MutableFolder = {
    name: "",
    fullPath: "",
    folders: new Map(),
    files: [],
  };

  for (const item of items) {
    const segments = item.dirPath ? item.dirPath.split("/") : [];
    let cursor = root;
    let accPath = "";
    for (const seg of segments) {
      accPath = accPath ? `${accPath}/${seg}` : seg;
      let next = cursor.folders.get(seg);
      if (!next) {
        next = {
          name: seg,
          fullPath: accPath,
          folders: new Map(),
          files: [],
        };
        cursor.folders.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push(item);
  }

  function compactAndFreeze(folder: MutableFolder, depth: number): FolderTreeNode {
    // Collapse single-child folder chains (e.g. apps/web/src/server/application/pricing).
    let current = folder;
    let displayName = folder.name;
    while (current.files.length === 0 && current.folders.size === 1) {
      const onlyChild = current.folders.values().next().value;
      if (!onlyChild) {
        break;
      }
      displayName = `${displayName}/${onlyChild.name}`;
      current = onlyChild;
    }

    const sortedFolders = [...current.folders.values()].sort((a, b) => compareNames(a.name, b.name));
    const sortedFiles = [...current.files].sort((a, b) => compareNames(a.fileName, b.fileName));

    const children: TreeNode[] = [];
    const filePaths: string[] = [];
    const childCheckStates: CheckState[] = [];
    let fileCount = 0;
    let added = 0;
    let removed = 0;

    for (const sub of sortedFolders) {
      const frozen = compactAndFreeze(sub, depth + 1);
      children.push(frozen);
      for (const p of frozen.filePaths) {
        filePaths.push(p);
      }
      childCheckStates.push(frozen.checkState);
      fileCount += frozen.fileCount;
      added += frozen.added;
      removed += frozen.removed;
    }

    for (const file of sortedFiles) {
      const node: FileTreeNode = {
        _tag: "File",
        id: file.key,
        item: file,
        depth: depth + 1,
      };
      children.push(node);
      filePaths.push(file.path);
      childCheckStates.push(file.checkState);
      fileCount += 1;
      added += file.stat.added;
      removed += file.stat.removed;
    }

    return {
      _tag: "Folder",
      id: `${section}:dir:${current.fullPath}`,
      name: displayName,
      fullPath: current.fullPath,
      section,
      depth,
      children,
      filePaths,
      fileCount,
      added,
      removed,
      checkState: aggregateCheckState(childCheckStates),
    };
  }

  const topFolders = [...root.folders.values()]
    .sort((a, b) => compareNames(a.name, b.name))
    .map((f) => compactAndFreeze(f, 0));

  const topFiles: FileTreeNode[] = [...root.files]
    .sort((a, b) => compareNames(a.fileName, b.fileName))
    .map((item) => ({
      _tag: "File",
      id: item.key,
      item,
      depth: 0,
    }));

  return [...topFolders, ...topFiles];
}

function buildSectionGroup(
  id: SectionId,
  label: string,
  emptyLabel: string,
  items: ReadonlyArray<SectionFileItem>,
  view: ViewMode,
): SectionGroup {
  const nodes: ReadonlyArray<TreeNode> =
    view === "tree"
      ? buildCompactTree(items, id)
      : [...items]
          .sort((a, b) => compareNames(a.path, b.path))
          .map((item) => ({
            _tag: "File",
            id: item.key,
            item,
            depth: 0,
          }));

  let added = 0;
  let removed = 0;
  const filePaths: string[] = [];
  const checkStates: CheckState[] = [];

  for (const item of items) {
    added += item.stat.added;
    removed += item.stat.removed;
    filePaths.push(item.path);
    checkStates.push(item.checkState);
  }

  return {
    id,
    label,
    emptyLabel,
    fileCount: items.length,
    added,
    removed,
    checkState: aggregateCheckState(checkStates),
    filePaths,
    nodes,
  };
}

/**
 * Groups repository status entries according to Zed's View (Tree/List) and
 * Group By (Staged & Unstaged, Tracked & Untracked, None) settings.
 */
export function buildSections(
  entries: ReadonlyArray<StatusEntry>,
  options: BuildSectionsOptions,
): ReadonlyArray<SectionGroup> {
  switch (options.groupBy) {
    case "staged-unstaged": {
      const stagedItems: SectionFileItem[] = [];
      const unstagedItems: SectionFileItem[] = [];

      for (const entry of entries) {
        const { dirPath, fileName } = splitPath(entry.path);
        const partiallyStaged = entry.stagedKind !== null && entry.unstagedKind !== null;

        if (entry.stagedKind !== null) {
          stagedItems.push({
            key: `staged:${entry.path}`,
            section: "staged",
            path: entry.path,
            origPath: entry.origPath,
            fileName,
            dirPath,
            kind: entry.stagedKind,
            stat: entry.stagedStat,
            checkState: "checked",
            partiallyStaged,
            conflicted: entry.conflicted,
            tracked: entry.tracked,
          });
        }

        if (entry.unstagedKind !== null) {
          unstagedItems.push({
            key: `unstaged:${entry.path}`,
            section: "unstaged",
            path: entry.path,
            origPath: entry.origPath,
            fileName,
            dirPath,
            kind: entry.unstagedKind,
            stat: entry.unstagedStat,
            checkState: "unchecked",
            partiallyStaged,
            conflicted: entry.conflicted,
            tracked: entry.tracked,
          });
        }
      }

      return [
        buildSectionGroup("staged", "Staged", "No staged changes yet", stagedItems, options.view),
        buildSectionGroup("unstaged", "Unstaged", "No unstaged changes", unstagedItems, options.view),
      ];
    }

    case "tracked-untracked": {
      const trackedItems: SectionFileItem[] = [];
      const untrackedItems: SectionFileItem[] = [];

      for (const entry of entries) {
        if (entry.tracked) {
          trackedItems.push(projectCombinedItem(entry, "tracked"));
        } else {
          untrackedItems.push(projectCombinedItem(entry, "untracked"));
        }
      }

      return [
        buildSectionGroup("tracked", "Tracked", "No tracked changes", trackedItems, options.view),
        buildSectionGroup("untracked", "Untracked", "No untracked files", untrackedItems, options.view),
      ];
    }

    case "none": {
      const allItems = entries.map((entry) => projectCombinedItem(entry, "all"));
      return [buildSectionGroup("all", "Changes", "Working tree clean", allItems, options.view)];
    }

    default:
      return casesHandled(options.groupBy);
  }
}

/**
 * Flattens visible tree nodes for keyboard navigation and diff ordering,
 * skipping descendants of collapsed folders.
 */
export function flattenVisibleNodes(
  nodes: ReadonlyArray<TreeNode>,
  collapsedDirs: ReadonlySet<string>,
): ReadonlyArray<TreeNode> {
  const out: TreeNode[] = [];
  function visit(list: ReadonlyArray<TreeNode>): void {
    for (const node of list) {
      out.push(node);
      if (node._tag === "Folder" && !collapsedDirs.has(node.id)) {
        visit(node.children);
      }
    }
  }
  visit(nodes);
  return out;
}
