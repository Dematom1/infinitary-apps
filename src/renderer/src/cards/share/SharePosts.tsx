import type { CardLinkView, LinkPost, ShareChoices, ShareLook } from "@shared/cardLinks";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Switch } from "../../design";

/**
 * Preview in posts and chats (docs/card-links.md, "Preview in posts and chats"): the exact picture and title a post
 * would show for the link, drawn on the first mate's computer from the finished copy, and the switch that turns them
 * off. The press that sends the card names the picture shown here, so nothing else can leave as the link's preview.
 */

/** How long typing rests before the picture is drawn again. */
const TYPING_MS = 250;

type Offered = Extract<LinkPost, { offered: true }>;

export type SharePostsState = {
  shown: Offered | null;
  on: boolean;
  /** The preview a press sends: the one now shown, while the switch is on. */
  id: string | undefined;
  toggle: (on: boolean) => void;
};

/** What a post would show for these choices, asked again as they, the card or the link change. */
export function useSharePosts(
  cardId: string,
  choices: ShareChoices | null,
  facts: { digest: string | undefined; linkId: string | undefined; look: () => ShareLook },
): SharePostsState {
  const [shown, setShown] = useState<Offered | null>(null);
  const [on, setOn] = useState(true);
  const [switches, setSwitches] = useState(0);
  const asked = useRef(0);
  const look = useRef(facts.look);
  look.current = facts.look;
  const wanted =
    choices && facts.digest
      ? JSON.stringify([choices, facts.digest, facts.linkId, switches])
      : undefined;
  const latest = useRef(choices);
  latest.current = choices;
  useEffect(() => {
    const at = ++asked.current;
    if (!wanted) return;
    const timer = setTimeout(
      () => {
        if (!latest.current) return;
        window.infinitary.cardLinks.post(cardId, latest.current, look.current()).then(
          (answer) => {
            if (at !== asked.current) return;
            setShown(answer.offered ? answer : null);
            if (answer.offered) setOn(answer.on);
          },
          // A first mate's computer older than previews has no such door; its links show the picture all links share.
          () => {
            if (at === asked.current) setShown(null);
          },
        );
      },
      at === 1 ? 0 : TYPING_MS,
    );
    return () => clearTimeout(timer);
  }, [cardId, wanted]);
  return {
    shown,
    on,
    id: on ? shown?.id : undefined,
    toggle: (next) => {
      setOn(next);
      window.infinitary.cardLinks.postSwitch(next).then(
        () => setSwitches((count) => count + 1),
        () => setOn(!next),
      );
    },
  };
}

/** Whether Update link would change what the link shows in posts: add the preview shown here, or take one away. */
export function postsOwed(
  { shown, id }: SharePostsState,
  link: Pick<CardLinkView, "preview">,
): "add" | "remove" | undefined {
  if (!shown || shown.sealed === "failed") return undefined;
  if (id) return link.preview === "kept" ? undefined : "add";
  return link.preview ? "remove" : undefined;
}

const QUIET: React.CSSProperties = {
  margin: 0,
  fontSize: "var(--text-sm)",
  color: "var(--fg-3)",
  lineHeight: "var(--leading-body)",
};

function sentence(shown: Offered, on: boolean): string {
  if (!on) return m.cardSharePostsOff();
  if (shown.sealed === "scripts") return m.cardSharePostsScripts();
  if (shown.sealed === "failed") return m.cardSharePostsFailed();
  return m.cardSharePostsOn();
}

export function SharePosts({
  posts,
  link,
}: {
  posts: SharePostsState;
  link: Pick<CardLinkView, "preview"> | null;
}) {
  const { shown, on, toggle } = posts;
  if (!shown) return null;
  const owed = link ? postsOwed(posts, link) : undefined;
  return (
    <section
      data-share-posts={shown.sealed ?? "own"}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
    >
      <Switch label={m.cardSharePosts()} checked={on} onChange={toggle} />
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "var(--space-2) var(--space-4)",
          alignItems: "flex-start",
        }}
      >
        <figure
          style={{
            flex: "0 1 440px",
            minWidth: 0,
            margin: 0,
            border: "1px solid var(--line-1)",
            borderRadius: "var(--radius-m)",
            overflow: "hidden",
            background: "var(--bg-1)",
          }}
        >
          <img
            src={`data:image/jpeg;base64,${shown.picture}`}
            alt={m.cardSharePostsPicture({ title: shown.title })}
            width={1200}
            height={630}
            style={{ display: "block", width: "100%", height: "auto" }}
          />
          <figcaption
            dir="auto"
            style={{ display: "grid", gap: 2, padding: "var(--space-2) var(--space-3)" }}
          >
            <span
              data-share-posts-title=""
              style={{ fontSize: "var(--text-sm)", color: "var(--fg-1)" }}
            >
              {shown.title}
            </span>
            <span style={QUIET}>{shown.description}</span>
          </figcaption>
        </figure>
        <div
          style={{
            flex: "1 1 220px",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-2)",
          }}
        >
          <p data-share-posts-says="" style={QUIET}>
            {sentence(shown, on)}
          </p>
          {owed ? (
            <p data-share-posts-owed={owed} style={{ ...QUIET, color: "var(--fg-1)" }}>
              {owed === "add" ? m.cardSharePostsAdd() : m.cardSharePostsRemove()}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
