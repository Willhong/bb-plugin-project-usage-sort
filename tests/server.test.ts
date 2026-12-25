import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { describe, expect, it } from "vitest";
import plugin from "../server";

interface FakeThread {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  updatedAt: number;
  archivedAt: number | null;
}

interface ListArgs {
  archived?: boolean;
  limit?: number;
  offset?: number;
}

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

function threads(projectId: string, count: number, archived = false): FakeThread[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, index) => ({
    id: `${projectId}-${archived ? "archived" : "active"}-${index}`,
    projectId,
    parentThreadId: null,
    updatedAt: now,
    archivedAt: archived ? now : null,
  }));
}

/** bb's thread list with the announced caps; omitting `archived` returns both kinds. */
function cappedList(rows: FakeThread[]) {
  return async ({ archived, limit = DEFAULT_LIMIT, offset = 0 }: ListArgs) => {
    if (limit > MAX_LIMIT) throw new Error(`limit must be at most ${MAX_LIMIT}`);
    return rows
      .filter((row) => archived === undefined || (row.archivedAt !== null) === archived)
      .slice(offset, offset + limit);
  };
}

async function preview(
  projectIds: string[],
  list: (args: ListArgs) => Promise<FakeThread[]>,
): Promise<{ projectId: string; threadCount: number }[]> {
  let run: ((argv: string[]) => Promise<{ stdout?: string }>) | undefined;
  const bb = {
    settings: {
      define: () => ({ get: async () => ({ autoSort: false, halfLifeDays: 14, includeChildThreads: false }) }),
    },
    sdk: {
      projects: { list: async () => projectIds.map((id) => ({ id, name: id })) },
      threads: { list },
    },
    background: { schedule: () => undefined },
    onInstall: () => undefined,
    cli: {
      register: (command: { run: typeof run }) => {
        run = command.run;
      },
    },
  };
  await plugin(bb as unknown as BbPluginApi);
  const result = await run!(["preview", "--json"]);
  return JSON.parse(result.stdout!);
}

describe("preview", () => {
  it("counts every thread when bb caps a list call", async () => {
    // Sorted by project first, so a capped call would never reach "b".
    const list = cappedList([...threads("a", 510), ...threads("b", 700)]);
    expect(await preview(["a", "b"], list)).toMatchObject([
      { projectId: "b", threadCount: 700 },
      { projectId: "a", threadCount: 510 },
    ]);
  });

  it("counts an archived thread once", async () => {
    const list = cappedList([...threads("a", 3, true), ...threads("b", 4)]);
    expect(await preview(["a", "b"], list)).toMatchObject([
      { projectId: "b", threadCount: 4 },
      { projectId: "a", threadCount: 3 },
    ]);
  });

  it("counts a thread once when the list shifts between pages", async () => {
    const rows = threads("a", 600);
    const list = async (args: ListArgs) => {
      const page = await cappedList(rows)(args);
      if ((args.offset ?? 0) === 0) rows.unshift({ ...threads("a", 1)[0]!, id: "created-while-paging" });
      return page;
    };
    expect(await preview(["a"], list)).toMatchObject([{ projectId: "a", threadCount: 600 }]);
  });
});
