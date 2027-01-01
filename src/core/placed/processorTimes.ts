import { readFile } from "node:fs/promises";
import { type CpuInfo, cpus } from "node:os";
import { hostPlatform } from "../platform";

/**
 * One processor's times in milliseconds since its system started. `steal` is
 * the time a virtual machine's host took back, absent where nothing reports it.
 */
export type ProcessorTimes = { times: CpuInfo["times"] & { steal?: number } };

/** /proc/stat counts in USER_HZ ticks, 100 a second on every processor Electron runs on. */
const TICK_MS = 10;

/**
 * Every processor's times. Node's own reading leaves steal out, so on Linux all
 * of them come from one read of /proc/stat, the file Node reads too, and from
 * Node where that file or its steal does not read.
 */
export async function readProcessorTimes(): Promise<ProcessorTimes[]> {
  if (hostPlatform() !== "linux") return cpus();
  const stat = await readFile("/proc/stat", "utf8").catch(() => "");
  const read = stat
    .split("\n")
    .filter((line) => /^cpu\d/.test(line))
    .map((line) => {
      const ms = (field: number) => Number(line.split(" ")[field]) * TICK_MS;
      return {
        times: { user: ms(1), nice: ms(2), sys: ms(3), idle: ms(4), irq: ms(6), steal: ms(8) },
      };
    });
  const whole = read.every(({ times }) => Object.values(times).every(Number.isFinite));
  return read.length > 0 && whole ? read : cpus();
}
