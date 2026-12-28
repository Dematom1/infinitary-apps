// A temporary journey on a check-only branch: the first mate's shorter answers in the built app, on both clients.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { decode } from "@toon-format/toon";
import { SEAT_COMMAND_TOOL_NAME } from "../../src/core/axi/seatCommands";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { ACTION_NAMES, ACTIONS } from "../../src/shared/actions";
import { claudeSeatRequests, launchClaudeSeat, otherSeatRequests } from "./claudeSeat";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { type MockProviderServer, SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { providerMessages, served } from "./providerRequest";
import { readSavedData } from "./savedData";
import { LOAD_RUN_MARKER, LOAD_RUN_RELEASE, loadRun, loadRunCall } from "./scenarios/loadRun";

const RUNTIMES = [
  {
    runtime: "Pi",
    launch: (p: MockProviderServer) =>
      launchApp({ withMockProvider: true, reuseMockProvider: p }),
    requests: otherSeatRequests,
  },
  {
    runtime: "Claude",
    launch: (p: MockProviderServer) => launchClaudeSeat({ mockProvider: p }),
    requests: claudeSeatRequests,
  },
] as const;
/** `loadRun`, with a background shell asked for in the words each client's own shell takes. */
let onClaude = false;
const taskRun: typeof loadRun = () => {
  const start = loadRun();
  return (request) => {
    const answer = start(request);
    if (!answer || !onClaude) return answer;
    const { command, description } = loadRunCall().args as Record<string, unknown>;
    return { calls: [{ name: "bash", args: { command, description, run_in_background: true } }] };
  };
};
let provider: MockProviderServer;
let app: LaunchedApp | undefined;
test.beforeEach(async () => {
  provider = await startMockProvider({ scenarios: [taskRun] });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await provider.close();
});

for (const { runtime, launch, requests } of RUNTIMES) {
  test(`shorter answers reach a first mate on ${runtime}`, async () => {
    test.setTimeout(240_000);
    onClaude = runtime === "Claude";
    app = await launch(provider);
    const { page } = app;
    const transcript: string[] = [];
    /** Each line's whole answer as the model's next request carried it, never the mock's clipped copy. */
    const run = async (words: string, lines: string[]): Promise<string[]> => {
      const turn = provider.scriptFirstmateTurn(
        served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
        lines.map((command) => ({ name: SEAT_COMMAND_TOOL_NAME, args: { command } })),
      );
      await askFirstmate(page, words);
      await expect
        .poll(turn.outcome, { timeout: 60_000 })
        .toMatchObject({ state: "closed", unmatched: [] });
      const starts = turn.outcome().results.map((r) => r.replace(/\.\.\.$/, "").slice(0, 60));
      const holding = requests(provider)
        .map((b) =>
          providerMessages(b)
            .filter((m) => m.role === "tool")
            .map((m) => m.text),
        )
        .filter(
          (r) =>
            r.length >= lines.length &&
            starts.every((s) => r.some((x) => x.includes(s.slice(0, 40)))),
        );
      const answers = (holding.at(-1) ?? []).slice(-lines.length);
      expect(answers).toHaveLength(lines.length);
      lines.forEach((line, i) => transcript.push(`$ ${line}\n${answers[i]}\n`));
      mkdirSync(test.info().outputPath("evidence"), { recursive: true });
      writeFileSync(
        test.info().outputPath("evidence", `live-${runtime}.txt`),
        transcript.join("\n"),
      );
      return answers;
    };
    const S = "infinitary-app-axi state";
    const H = "infinitary-task-axi update";

    const [area = "", badArea = "", badAction = ""] = await run(
      "What can you change in general settings?",
      [`${S} --area general`, `${S} --area nothing-such`, `${S} --action nothing-such`],
    );
    const names = ACTION_NAMES.filter((n) => ACTIONS[n].area === "general");
    const listed = area
      .split("\n")
      .slice(1)
      .filter((l) => l.startsWith("- "));
    expect.soft(listed.map((l) => /^- (\S+)/.exec(l)?.[1])).toEqual(names);
    expect.soft(area).toContain(`general: ${names.length} actions`);
    expect.soft(badArea).toContain("general"); // the areas that pass
    expect.soft(badAction).toMatch(/device-remove|--area <area> answers/); // the actions that pass, or where they are listed
    const cut = listed
      .find((l) => l.includes("more on its page"))
      ?.match(/^- (\S+)/)?.[1] as keyof typeof ACTIONS;
    expect(cut).toBeTruthy();
    const [one = ""] = await run("Tell me all about one of them", [`${S} --action ${cut}`]);
    const page1 = JSON.parse(one.slice(one.indexOf("{")));
    expect.soft(JSON.stringify(page1)).toContain(cut);
    expect.soft(JSON.stringify(page1)).toContain("captainAllowed");

    const [lines = "", wrong = ""] = await run("How are the computers doing?", [
      `${S} --read computers.resources`,
      `${S} --read computers.resources --args '{"computer":"No Such Computer"}'`,
    ]);
    const computer = /^(.+) \(this-mac, the first mate's own\): /m.exec(lines)?.[1] as string;
    expect(computer).toBeTruthy();
    expect.soft(lines).toMatch(/^Computers: 1\. /);
    expect.soft(wrong).toContain('No computer that runs work is named "No Such Computer"');
    expect.soft(wrong).toContain(`${computer} (this-mac)`);
    const [byName = "", byId = ""] = await run("And that one in full?", [
      `${S} --read computers.resources --args '${JSON.stringify({ computer }).replaceAll("'", `'\\''`)}'`,
      `${S} --read computers.resources --args '{"computer":"this-mac"}'`,
    ]);
    for (const answer of [byName, byId]) {
      const { computers } = JSON.parse(answer.slice(answer.indexOf("{"))).value;
      expect.soft(computers.map((c: { label: string }) => c.label)).toEqual([computer]);
      expect.soft(computers[0].reading).toBeTruthy();
    }
    // The first read of a just-opened app has no reading yet; by now one has arrived.
    const both = [
      `${S} --read computers.resources`,
      `${S} --read computers.resources --args '{"computer":"this-mac"}'`,
    ];
    const [figures = "", besideIt = ""] = await run("And how are they now?", both);
    console.log(
      runtime,
      "disk in the whole reading:",
      /"disk":.*/.exec(besideIt)?.[0].slice(0, 700),
    );
    expect.soft(figures).toMatch(/read \d+s ago; processors \d+% busy of \d+; memory /);
    expect.soft(figures).toContain(`${computer} (this-mac, the first mate's own): `);

    const [a = "", b = "", c = "", whole = "", mixed = "", field = ""] = await run(
      "How do I hold a task?",
      [
        `${H} --help --hold`,
        `${H} --help hold`,
        `${H} hold --help`,
        `${H} --help --full`,
        `${H} --help --hold --nothing-such`,
        "infinitary-task-axi tasks --help --field project",
      ],
    );
    const options = (t: string) =>
      (decode(t) as { options: { flag: string; description: string }[] }).options;
    expect.soft(b).toBe(a);
    expect.soft(c).toBe(a);
    const all = decode(whole) as {
      required?: { flag: string; description: string }[];
      optional?: { flag: string; description: string }[];
    };
    const every = [...(all.required ?? []), ...(all.optional ?? [])];
    expect.soft(options(a)).toHaveLength(1);
    expect
      .soft(options(a)[0]?.description)
      .toBe(every.find((o) => o.flag === options(a)[0]?.flag)?.description);
    for (const o of every) expect.soft(a).toContain(o.flag);
    expect.soft(options(mixed)[0]?.flag).toBe(options(a)[0]?.flag);
    expect.soft((decode(mixed) as { not_options: string }).not_options).toContain("--nothing-such");
    expect.soft(options(field).map((o) => o.flag)).toEqual(["--project"]);

    // A real task with a heavy run of its own, so the lines and the whole reading both hold it.
    await askFirstmate(page, `${SPAWN_PROMPT_MARKER} ${LOAD_RUN_MARKER}`);
    const taskId = () =>
      page.evaluate(
        async (marker) =>
          (await window.infinitary.tasks.board()).tasks.find((t) => t.title.includes(marker))?.id ??
          null,
        LOAD_RUN_MARKER,
      );
    await expect.poll(taskId, { timeout: 45_000 }).not.toBeNull();
    const id = (await taskId()) as string;
    await expect
      .poll(
        () =>
          page.evaluate(async (wanted) => {
            const view = await window.infinitary.plugins.read("computers.resources", {});
            const home = view.computers.find((c) => c.computerId === null);
            const read = home?.reading.status === "fresh" ? home.reading.observation : undefined;
            return (
              read?.processes?.status === "sampled" &&
              read.processes.tasks.some((t) => t.taskId === wanted) &&
              !!read.disk?.volumes.length &&
              !!home?.load?.runs.some((r) => r.taskId === wanted && r.state === "running")
            );
          }, id),
        { timeout: 60_000 },
      )
      .toBe(true);
    const [withTask = "", wholeTask = ""] = await run("What is that task using?", both);
    const row = withTask.split("\n").find((l) => l.startsWith(`- ${id}: `));
    expect.soft(row).toMatch(/\d+\.\d GB; running \d+[sm] asks 0\.25p 0\.1 GB/);
    const home = JSON.parse(wholeTask.slice(wholeTask.indexOf("{"))).value.computers[0];
    expect
      .soft(home.reading.observation.processes.tasks.map((t: { taskId: string }) => t.taskId))
      .toContain(id);
    expect.soft(home.load.runs.map((r: { taskId: string }) => r.taskId)).toContain(id);
    console.log(runtime, "task line", row);
    console.log(runtime, "disk with a task:", JSON.stringify(home.reading.observation.disk));
    const work = readSavedData(
      app.userDataDir,
      (db) =>
        (
          db.prepare("SELECT worktree_dir AS dir FROM tasks WHERE id = ?").get(id) as {
            dir: string;
          }
        ).dir,
    );
    writeFileSync(join(work, LOAD_RUN_RELEASE), "done");
    console.log(
      runtime,
      "area",
      area.length,
      "actions",
      listed.length,
      "cut action",
      cut,
      one.length,
      "computers",
      lines.length,
      "one computer",
      byName.length,
      "option help",
      a.length,
      "whole help",
      whole.length,
    );
  });
}
