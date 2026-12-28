# When a swiped card counts as changed

Swipe to decide drops a held choice when its card changed (`docs/android.md`, "Swipe to decide").
`PhoneSwipeCardVersion` holds what counts, as on the iPhone (`docs/ios.md`, "Cards on the phone"):

- the card's offer;
- an author's own story joining or changing on someone else's merge card (`theirs.story`);
- its lifecycle, its current update or its buttons;
- its body, only when it has no offer.

The computer rewriting the card's checks line under the same offer changes none of them, so the held choice still goes.
The same value closes the swipe menu and the question before Discard or Review carefully, and returns a card still flying off.

The open question's buttons stay in view on the card's face while the card changes round it (`keepsInView`).
On a small phone a new card arriving can give the pager a row of its own, whose 48 dp come off the card.
A scroll that takes the buttons away lets them go.
