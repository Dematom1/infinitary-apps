import { afterEach, describe, expect, it, vi } from "vitest";
import * as platform from "../platform";
import { type CpuWindow, ResourceSampler } from "./resourceSampler";

/** One end of a window: what Node lists, and the text of /proc/stat where it reads. */
type End = {
  node: { user: number; nice: number; sys: number; idle: number; irq: number }[];
  stat?: string;
};
const linux = vi.hoisted(() => ({
  end: undefined as End | undefined,
  /** What passes while /proc/stat is being read. */
  reading: () => {},
}));
vi.mock("node:os", async (load) => ({
  ...(await load<typeof import("node:os")>()),
  cpus: () => linux.end?.node.map((times) => ({ model: "Recorded CPU", speed: 0, times })),
}));
vi.mock("node:fs/promises", async (load) => {
  const real = await load<typeof import("node:fs/promises")>();
  const readFile = (async (...given: Parameters<typeof real.readFile>) => {
    if (given[0] !== "/proc/stat") return real.readFile(...given);
    linux.reading();
    if (linux.end?.stat === undefined) throw new Error("ENOENT: no such file, open '/proc/stat'");
    return linux.end.stat;
  }) as typeof real.readFile;
  return { ...real, readFile };
});

/**
 * Recorded in a Linux 6.1 KVM guest with two processors, on a host running more
 * than it has processors for: both ends of one window, from Node and, a moment
 * later, from /proc/stat, then the end of the next. In the first window of /proc/stat idle grew by 4,610 ms, the other times
 * Node lists by 790 ms and steal by 2,880 ms; in Node's reading idle grew by
 * 4,620 ms and the rest by 810 ms.
 */
const first = {
  node: [
    { user: 1210, nice: 0, sys: 2640, idle: 11640, irq: 0 },
    { user: 1720, nice: 0, sys: 1190, idle: 10990, irq: 0 },
  ],
  stat: `cpu  294 0 384 2265 0 0 1 1338 0 0
cpu0 121 0 264 1164 0 0 0 588 0 0
cpu1 173 0 120 1100 0 0 0 750 0 0
ctxt 52733
`,
};
const last = {
  node: [
    { user: 1590, nice: 0, sys: 2650, idle: 13700, irq: 0 },
    { user: 2120, nice: 0, sys: 1210, idle: 13550, irq: 0 },
  ],
  stat: `cpu  372 0 387 2725 0 0 1 1627 0 0
cpu0 159 0 265 1370 0 0 0 750 0 0
cpu1 212 0 121 1355 0 0 0 876 0 0
ctxt 53391
`,
};
const next = {
  node: [
    { user: 1940, nice: 0, sys: 2670, idle: 15980, irq: 0 },
    { user: 2650, nice: 0, sys: 1210, idle: 16910, irq: 0 },
  ],
  stat: `cpu  459 0 389 3290 0 0 1 2098 0 0
cpu0 194 0 267 1598 0 0 0 1023 0 0
cpu1 265 0 121 1691 0 0 0 1074 0 0
`,
};
const NODE_SHARE = 4620 / (4620 + 810);

async function idleShare(from: End, to: End, on: NodeJS.Platform = "linux") {
  vi.spyOn(platform, "hostPlatform").mockReturnValue(on);
  linux.end = from;
  let clock = 0;
  const reading = await new ResourceSampler({
    memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
      linux.end = to;
    },
  }).read();
  return reading.status === "sampled" ? reading.cpu.idleFraction : undefined;
}

/**
 * Outside issue #2103: on a virtual machine whose host was taking back most of
 * its time, the heavy-run line counted processors the host could not give.
 */
describe("a computer whose host takes processor time back", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    linux.reading = () => {};
  });

  it("counts the steal Linux reports in the total, never as idle", async () => {
    expect(await idleShare(first, last)).toBeCloseTo(4610 / (4610 + 790 + 2880), 10);
  });

  // The maintainers' answer on the issue: keep the current reading when the counter is unavailable.
  it("reads as Node does where no steal is reported", async () => {
    const unread = ({ node }: End): End => ({ node });
    expect(await idleShare(unread(first), unread(last))).toBeCloseTo(NODE_SHARE, 10);
    // A kernel before 2.6.11 ends each line before the steal field.
    const old = ({ node, stat }: typeof first): End => ({
      node,
      stat: stat.replace(/^(cpu\d(?: \d+){7}).*$/gm, "$1"),
    });
    expect(old(last).stat).toContain("cpu1 212 0 121 1355 0 0 0\n");
    expect(await idleShare(old(first), old(last))).toBeCloseTo(NODE_SHARE, 10);
    expect(await idleShare(first, last, "darwin")).toBeCloseTo(NODE_SHARE, 10);
  });

  it("leaves steal out of a window that read it at one end only", async () => {
    expect(await idleShare({ node: first.node }, last)).toBeCloseTo(NODE_SHARE, 10);
    expect(await idleShare(first, { node: last.node })).toBeCloseTo(4610 / (4610 + 790), 10);
  });

  /**
   * docs/heavy-runs.md: an interval covers a run only when it began strictly after
   * the run's launch. Each read here takes 5 ms, as the slowest of 400 on a working
   * computer did, so a launch 3 ms into one comes after the window that read begins.
   */
  it("begins a window before its first read, and waits the whole window after it", async () => {
    vi.spyOn(platform, "hostPlatform").mockReturnValue("linux");
    let clock = 0;
    const launches: number[] = [];
    linux.reading = () => {
      launches.push(clock + 3);
      clock += 5;
    };
    linux.end = first;
    const windows: (CpuWindow | undefined)[] = [];
    const sampler = new ResourceSampler({
      observed: (_observation, _processes, _started, _window, cpuWindow) => windows.push(cpuWindow),
      memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
        linux.end = last;
      },
    });
    await sampler.read();
    clock = 2000;
    linux.end = next;
    await sampler.read();
    expect(launches).toEqual([3, 258, 2003]);
    expect(windows).toMatchObject([
      { start: 0, end: 255 },
      { start: 255, end: 2000 },
    ]);
  });
});
