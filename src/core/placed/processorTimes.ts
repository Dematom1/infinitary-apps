import { readFileSync } from "node:fs";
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
 * Adds each processor's steal, which Node's reading leaves out, from the text
 * of /proc/stat. Node lists the same processors in the same order; text that
 * lists others, or has no steal field, adds nothing.
 */
export function withSteal(read: ProcessorTimes[], stat: string): ProcessorTimes[] {
  const steal = stat
    .split("\n")
    .filter((line) => /^cpu\d/.test(line))
    .map((line) => Number(line.split(" ")[8]) * TICK_MS);
  if (steal.length !== read.length || !steal.every(Number.isFinite)) return read;
  return read.map(({ times }, index) => ({ times: { ...times, steal: steal[index] } }));
}

export function readProcessorTimes(): ProcessorTimes[] {
  const read = cpus();
  if (hostPlatform() !== "linux") return read;
  try {
    return withSteal(read, readFileSync("/proc/stat", "utf8"));
  } catch {
    return read;
  }
}
