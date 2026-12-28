import { seedCostPerTaskLedger } from "../../e2e/usage";
import type { HomeRead } from "../browserFreshHome";

/** The test answers Wrapped's own reads itself, since each story refuses some of them. */
export const asked: HomeRead[] = [];

/** Finished work, as the Usage journey seeds it: Usage offers Wrapped from the first finished task. */
export default function seed(userDataDir: string): void {
  seedCostPerTaskLedger(userDataDir);
}
