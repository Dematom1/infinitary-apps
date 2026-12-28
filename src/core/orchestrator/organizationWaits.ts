import type { Card } from "@shared/cards";
import type { PlacementFacts } from "@shared/placement";
import {
  blockPlace,
  organizationCardId,
  organizationGateComputer,
  organizationGateRef,
  type ProjectBlock,
} from "@shared/projectBlocks";
import type { PlaceWords } from "@shared/signIns";
import type { ProjectReading } from "../forge/forge";
import type { TaskGate, TaskRecord } from "../storage/taskRecords";
import { organizationCard } from "./hostCards";

/** How often each project a task waits for is asked about again. */
const RECHECK_MS = 2 * 60_000;
/** GitHub's single sign-on address works for an hour, so a card older than this takes the newest one. */
const PAGE_RENEW_MS = 30 * 60_000;

/** What a computer other than the first mate's answers of its own sign-in (`AutomaticPlacement.projectReadingOn`). */
type PlacedReading = Pick<PlacementFacts, "projectAccess" | "projectSignIn" | "projectBlock">;

export type OrganizationWaitsHost = {
  tasks: {
    get(id: string): TaskRecord | undefined;
    listOpen(): readonly TaskRecord[];
    onChange(listener: () => void): () => void;
    /** Returns a start that began nothing to the queue, behind `gate`. */
    hold(id: string, gate: TaskGate): void;
    lift(id: string, line: string): void;
  };
  repo(id: string): { origin?: string | null; forgeAccount?: string } | undefined;
  cards: {
    values(): Iterable<Pick<Card, "id" | "author" | "createdAt">>;
    raise(card: ReturnType<typeof organizationCard>): void;
    withdraw(id: string, reason: string): void;
  };
  /** Asks this computer's sign-in again, never a kept answer (`HomeForges.projectReading`). */
  read?(origin: string, ask: { account?: string; fresh: true }): Promise<ProjectReading>;
  readOn?(deviceId: string, origin: string): Promise<PlacedReading | undefined>;
  placeOf(deviceId: string): PlaceWords | undefined;
  dispatch(taskId: string): Promise<unknown>;
  now(): number;
  disposed(): boolean;
};

type Now = { end: "lift" } | { end: "keep"; block?: ProjectBlock };

/**
 * What a new answer means for a task held on an organization. Only an answer
 * that no longer names one lets it go: the project opens, or is plainly
 * hidden, which the start itself then says. An unknown answer keeps it.
 */
export function heldAfter(reading: ProjectReading): Now {
  switch (reading.reads) {
    case "opens":
    case "hidden":
      return { end: "lift" };
    case "blocked":
      return { end: "keep", block: reading.block };
    case "unknown":
      return { end: "keep" };
  }
}

/** The same, from another computer, whose facts call a hidden project unknown. A missing sign-in has a hold of its own. */
export function heldAfterThere(facts: PlacedReading | undefined): Now {
  if (facts?.projectBlock) return { end: "keep", block: facts.projectBlock };
  return facts?.projectAccess === "available" || facts?.projectSignIn
    ? { end: "lift" }
    : { end: "keep" };
}

/**
 * The one owner of tasks that wait for an organization to let the app open
 * its projects (docs/forge.md, "An organization that blocks the app"): the
 * gate, the one card each organization's tasks share, and the recheck that
 * ends both. Nothing tells the app that an owner approved it, so it asks
 * again every two minutes while a task waits, and as soon as a sign-in there
 * changes. The gate and the card are saved, so a wait outlives a restart.
 */
export class OrganizationWaits {
  private asking: Promise<void> | undefined;
  private askAgain = false;
  private askedAt = 0;
  private settling = false;
  /** When each card last took a new address: a revised card keeps the time it first went up. */
  private readonly raisedAt = new Map<string, number>();
  private readonly stop: () => void;

  constructor(private readonly host: OrganizationWaitsHost) {
    this.stop = host.tasks.onChange(() => this.changed());
    this.changed();
  }

  dispose(): void {
    this.stop();
  }

  /** Holds a task no sign-in on `computerId` (null: this computer) can start, and asks for what ends it. */
  hold(taskId: string, computerId: string | null, block: ProjectBlock): void {
    const ref = organizationGateRef(block, computerId ?? undefined);
    const place = blockPlace(block);
    if (this.host.tasks.get(taskId)?.gate?.ref !== ref)
      this.host.tasks.hold(taskId, {
        kind: "captain",
        ref,
        reason:
          block.kind === "sso"
            ? `waiting for ${block.organization}'s single sign-on on ${place}`
            : `waiting for ${block.organization} to approve Infinitary on ${place}`,
      });
    if (!this.card(ref)) this.raise(ref, computerId, block);
  }

  /** The minute's tick: asks again when the last ask is two minutes old. */
  tick(): void {
    if (this.host.now() - this.askedAt >= RECHECK_MS) void this.recheck();
  }

  /** Asks again now, for every computer or for one whose sign-ins changed. */
  recheck(only?: { computerId: string | null }): Promise<void> {
    if (this.asking) {
      this.askAgain = true;
      return this.asking;
    }
    const asking = this.ask(only)
      .catch((caught: unknown) => console.warn("[crew] an organization's recheck failed:", caught))
      .finally(() => {
        this.asking = undefined;
        if (!this.askAgain) return;
        this.askAgain = false;
        void this.recheck();
      });
    this.asking = asking;
    return asking;
  }

  private waiting(): { task: TaskRecord; ref: string; computerId: string | null }[] {
    return this.host.tasks.listOpen().flatMap((task) => {
      const ref = task.gate?.ref;
      const computerId = organizationGateComputer(ref);
      return ref && computerId !== undefined ? [{ task, ref, computerId }] : [];
    });
  }

  private async ask(only?: { computerId: string | null }): Promise<void> {
    if (this.host.disposed()) return;
    if (!only) this.askedAt = this.host.now();
    // Several tasks of one project are one question.
    const answers = new Map<string, Promise<Now>>();
    for (const { task, ref, computerId } of this.waiting()) {
      if (only && only.computerId !== computerId) continue;
      const repo = task.repoId ? this.host.repo(task.repoId) : undefined;
      const origin = repo?.origin;
      const key = JSON.stringify([computerId, origin, repo?.forgeAccount]);
      let answer = answers.get(key);
      if (!answer) {
        // A project that left where it lived waits for nobody there.
        answer = origin
          ? this.now(origin, computerId, repo.forgeAccount)
          : Promise.resolve({ end: "lift" });
        answers.set(key, answer);
      }
      const now = await answer;
      if (this.host.disposed()) return;
      // Dropped, started or held on something else while the host was asked.
      if (this.host.tasks.get(task.id)?.gate?.ref !== ref) continue;
      if (now.end === "keep") {
        if (now.block) this.renew(ref, computerId, now.block);
        continue;
      }
      this.host.tasks.lift(task.id, "its organization no longer stops the sign-in");
      await this.host.dispatch(task.id).catch((caught: unknown) => {
        console.warn("[crew] a task's start after its organization's wait failed:", caught);
      });
    }
  }

  private async now(
    origin: string,
    computerId: string | null,
    account: string | undefined,
  ): Promise<Now> {
    if (computerId !== null)
      return heldAfterThere(await this.host.readOn?.(computerId, origin).catch(() => undefined));
    const reading = await this.host
      .read?.(origin, { ...(account ? { account } : {}), fresh: true })
      .catch(() => undefined);
    return heldAfter(reading ?? { reads: "unknown" });
  }

  private card(ref: string) {
    const id = organizationCardId(ref);
    return [...this.host.cards.values()].find((card) => card.id === id && card.author === "host");
  }

  private raise(ref: string, computerId: string | null, block: ProjectBlock): void {
    this.host.cards.raise(
      organizationCard(
        organizationCardId(ref),
        block,
        computerId === null
          ? undefined
          : { deviceId: computerId, place: this.host.placeOf(computerId) },
      ),
    );
  }

  /** A single sign-on address that is about to stop working gives way to the newest; a card put away stays away. */
  private renew(ref: string, computerId: string | null, block: ProjectBlock): void {
    const card = this.card(ref);
    if (block.kind !== "sso" || !card) return;
    if (this.host.now() - (this.raisedAt.get(ref) ?? card.createdAt) < PAGE_RENEW_MS) return;
    this.raise(ref, computerId, block);
    this.raisedAt.set(ref, this.host.now());
  }
  /** A change notice must not write, and several changes in one turn read once. */
  private changed(): void {
    if (this.settling) return;
    this.settling = true;
    queueMicrotask(() => {
      this.settling = false;
      if (this.host.disposed()) return;
      const cards = [...this.host.cards.values()].filter(
        (card) => card.author === "host" && card.id.startsWith("card-forge-org-"),
      );
      if (cards.length === 0) return;
      const wanted = new Set(this.waiting().map(({ ref }) => organizationCardId(ref)));
      for (const card of cards)
        if (!wanted.has(card.id)) this.host.cards.withdraw(card.id, "no task waits for it");
    });
  }
}
