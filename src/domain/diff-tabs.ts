import {
  casesHandled,
  type DiffScope,
  type DiffSectionKind,
  type SectionFileItem,
} from "./git-types.ts";

export type DiffTab =
  | {
      readonly kind: "uncommitted";
      readonly id: "uncommitted";
      readonly label: "Uncommitted Changes";
    }
  | {
      readonly kind: "unstaged";
      readonly id: "unstaged";
      readonly label: "Unstaged Changes";
    }
  | {
      readonly kind: "staged";
      readonly id: "staged";
      readonly label: "Staged Changes";
    }
  | {
      readonly kind: "branch";
      readonly id: "branch";
      readonly label: string;
    }
  | {
      readonly kind: "file";
      readonly id: string;
      readonly label: string;
      readonly path: string;
      readonly section: DiffSectionKind;
      readonly pinned: boolean;
    };

export type DiffTabState = {
  readonly tabs: ReadonlyArray<DiffTab>;
  readonly activeTabId: string;
};

const UNCOMMITTED_TAB: Extract<DiffTab, { readonly kind: "uncommitted" }> = {
  kind: "uncommitted",
  id: "uncommitted",
  label: "Uncommitted Changes",
};

const UNSTAGED_TAB: Extract<DiffTab, { readonly kind: "unstaged" }> = {
  kind: "unstaged",
  id: "unstaged",
  label: "Unstaged Changes",
};

const STAGED_TAB: Extract<DiffTab, { readonly kind: "staged" }> = {
  kind: "staged",
  id: "staged",
  label: "Staged Changes",
};

function makeBranchTab(baseBranch: string | null): Extract<DiffTab, { readonly kind: "branch" }> {
  return {
    kind: "branch",
    id: "branch",
    label: `Branch vs ${baseBranch ?? "base"}`,
  };
}

/**
 * Creates the initial tab bar state for the active diff scope.
 * Staged and Unstaged tabs open on demand rather than starting pre-opened.
 */
export function createInitialDiffTabs(
  scope: DiffScope,
  baseBranch: string | null,
): DiffTabState {
  if (scope === "branch") {
    return {
      tabs: [makeBranchTab(baseBranch)],
      activeTabId: "branch",
    };
  }
  return {
    tabs: [UNCOMMITTED_TAB],
    activeTabId: "uncommitted",
  };
}

/**
 * Resolves the stacked diff tab to open when clicking a file row in the tree.
 */
export function resolveFileClickTab(
  scope: DiffScope,
  item: SectionFileItem,
  baseBranch: string | null,
): DiffTab {
  if (scope === "branch") {
    return makeBranchTab(baseBranch);
  }
  switch (item.section) {
    case "staged":
      return STAGED_TAB;
    case "unstaged":
      return UNSTAGED_TAB;
    case "tracked":
    case "untracked":
    case "all":
      return UNCOMMITTED_TAB;
    default:
      return casesHandled(item.section);
  }
}

/**
 * Opens a non-file diff tab if not already present and activates it.
 */
export function openDiffTab(state: DiffTabState, tab: DiffTab): DiffTabState {
  const existingIdx = state.tabs.findIndex((t) => t.id === tab.id);
  if (existingIdx !== -1) {
    const existing = state.tabs[existingIdx];
    if (existing && tab.kind === "branch" && existing.label !== tab.label) {
      const nextTabs = state.tabs.map((t, i) => (i === existingIdx ? tab : t));
      return { tabs: nextTabs, activeTabId: tab.id };
    }
    return { tabs: state.tabs, activeTabId: tab.id };
  }
  return {
    tabs: [...state.tabs, tab],
    activeTabId: tab.id,
  };
}

/**
 * Opens or focuses a single-file diff tab, reusing the unpinned preview slot
 * unless the tab is explicitly pinned.
 */
export function openFileDiffTab(
  state: DiffTabState,
  tab: Extract<DiffTab, { readonly kind: "file" }>,
): DiffTabState {
  const existingIdx = state.tabs.findIndex((t) => t.id === tab.id);
  if (existingIdx !== -1) {
    const existing = state.tabs[existingIdx];
    if (existing && existing.kind === "file" && tab.pinned && !existing.pinned) {
      const nextTabs = state.tabs.map((t, i) =>
        i === existingIdx ? { ...existing, pinned: true } : t,
      );
      return { tabs: nextTabs, activeTabId: tab.id };
    }
    return { tabs: state.tabs, activeTabId: tab.id };
  }

  if (!tab.pinned) {
    const previewIdx = state.tabs.findIndex((t) => t.kind === "file" && !t.pinned);
    if (previewIdx !== -1) {
      const nextTabs = state.tabs.map((t, i) => (i === previewIdx ? tab : t));
      return { tabs: nextTabs, activeTabId: tab.id };
    }
  }

  return {
    tabs: [...state.tabs, tab],
    activeTabId: tab.id,
  };
}

/**
 * Reports whether a tab should render a close button and accept close actions.
 */
export function isDiffTabClosable(state: DiffTabState, tabId: string): boolean {
  const tab = state.tabs.find((t) => t.id === tabId);
  if (!tab) {
    return false;
  }
  switch (tab.kind) {
    case "staged":
    case "unstaged":
    case "file":
      return true;
    case "uncommitted":
    case "branch":
      return state.tabs.length > 1;
    default:
      return casesHandled(tab);
  }
}

/**
 * Closes a closable tab, focusing the neighbor tab or falling back to the
 * scope's default stacked diff tab when closing the last remaining tab.
 */
export function closeDiffTab(
  state: DiffTabState,
  tabId: string,
  scope: DiffScope,
  baseBranch: string | null,
): DiffTabState {
  if (!isDiffTabClosable(state, tabId)) {
    return state;
  }
  const closedIdx = state.tabs.findIndex((t) => t.id === tabId);
  if (closedIdx === -1) {
    return state;
  }

  const remaining = state.tabs.filter((t) => t.id !== tabId);
  if (remaining.length === 0) {
    return createInitialDiffTabs(scope, baseBranch);
  }

  if (state.activeTabId !== tabId) {
    return { tabs: remaining, activeTabId: state.activeTabId };
  }

  const nextTab = remaining[Math.min(closedIdx, remaining.length - 1)];
  return {
    tabs: remaining,
    activeTabId: nextTab?.id ?? remaining[0]?.id ?? "uncommitted",
  };
}
