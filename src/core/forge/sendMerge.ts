import type { MergeWay } from "@shared/batches";
import {
  type Forge,
  ForgeAllowanceSpent,
  type ForgeChange,
  ForgeError,
  ForgeWriteError,
  isTransientForgeFailure,
  type MergeAnswer,
} from "./forge";

export type MergeSend =
  | { kind: "merged"; answer: MergeAnswer }
  | { kind: "queued" }
  | { kind: "unconfirmed"; message: string; mergeTask?: string; unbound: boolean }
  | { kind: "refused"; cause: unknown; sent: boolean };

type Dispatch = {
  prepare: (sent: () => void) => (() => void) | undefined;
  markUnbound?: () => void;
  markUnconfirmed?: () => void;
  /** Takes back `markUnconfirmed` once the host definitely refused the second request. An
   * answer it took keeps the mark until the saved outcome replaces it, so a quit between the
   * two sends nothing again. */
  markAnswered?: () => void;
};

/** The versionless host runs prepare's hook after its last read. A failed
 * confirmation is not evidence that this hook never ran. */
export async function sendMerge(
  forge: Forge,
  change: ForgeChange,
  head: string,
  way: MergeWay | undefined,
  dispatch?: Dispatch,
): Promise<MergeSend> {
  let sent = !dispatch;
  let resent = false;
  let answer: MergeAnswer | undefined;
  try {
    const leaving = dispatch?.prepare(() => {
      sent = true;
    });
    // A second request is unconfirmed from the moment it leaves: a quit before its answer
    // must not let a restart send it again.
    const hook =
      leaving && forge.mergeSendsAgain
        ? () => {
            leaving();
            dispatch?.markUnconfirmed?.();
            resent = true;
          }
        : leaving;
    answer = hook
      ? await forge.putIn(change, head, way, hook)
      : await forge.putIn(change, head, way);
  } catch (cause) {
    if (resent && cause instanceof ForgeWriteError && cause.outcome === "failed")
      dispatch?.markAnswered?.();
    if (cause instanceof ForgeError && cause.beforeSend) sent = false;
    const unbound = cause instanceof ForgeWriteError && cause.outcome === "uncertain";
    if (
      sent &&
      (unbound ||
        (forge.mergeNamesNoVersion &&
          isTransientForgeFailure(cause) &&
          !(cause instanceof ForgeAllowanceSpent)))
    ) {
      if (unbound) dispatch?.markUnbound?.();
      return {
        kind: "unconfirmed",
        message: cause instanceof Error ? cause.message : String(cause),
        unbound,
      };
    }
    return { kind: "refused", cause, sent };
  }
  if (answer?.unconfirmed) {
    dispatch?.markUnconfirmed?.();
    return { kind: "unconfirmed", ...answer.unconfirmed, unbound: false };
  }
  return answer?.queued ? { kind: "queued" } : { kind: "merged", answer: answer ?? {} };
}
