import { afterEach, describe, expect, it, vi } from "vitest";
import * as platform from "../platform";
import { ResourceSampler } from "./resourceSampler";

const linux = vi.hoisted(() => ({
  cpus: [] as { user: number; nice: number; sys: number; idle: number; irq: number }[][],
  stat: [] as (string | undefined)[],
}));
vi.mock("node:os", async (load) => ({
  ...(await load<typeof import("node:os")>()),
  cpus: () => linux.cpus.shift()?.map((times) => ({ model: "Recorded CPU", speed: 0, times })),
}));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const readFileSync = ((...given: Parameters<typeof real.readFileSync>) => {
    if (given[0] !== "/proc/stat") return real.readFileSync(...given);
    const text = linux.stat.shift();
    if (text === undefined) throw new Error("ENOENT: no such file or directory, open '/proc/stat'");
    return text;
  }) as typeof real.readFileSync;
  return { ...real, readFileSync };
});

/**
 * Recorded in a Linux 6.1 KVM guest with two processors, on a host running more
 * than it has processors for: both ends of one window, from Node and from
 * /proc/stat. Idle grew by 4,620 ms, Node's other times by 810 ms and steal by 2,880 ms.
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
const WITH_STEAL = 4620 / 8310;
const WITHOUT_STEAL = 4620 / 5430;

async function idleShare(
  stat: (string | undefined)[],
  on: NodeJS.Platform = "linux",
): Promise<number | undefined> {
  vi.spyOn(platform, "hostPlatform").mockReturnValue(on);
  linux.cpus = [first.node, last.node];
  linux.stat = stat;
  let clock = 0;
  const reading = await new ResourceSampler({
    memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
  }).read();
  return reading.status === "sampled" ? reading.cpu.idleFraction : undefined;
}

/**
 * Outside issue #2103: on a virtual machine whose host was taking back most of
 * its time, the heavy-run line counted processors the host could not give.
 */
describe("a computer whose host takes processor time back", () => {
  afterEach(() => vi.restoreAllMocks());

  it("counts the steal Linux reports in the total, never as idle", async () => {
    expect(await idleShare([first.stat, last.stat])).toBeCloseTo(WITH_STEAL, 10);
  });

  // The maintainers' answer on the issue: keep the current reading when the counter is unavailable.
  it("reads as before where no steal is reported", async () => {
    const old = (stat: string) => stat.replace(/^(cpu\d(?: \d+){7}).*$/gm, "$1");
    expect(old(last.stat)).toContain("cpu1 212 0 121 1355 0 0 0\n");
    expect(await idleShare([old(first.stat), old(last.stat)])).toBeCloseTo(WITHOUT_STEAL, 10);
    expect(await idleShare([undefined, undefined])).toBeCloseTo(WITHOUT_STEAL, 10);
    expect(await idleShare([first.stat, last.stat], "darwin")).toBeCloseTo(WITHOUT_STEAL, 10);
  });

  it("leaves steal out of a window that read it at one end only", async () => {
    expect(await idleShare([undefined, last.stat])).toBeCloseTo(WITHOUT_STEAL, 10);
    expect(await idleShare([first.stat, undefined])).toBeCloseTo(WITHOUT_STEAL, 10);
  });
});
