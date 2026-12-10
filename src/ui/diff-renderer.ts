import { isDiffTabClosable, type DiffTab } from "../domain/diff-tabs.ts";
import type { DiffHunk, DiffLine, DiffScope, DiffStyle, FileDiff } from "../domain/git-types.ts";
import {
  highlightHunkSides,
  mergeSyntaxWithWordDiff,
  type SyntaxSpan,
} from "../domain/syntax-highlight.ts";
import {
  computeInlineWordDiff,
  pairChangedLines,
  type InlineSegment,
} from "../domain/word-diff.ts";

export type { DiffTab };

export type DiffRenderState = {
  readonly tabs: ReadonlyArray<DiffTab>;
  readonly activeTabId: string;
  readonly diffs: ReadonlyArray<FileDiff>;
  readonly totalAdded: number;
  readonly totalRemoved: number;
  readonly omittedFiles: number;
  readonly totalDiffFiles: number;
  readonly scope: DiffScope;
  readonly diffStyle: DiffStyle;
  readonly collapsedDiffKeys: ReadonlySet<string>;
  readonly confirmRestoreKey: string | null;
  readonly confirmDiscardHunkId: string | null;
  readonly loadingFullKey: string | null;
  readonly focusedHunkId: string | null;
  readonly hasStaged: boolean;
  readonly hasUnstaged: boolean;
  readonly busy: boolean;
  readonly loading: boolean;
};

export type DiffCallbacks = {
  readonly onShowChanges: () => void;
  readonly onSelectTab: (tabId: string) => void;
  readonly onCloseTab: (tabId: string) => void;
  readonly onToggleDiffStyle: (style: DiffStyle) => void;
  readonly onNavigateHunk: (delta: -1 | 1) => void;
  readonly onToggleCardCollapse: (key: string) => void;
  readonly onCollapseAllDiffs: (collapse: boolean) => void;
  readonly onOpenFile: (path: string, line?: number) => void;
  readonly onStageAll: () => void;
  readonly onUnstageAll: () => void;
  readonly onStageFile: (path: string) => void;
  readonly onUnstageFile: (path: string) => void;
  readonly onStageHunk: (patch: string, direction: "stage" | "unstage") => void;
  readonly onRequestDiscardHunk: (hunkId: string | null) => void;
  readonly onConfirmDiscardHunk: (patch: string) => void;
  readonly onRequestRestoreFile: (key: string | null) => void;
  readonly onConfirmRestoreFile: (path: string, untracked: boolean) => void;
  readonly onLoadFullDiff: (diff: FileDiff) => void;
};

const SVG_CHEVRON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6 8 9.5 11.5 6"/></svg>`;
const SVG_UNIFIED = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M5 6h6M5 10h6" stroke-linecap="round"/></svg>`;
const SVG_SPLIT = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M8 2.5v11"/></svg>`;
const SVG_UP = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7"/></svg>`;
const SVG_DOWN = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.5v9M4.5 9 8 12.5 11.5 9"/></svg>`;
const SVG_BRANCH = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="3.5" r="1.5"/><circle cx="5" cy="12.5" r="1.5"/><circle cx="11.5" cy="6.5" r="1.5"/><path d="M5 5v6M11.5 8c0 2-1.5 3-6.5 3"/></svg>`;
const SVG_BACK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5 5.5 8 10 12.5"/></svg>`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

type GutterBarKind = "added" | "modified" | "deleted" | null;

type EnrichedLine = {
  readonly line: DiffLine;
  readonly segments: ReadonlyArray<InlineSegment> | null;
  readonly syntax: ReadonlyArray<SyntaxSpan> | null;
  readonly gutterBar: GutterBarKind;
};

type SplitPair = {
  readonly left: EnrichedLine | null;
  readonly right: EnrichedLine | null;
};

type EnrichedHunk = {
  readonly unified: ReadonlyArray<EnrichedLine>;
  readonly split: ReadonlyArray<SplitPair>;
};

const enrichedHunkCache = new WeakMap<DiffHunk, EnrichedHunk>();

function getEnrichedHunk(hunk: DiffHunk, filePath: string): EnrichedHunk {
  const cached = enrichedHunkCache.get(hunk);
  if (cached) {
    return cached;
  }
  const computed = enrichHunkLines(hunk.lines, filePath);
  enrichedHunkCache.set(hunk, computed);
  return computed;
}

/**
 * Pairs adjacent deletion and addition blocks using similarity-based monotonic
 * alignment (never pairing unrelated lines by index or splitting on `\ No newline`)
 * and attaches dual-side syntax highlight tokens.
 */
export function enrichHunkLines(lines: ReadonlyArray<DiffLine>, filePath = ""): EnrichedHunk {
  const syntaxByIndex = filePath ? highlightHunkSides(lines, filePath) : new Map<number, ReadonlyArray<SyntaxSpan>>();
  const unified: EnrichedLine[] = [];
  const split: SplitPair[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line) {
      i += 1;
      continue;
    }

    if (line.kind === "context" || line.kind === "meta") {
      const entry: EnrichedLine = {
        line,
        segments: null,
        syntax: syntaxByIndex.get(i) ?? null,
        gutterBar: null,
      };
      unified.push(entry);
      split.push({ left: entry, right: entry });
      i += 1;
      continue;
    }

    if (line.kind === "del") {
      const dels: Array<{ readonly line: DiffLine; readonly index: number }> = [];
      const delMetas: DiffLine[] = [];
      while (i < lines.length && lines[i]?.kind === "del") {
        const cur = lines[i];
        if (cur) {
          dels.push({ line: cur, index: i });
        }
        i += 1;
      }
      // Keep `\ No newline at end of file` attached to the deletion side so it does not split del/add pairing.
      while (i < lines.length && lines[i]?.kind === "meta") {
        const cur = lines[i];
        if (cur) {
          delMetas.push(cur);
        }
        i += 1;
      }
      const adds: Array<{ readonly line: DiffLine; readonly index: number }> = [];
      const addMetas: DiffLine[] = [];
      while (i < lines.length && lines[i]?.kind === "add") {
        const cur = lines[i];
        if (cur) {
          adds.push({ line: cur, index: i });
        }
        i += 1;
      }
      while (i < lines.length && lines[i]?.kind === "meta") {
        const cur = lines[i];
        if (cur) {
          addMetas.push(cur);
        }
        i += 1;
      }

      const matches = pairChangedLines(
        dels.map((d) => d.line.text),
        adds.map((a) => a.line.text),
      );
      const delSegMap = new Map<number, ReadonlyArray<InlineSegment>>();
      const addSegMap = new Map<number, ReadonlyArray<InlineSegment>>();

      for (const m of matches) {
        const dLine = dels[m.delIndex]?.line;
        const aLine = adds[m.addIndex]?.line;
        if (!dLine || !aLine) {
          continue;
        }
        const pair = computeInlineWordDiff(dLine.text, aLine.text);
        delSegMap.set(m.delIndex, pair.delSegments);
        addSegMap.set(m.addIndex, pair.addSegments);
      }

      const blockBar: GutterBarKind = adds.length > 0 ? "modified" : "deleted";
      const delEnriched: EnrichedLine[] = dels.map((d, idx) => ({
        line: d.line,
        segments: delSegMap.get(idx) ?? null,
        syntax: syntaxByIndex.get(d.index) ?? null,
        gutterBar: blockBar,
      }));
      const addEnriched: EnrichedLine[] = adds.map((a, idx) => ({
        line: a.line,
        segments: addSegMap.get(idx) ?? null,
        syntax: syntaxByIndex.get(a.index) ?? null,
        gutterBar: blockBar,
      }));

      for (const d of delEnriched) {
        unified.push(d);
      }
      for (const m of delMetas) {
        unified.push({ line: m, segments: null, syntax: null, gutterBar: null });
      }
      for (const a of addEnriched) {
        unified.push(a);
      }
      for (const m of addMetas) {
        unified.push({ line: m, segments: null, syntax: null, gutterBar: null });
      }

      // Align split rows on matched line anchors so unrelated insertions sit cleanly across empty cells.
      let di = 0;
      let ai = 0;
      for (const m of matches) {
        while (di < m.delIndex && ai < m.addIndex) {
          split.push({ left: delEnriched[di] ?? null, right: addEnriched[ai] ?? null });
          di += 1;
          ai += 1;
        }
        while (di < m.delIndex) {
          split.push({ left: delEnriched[di] ?? null, right: null });
          di += 1;
        }
        while (ai < m.addIndex) {
          split.push({ left: null, right: addEnriched[ai] ?? null });
          ai += 1;
        }
        split.push({ left: delEnriched[m.delIndex] ?? null, right: addEnriched[m.addIndex] ?? null });
        di = m.delIndex + 1;
        ai = m.addIndex + 1;
      }
      while (di < delEnriched.length && ai < addEnriched.length) {
        split.push({ left: delEnriched[di] ?? null, right: addEnriched[ai] ?? null });
        di += 1;
        ai += 1;
      }
      while (di < delEnriched.length) {
        split.push({ left: delEnriched[di] ?? null, right: null });
        di += 1;
      }
      while (ai < addEnriched.length) {
        split.push({ left: null, right: addEnriched[ai] ?? null });
        ai += 1;
      }

      const maxMeta = Math.max(delMetas.length, addMetas.length);
      for (let k = 0; k < maxMeta; k += 1) {
        const dm = delMetas[k];
        const am = addMetas[k];
        split.push({
          left: dm ? { line: dm, segments: null, syntax: null, gutterBar: null } : null,
          right: am ? { line: am, segments: null, syntax: null, gutterBar: null } : null,
        });
      }
      continue;
    }

    if (line.kind === "add") {
      const entry: EnrichedLine = {
        line,
        segments: null,
        syntax: syntaxByIndex.get(i) ?? null,
        gutterBar: "added",
      };
      unified.push(entry);
      split.push({ left: null, right: entry });
      i += 1;
    }
  }

  return { unified, split };
}

function appendTokenNode(
  parent: HTMLElement,
  text: string,
  color: string | null,
  italic: boolean,
  bold: boolean,
): void {
  if (!color && !italic && !bold) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  const span = document.createElement("span");
  if (color) {
    span.style.color = color;
  }
  if (italic) {
    span.classList.add("tok-italic");
  }
  if (bold) {
    span.classList.add("tok-bold");
  }
  span.textContent = text;
  parent.appendChild(span);
}

function appendHighlightedText(
  cell: HTMLElement,
  entry: EnrichedLine,
  wordClass: "word-add" | "word-del" | null,
): void {
  const composed = mergeSyntaxWithWordDiff(entry.syntax, entry.segments, entry.line.text);
  if (composed.length === 0) {
    return;
  }

  let activeWordWrap: HTMLElement | null = null;
  for (const seg of composed) {
    if (seg.changed && wordClass) {
      if (!activeWordWrap) {
        activeWordWrap = el("span", wordClass);
        cell.appendChild(activeWordWrap);
      }
      appendTokenNode(activeWordWrap, seg.text, seg.color, seg.italic, seg.bold);
    } else {
      activeWordWrap = null;
      appendTokenNode(cell, seg.text, seg.color, seg.italic, seg.bold);
    }
  }
}

function buildLineNumberCell(
  lineNumber: number | null,
  extraClasses: string,
  filePath: string,
  onOpenFile?: (path: string, line?: number) => void,
): HTMLTableCellElement {
  const td = el("td", extraClasses ? `diff-ln ${extraClasses}` : "diff-ln");
  if (lineNumber === null) {
    return td;
  }
  if (!onOpenFile) {
    td.appendChild(el("span", "diff-ln-text", String(lineNumber)));
    return td;
  }
  const btn = el("button", "diff-ln-btn", String(lineNumber));
  btn.type = "button";
  btn.title = `Open ${filePath}:${lineNumber}`;
  btn.setAttribute("aria-label", `Open ${filePath} at line ${lineNumber}`);
  btn.addEventListener("click", () => onOpenFile(filePath, lineNumber));
  td.appendChild(btn);
  return td;
}

function renderUnifiedTable(
  hunk: DiffHunk,
  filePath: string,
  onOpenFile: (path: string, line?: number) => void,
): HTMLElement {
  const wrap = el("div", "diff-table-wrap");
  const table = el("table", "diff-table diff-table-unified");
  const colgroup = document.createElement("colgroup");
  for (const w of ["48px", "calc(100% - 48px)"]) {
    const col = document.createElement("col");
    col.style.inlineSize = w;
    colgroup.appendChild(col);
  }
  table.appendChild(colgroup);
  const tbody = document.createElement("tbody");
  const { unified } = getEnrichedHunk(hunk, filePath);

  for (const entry of unified) {
    const { line } = entry;
    const tr = document.createElement("tr");
    tr.className = `diff-row-${line.kind}`;

    // Zed unified diff uses one new-file line-number column and leaves deleted lines blank.
    const barClass = entry.gutterBar ? `diff-bar-${entry.gutterBar}` : "";
    const shownLine = line.kind === "del" ? null : line.newLine;
    const lnTd = buildLineNumberCell(shownLine, barClass, filePath, onOpenFile);

    const codeTd = el("td", "diff-code");
    if (line.kind === "add") {
      appendHighlightedText(codeTd, entry, "word-add");
    } else if (line.kind === "del") {
      appendHighlightedText(codeTd, entry, "word-del");
    } else if (line.kind === "context") {
      appendHighlightedText(codeTd, entry, null);
    } else {
      codeTd.textContent = line.text;
    }

    tr.append(lnTd, codeTd);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

function renderSplitTable(
  hunk: DiffHunk,
  filePath: string,
  onOpenFile: (path: string, line?: number) => void,
): HTMLElement {
  const wrap = el("div", "diff-table-wrap");
  const table = el("table", "diff-table diff-table-split");
  const colgroup = document.createElement("colgroup");
  const widths = ["48px", "calc(50% - 48px)", "48px", "calc(50% - 48px)"];
  for (const w of widths) {
    const col = document.createElement("col");
    col.style.inlineSize = w;
    colgroup.appendChild(col);
  }
  table.appendChild(colgroup);

  const tbody = document.createElement("tbody");
  const { split } = getEnrichedHunk(hunk, filePath);

  for (const pair of split) {
    const tr = document.createElement("tr");

    if (pair.left) {
      const isDel = pair.left.line.kind === "del";
      const cls = isDel ? "diff-row-del" : "";
      const barClass = pair.left.gutterBar ? `diff-bar-${pair.left.gutterBar}` : "";
      const lnClasses = [cls, barClass].filter(Boolean).join(" ");
      const ln = buildLineNumberCell(
        isDel ? null : pair.left.line.oldLine,
        lnClasses,
        filePath,
        isDel ? undefined : onOpenFile,
      );
      const code = el("td", cls ? `diff-code ${cls}` : "diff-code");
      if (isDel) {
        appendHighlightedText(code, pair.left, "word-del");
      } else if (pair.left.line.kind === "context") {
        appendHighlightedText(code, pair.left, null);
      } else {
        code.textContent = pair.left.line.text;
      }
      tr.append(ln, code);
    } else {
      tr.append(
        el("td", "diff-ln diff-cell-empty"),
        el("td", "diff-code diff-cell-empty"),
      );
    }

    if (pair.right) {
      const isAdd = pair.right.line.kind === "add";
      const cls = isAdd ? "diff-row-add" : "";
      const barClass = pair.right.gutterBar ? `diff-bar-${pair.right.gutterBar}` : "";
      const lnClasses = ["diff-split-sep", cls, barClass].filter(Boolean).join(" ");
      const ln = buildLineNumberCell(pair.right.line.newLine, lnClasses, filePath, onOpenFile);
      const code = el("td", cls ? `diff-code ${cls}` : "diff-code");
      if (isAdd) {
        appendHighlightedText(code, pair.right, "word-add");
      } else if (pair.right.line.kind === "context") {
        appendHighlightedText(code, pair.right, null);
      } else {
        code.textContent = pair.right.line.text;
      }
      tr.append(ln, code);
    } else {
      tr.append(
        el("td", "diff-ln diff-split-sep diff-cell-empty"),
        el("td", "diff-code diff-cell-empty"),
      );
    }

    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

/**
 * Renders the Zed-style Project Diff pane: diff tabs (Uncommitted / Unstaged /
 * Staged + single-file tabs), hunk navigation toolbar, word-highlighted diffs,
 * sticky file headers with checkboxes, and truncation / lazy-load banners.
 */
export function renderDiffPane(
  mount: HTMLElement,
  state: DiffRenderState,
  callbacks: DiffCallbacks,
): HTMLElement {
  mount.innerHTML = "";

  // 1. Zed Diff Tabs Bar (with narrow-only back button to Changes tree)
  const tabBar = el("div", "diff-tab-bar");

  const backBtn = el("button", "diff-back-btn");
  backBtn.type = "button";
  backBtn.title = "Back to Changes";
  backBtn.setAttribute("aria-label", "Back to Changes");
  const backIcon = el("span", "row-icon");
  backIcon.innerHTML = SVG_BACK;
  backBtn.append(backIcon, el("span", undefined, "Changes"));
  backBtn.addEventListener("click", () => callbacks.onShowChanges());
  tabBar.appendChild(backBtn);

  const tabList = el("div", "diff-tabs-scroll");
  tabList.setAttribute("role", "tablist");

  const tabState = { tabs: state.tabs, activeTabId: state.activeTabId };
  let activeTabBtn: HTMLButtonElement | null = null;
  for (const tab of state.tabs) {
    const isActive = tab.id === state.activeTabId;
    const btn = el("button", "diff-tab");
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(isActive));
    if (isActive) {
      activeTabBtn = btn;
    }

    const icon = el("span", "row-icon");
    icon.innerHTML = SVG_BRANCH;
    btn.appendChild(icon);
    btn.appendChild(el("span", undefined, tab.label));

    const closable = isDiffTabClosable(tabState, tab.id);
    if (closable) {
      const close = el("span", "diff-tab-close", "×");
      close.title = `Close ${tab.label}`;
      close.addEventListener("click", (ev) => {
        ev.stopPropagation();
        callbacks.onCloseTab(tab.id);
      });
      btn.appendChild(close);

      btn.addEventListener("mousedown", (ev) => {
        if (ev.button === 1) {
          ev.preventDefault();
        }
      });
      btn.addEventListener("auxclick", (ev) => {
        if (ev.button === 1) {
          ev.preventDefault();
          callbacks.onCloseTab(tab.id);
        }
      });
    }

    btn.addEventListener("click", () => callbacks.onSelectTab(tab.id));
    tabList.appendChild(btn);
  }
  tabBar.appendChild(tabList);
  mount.appendChild(tabBar);
  if (activeTabBtn) {
    const tabLeft = activeTabBtn.offsetLeft;
    const tabRight = tabLeft + activeTabBtn.offsetWidth;
    if (tabLeft < tabList.scrollLeft) {
      tabList.scrollLeft = tabLeft;
    } else if (tabRight > tabList.scrollLeft + tabList.clientWidth) {
      tabList.scrollLeft = tabRight - tabList.clientWidth;
    }
  }

  // 2. Zed Diff Toolbar (Unified/Split, Total Stats, Prev/Next Hunk, Stage/Unstage, Collapse)
  const toolbar = el("div", "diff-toolbar");
  const left = el("div", "diff-toolbar-left");

  const unifiedBtn = el("button", "icon-btn");
  unifiedBtn.type = "button";
  unifiedBtn.title = "Unified diff view";
  unifiedBtn.setAttribute("aria-label", "Unified diff view");
  unifiedBtn.setAttribute("aria-pressed", String(state.diffStyle === "unified"));
  unifiedBtn.innerHTML = SVG_UNIFIED;
  unifiedBtn.addEventListener("click", () => callbacks.onToggleDiffStyle("unified"));

  const splitBtn = el("button", "icon-btn");
  splitBtn.type = "button";
  splitBtn.title = "Split side-by-side diff view";
  splitBtn.setAttribute("aria-label", "Split side-by-side diff view");
  splitBtn.setAttribute("aria-pressed", String(state.diffStyle === "split"));
  splitBtn.innerHTML = SVG_SPLIT;
  splitBtn.addEventListener("click", () => callbacks.onToggleDiffStyle("split"));

  left.append(unifiedBtn, splitBtn, el("span", "toolbar-sep"));

  const stats = el("span", "diff-stats");
  stats.appendChild(el("span", "stat-add", `+${state.totalAdded.toLocaleString()}`));
  stats.appendChild(el("span", "stat-del", `-${state.totalRemoved.toLocaleString()}`));
  left.appendChild(stats);

  left.appendChild(el("span", "toolbar-sep"));

  const prevHunkBtn = el("button", "icon-btn");
  prevHunkBtn.type = "button";
  prevHunkBtn.title = "Previous hunk (p)";
  prevHunkBtn.setAttribute("aria-label", "Previous hunk");
  prevHunkBtn.disabled = state.diffs.length === 0;
  prevHunkBtn.innerHTML = SVG_UP;
  prevHunkBtn.addEventListener("click", () => callbacks.onNavigateHunk(-1));

  const nextHunkBtn = el("button", "icon-btn");
  nextHunkBtn.type = "button";
  nextHunkBtn.title = "Next hunk (n)";
  nextHunkBtn.setAttribute("aria-label", "Next hunk");
  nextHunkBtn.disabled = state.diffs.length === 0;
  nextHunkBtn.innerHTML = SVG_DOWN;
  nextHunkBtn.addEventListener("click", () => callbacks.onNavigateHunk(1));

  left.append(prevHunkBtn, nextHunkBtn);
  toolbar.appendChild(left);

  const right = el("div", "diff-toolbar-right");
  const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
  if (state.scope === "uncommitted" && activeTab) {
    if (activeTab.kind === "file") {
      if (activeTab.section === "staged") {
        const unstageFileBtn = el("button", "btn btn-ghost", "Unstage File");
        unstageFileBtn.type = "button";
        unstageFileBtn.disabled = state.busy || state.diffs.length === 0;
        unstageFileBtn.addEventListener("click", () => callbacks.onUnstageFile(activeTab.path));
        right.appendChild(unstageFileBtn);
      } else {
        const stageFileBtn = el("button", "btn btn-ghost", "Stage File");
        stageFileBtn.type = "button";
        stageFileBtn.disabled = state.busy || state.diffs.length === 0;
        stageFileBtn.addEventListener("click", () => callbacks.onStageFile(activeTab.path));
        right.appendChild(stageFileBtn);
      }
    } else if (activeTab.kind === "staged") {
      const unstageAllBtn = el("button", "btn btn-ghost", "Unstage All");
      unstageAllBtn.type = "button";
      unstageAllBtn.disabled = state.busy || !state.hasStaged;
      unstageAllBtn.addEventListener("click", () => callbacks.onUnstageAll());
      right.appendChild(unstageAllBtn);
    } else if (activeTab.kind === "unstaged") {
      const stageAllBtn = el("button", "btn btn-ghost", "Stage All");
      stageAllBtn.type = "button";
      stageAllBtn.disabled = state.busy || !state.hasUnstaged;
      stageAllBtn.addEventListener("click", () => callbacks.onStageAll());
      right.appendChild(stageAllBtn);
    } else if (activeTab.kind === "uncommitted") {
      const showUnstage = state.hasStaged && !state.hasUnstaged;
      const actionBtn = el("button", "btn btn-ghost", showUnstage ? "Unstage All" : "Stage All");
      actionBtn.type = "button";
      actionBtn.disabled = state.busy || (showUnstage ? !state.hasStaged : !state.hasUnstaged);
      actionBtn.addEventListener("click", () => {
        if (showUnstage) {
          callbacks.onUnstageAll();
        } else {
          callbacks.onStageAll();
        }
      });
      right.appendChild(actionBtn);
    }
  }

  const allCollapsed =
    state.diffs.length > 0 && state.diffs.every((d) => state.collapsedDiffKeys.has(d.key));
  const toggleAllBtn = el("button", "btn btn-ghost", allCollapsed ? "Expand All" : "Collapse All");
  toggleAllBtn.type = "button";
  toggleAllBtn.disabled = state.diffs.length === 0;
  toggleAllBtn.addEventListener("click", () => callbacks.onCollapseAllDiffs(!allCollapsed));
  right.appendChild(toggleAllBtn);

  toolbar.appendChild(right);
  mount.appendChild(toolbar);

  // 3. Scrollable Stacked Multibuffer
  const scroll = el("div", "diff-scroll");

  if (state.omittedFiles > 0) {
    const omitted = el("div", "omitted-banner");
    omitted.appendChild(
      el(
        "span",
        undefined,
        `Showing ${state.diffs.length} prioritized files (${state.omittedFiles.toLocaleString()} additional files omitted for speed). Click any file in the tree to load its diff on demand.`,
      ),
    );
    scroll.appendChild(omitted);
  }

  if (state.loading && state.diffs.length === 0) {
    scroll.appendChild(el("div", "empty-pane", "Loading project diff…"));
    mount.appendChild(scroll);
    return scroll;
  }

  if (state.diffs.length === 0) {
    const msg =
      state.activeTabId === "staged"
        ? "No staged changes yet."
        : state.activeTabId === "unstaged"
          ? "No unstaged changes."
          : "No diffs to display.";
    scroll.appendChild(el("div", "empty-pane", msg));
    mount.appendChild(scroll);
    return scroll;
  }

  for (const diff of state.diffs) {
    const card = el("section", "diff-card");
    card.dataset["diffKey"] = diff.key;
    card.dataset["filePath"] = diff.path;

    const collapsed = state.collapsedDiffKeys.has(diff.key);

    // Sticky Zed File Header: padded backdrop holding a rounded, bordered trigger bar
    const headerWrap = el("div", "diff-card-header-wrap");
    const header = el("header", "diff-card-header");
    if (state.confirmRestoreKey === diff.key) {
      header.dataset["confirming"] = "true";
    }

    const collapseBtn = el("button", "icon-btn diff-collapse-btn");
    collapseBtn.type = "button";
    collapseBtn.setAttribute("aria-expanded", String(!collapsed));
    collapseBtn.setAttribute("aria-label", collapsed ? `Expand ${diff.path}` : `Collapse ${diff.path}`);
    const chev = el("span", "chevron");
    chev.dataset["collapsed"] = String(collapsed);
    chev.innerHTML = SVG_CHEVRON;
    collapseBtn.appendChild(chev);
    collapseBtn.addEventListener("click", () => callbacks.onToggleCardCollapse(diff.key));
    header.appendChild(collapseBtn);

    if (state.scope === "uncommitted") {
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "stage-checkbox";
      cb.checked = diff.section === "staged";
      cb.disabled = state.busy;
      cb.title = diff.section === "staged" ? "Unstage File" : "Stage File";
      cb.setAttribute(
        "aria-label",
        diff.section === "staged" ? `Unstage ${diff.path}` : `Stage ${diff.path}`,
      );
      cb.addEventListener("change", () => {
        if (diff.section === "staged") {
          callbacks.onUnstageFile(diff.path);
        } else {
          callbacks.onStageFile(diff.path);
        }
      });
      header.appendChild(cb);
    }

    const titleArea = el("div", "diff-card-title");
    titleArea.title = diff.origPath ? `${diff.origPath} -> ${diff.path}` : diff.path;

    const pathWrap = el("span", "diff-path-text");
    const slashIdx = diff.path.lastIndexOf("/");
    const fileName = slashIdx !== -1 ? diff.path.slice(slashIdx + 1) : diff.path;
    const dirPath = slashIdx !== -1 ? diff.path.slice(0, slashIdx + 1) : "";

    const fileBtn = el("button", `diff-path-file-btn kind-${diff.kind}`, fileName);
    fileBtn.type = "button";
    fileBtn.title = `Open ${diff.path}`;
    fileBtn.setAttribute("aria-label", `Open ${diff.path}`);
    fileBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      callbacks.onOpenFile(diff.path);
    });
    pathWrap.appendChild(fileBtn);

    if (dirPath) {
      pathWrap.appendChild(el("span", "diff-path-dir", dirPath));
    }
    if (diff.origPath) {
      pathWrap.appendChild(el("span", "diff-path-dir", `← ${diff.origPath}`));
    }
    titleArea.appendChild(pathWrap);
    titleArea.addEventListener("click", () => callbacks.onToggleCardCollapse(diff.key));
    header.appendChild(titleArea);

    const statsWrap = el("span", "diff-stats diff-header-stats");
    if (diff.binary) {
      statsWrap.appendChild(el("span", "stat-bin", "BIN"));
    } else if (diff.added > 0 || diff.removed > 0) {
      statsWrap.appendChild(el("span", "stat-add", `+${diff.added}`));
      statsWrap.appendChild(el("span", "stat-del", `-${diff.removed}`));
    }
    header.appendChild(statsWrap);

    const actions = el("div", "diff-card-actions");

    const openBtn = el("button", "btn btn-ghost", "Open File");
    openBtn.type = "button";
    openBtn.addEventListener("click", () => callbacks.onOpenFile(diff.path));
    actions.appendChild(openBtn);

    if (state.scope === "uncommitted" && diff.section !== "staged") {
      if (state.confirmRestoreKey === diff.key) {
        const confirmBtn = el(
          "button",
          "btn btn-danger",
          diff.kind === "untracked" ? "Delete" : "Restore",
        );
        confirmBtn.type = "button";
        confirmBtn.disabled = state.busy;
        confirmBtn.addEventListener("click", () =>
          callbacks.onConfirmRestoreFile(diff.path, diff.kind === "untracked"),
        );
        const cancelBtn = el("button", "btn btn-ghost", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", () => callbacks.onRequestRestoreFile(null));
        actions.append(confirmBtn, cancelBtn);
      } else {
        const restoreBtn = el(
          "button",
          "btn btn-ghost",
          diff.kind === "untracked" ? "Delete" : "Restore",
        );
        restoreBtn.type = "button";
        restoreBtn.disabled = state.busy;
        restoreBtn.addEventListener("click", () => callbacks.onRequestRestoreFile(diff.key));
        actions.appendChild(restoreBtn);
      }
    }

    header.appendChild(actions);
    headerWrap.appendChild(header);
    card.appendChild(headerWrap);

    const body = el("div", "diff-card-body");
    body.dataset["collapsed"] = String(collapsed);

    if (!collapsed) {
      populateDiffCardBody(body, diff, state, callbacks);
    }

    card.appendChild(body);
    scroll.appendChild(card);
  }

  mount.appendChild(scroll);
  return scroll;
}

/**
 * Renders (or lazily populates) the hunks and truncation footer inside a diff card body.
 * Exported so callers can expand collapsed cards in place without re-rendering the diff pane.
 */
export function populateDiffCardBody(
  body: HTMLElement,
  diff: FileDiff,
  state: Pick<
    DiffRenderState,
    "scope" | "diffStyle" | "focusedHunkId" | "confirmDiscardHunkId" | "loadingFullKey" | "busy"
  >,
  callbacks: Pick<
    DiffCallbacks,
    "onOpenFile" | "onStageHunk" | "onRequestDiscardHunk" | "onConfirmDiscardHunk" | "onLoadFullDiff"
  >,
): void {
  body.innerHTML = "";
  body.dataset["populated"] = "true";

  if (diff.message && diff.hunks.length === 0) {
    body.appendChild(el("div", "diff-message", diff.message));
    return;
  }

  for (const hunk of diff.hunks) {
    const hunkBlock = el("div", "diff-hunk");
    hunkBlock.dataset["hunkId"] = hunk.id;
    hunkBlock.dataset["oldStart"] = String(hunk.oldStart);
    hunkBlock.dataset["focusedHunk"] = String(state.focusedHunkId === hunk.id);

    if (state.scope === "uncommitted" && hunk.patch.length > 0 && diff.kind !== "untracked") {
      const isStaged = diff.section === "staged";
      const isConfirming = !isStaged && state.confirmDiscardHunkId === hunk.id;
      if (isConfirming) {
        hunkBlock.dataset["confirming"] = "true";
      }

      const actionsWrap = el("div", "hunk-floating-actions");
      const hunkBtn = el("button", "btn btn-ghost hunk-action-btn", isStaged ? "Unstage" : "Stage");
      hunkBtn.type = "button";
      hunkBtn.title = isStaged ? "Unstage Hunk" : "Stage Hunk";
      hunkBtn.disabled = state.busy;
      hunkBtn.addEventListener("click", () =>
        callbacks.onStageHunk(hunk.patch, isStaged ? "unstage" : "stage"),
      );
      actionsWrap.appendChild(hunkBtn);

      if (!isStaged) {
        if (isConfirming) {
          const confirmBtn = el("button", "btn btn-danger hunk-action-btn", "Confirm");
          confirmBtn.type = "button";
          confirmBtn.title = "Confirm Discard Hunk";
          confirmBtn.disabled = state.busy;
          confirmBtn.addEventListener("click", () => callbacks.onConfirmDiscardHunk(hunk.patch));

          const cancelBtn = el("button", "btn btn-ghost hunk-action-btn", "Cancel");
          cancelBtn.type = "button";
          cancelBtn.disabled = state.busy;
          cancelBtn.addEventListener("click", () => callbacks.onRequestDiscardHunk(null));
          actionsWrap.append(confirmBtn, cancelBtn);
        } else {
          const restoreBtn = el("button", "btn btn-ghost hunk-action-btn", "Restore");
          restoreBtn.type = "button";
          restoreBtn.title = "Restore Hunk";
          restoreBtn.disabled = state.busy;
          restoreBtn.addEventListener("click", () => callbacks.onRequestDiscardHunk(hunk.id));
          actionsWrap.appendChild(restoreBtn);
        }
      }

      hunkBlock.appendChild(actionsWrap);
    }

    hunkBlock.appendChild(
      state.diffStyle === "split"
        ? renderSplitTable(hunk, diff.path, callbacks.onOpenFile)
        : renderUnifiedTable(hunk, diff.path, callbacks.onOpenFile),
    );
    body.appendChild(hunkBlock);
  }

  if (diff.truncated) {
    const truncBar = el("div", "diff-truncation-bar");
    const shownCount = diff.hunks.reduce((sum, h) => sum + h.lines.length, 0);
    truncBar.appendChild(
      el(
        "span",
        undefined,
        `Diff truncated: showing ${shownCount.toLocaleString()} of ${diff.totalLines.toLocaleString()} lines.`,
      ),
    );
    const loadBtn = el(
      "button",
      "btn",
      state.loadingFullKey === diff.key ? "Loading…" : "Load Full Diff",
    );
    loadBtn.type = "button";
    loadBtn.disabled = state.loadingFullKey === diff.key;
    loadBtn.addEventListener("click", () => callbacks.onLoadFullDiff(diff));
    truncBar.appendChild(loadBtn);
    body.appendChild(truncBar);
  }
}
