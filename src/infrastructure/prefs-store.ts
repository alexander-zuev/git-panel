import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { DEFAULT_PREFS, type UiPrefs } from "../domain/git-types.ts";

const UiPrefsSchema = z.object({
  view: z.enum(["tree", "list"]).catch(DEFAULT_PREFS.view),
  groupBy: z
    .enum(["staged-unstaged", "tracked-untracked", "none"])
    .catch(DEFAULT_PREFS.groupBy),
  diffStyle: z.enum(["unified", "split"]).catch(DEFAULT_PREFS.diffStyle),
  scope: z.enum(["uncommitted", "branch"]).catch(DEFAULT_PREFS.scope),
  activeRepo: z.string().nullable().catch(null),
  baseBranch: z.string().nullable().catch(null),
  collapsedSections: z.array(z.string()).catch([]),
  collapsedDirs: z.array(z.string()).catch([]),
  recentRepos: z.record(z.string(), z.number()).catch({}),
  commitDrafts: z.record(z.string(), z.string()).catch({}),
});

export type PrefsStore = {
  readonly load: () => Promise<UiPrefs>;
  readonly save: (patch: Partial<UiPrefs>) => Promise<UiPrefs>;
};

export function createPrefsStore(dataDir: string): PrefsStore {
  const filePath = join(dataDir, "prefs.json");
  let writeQueue: Promise<unknown> = Promise.resolve();

  async function load(): Promise<UiPrefs> {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsedJson: unknown = JSON.parse(raw);
      const parsed = UiPrefsSchema.safeParse(parsedJson);
      return parsed.success ? parsed.data : DEFAULT_PREFS;
    } catch {
      return DEFAULT_PREFS;
    }
  }

  async function writePatch(patch: Partial<UiPrefs>): Promise<UiPrefs> {
    const current = await load();
    const merged: UiPrefs = {
      view: patch.view ?? current.view,
      groupBy: patch.groupBy ?? current.groupBy,
      diffStyle: patch.diffStyle ?? current.diffStyle,
      scope: patch.scope ?? current.scope,
      activeRepo: patch.activeRepo !== undefined ? patch.activeRepo : current.activeRepo,
      baseBranch: patch.baseBranch !== undefined ? patch.baseBranch : current.baseBranch,
      collapsedSections: patch.collapsedSections ?? current.collapsedSections,
      collapsedDirs: patch.collapsedDirs ?? current.collapsedDirs,
      recentRepos: patch.recentRepos ?? current.recentRepos,
      commitDrafts: patch.commitDrafts ?? current.commitDrafts,
    };

    const validated = UiPrefsSchema.parse(merged);
    await mkdir(dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(tempPath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
    await rename(tempPath, filePath);
    return validated;
  }

  function save(patch: Partial<UiPrefs>): Promise<UiPrefs> {
    const next = writeQueue.then(
      () => writePatch(patch),
      () => writePatch(patch),
    );
    writeQueue = next;
    return next;
  }

  return { load, save };
}
