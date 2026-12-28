package com.getinfinitary.app

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.LayoutCoordinates

/** The card's face as its scroller shows it: the scroll, and where a part of the card stands in its content, in pixels. */
internal class CardFacePlace(val scroll: ScrollState, val of: (LayoutCoordinates) -> Rect?)

/** What decides whether a part is in view, read together so that any change to it is judged again. */
private data class InView(val box: Rect?, val from: Int, val room: Int, val scrolling: Boolean) {
    val whole get() = box != null && box.top >= from - 1 && box.bottom <= from + room + 1
}

/**
 * Keeps a part of the card's face that was wholly in view there as the card changes round it: on a small phone a new
 * card arriving can give the pager a row of its own, which takes 48 dp from the card, and the question before Discard
 * then ended with its buttons below the screen. A scroll that takes the part away, such as the person's own, lets it go until it is back in view.
 */
internal suspend fun BringIntoViewRequester.keepsInView(face: CardFacePlace, box: () -> Rect?) {
    var kept = false
    snapshotFlow { InView(box(), face.scroll.value, face.scroll.viewportSize, face.scroll.isScrollInProgress) }.collect { now ->
        when {
            now.whole -> kept = true
            now.scrolling -> kept = false
            // The scroller brings a part into view by the layout it last drew, which this change is not in yet.
            kept -> { withFrameNanos {}; bringIntoView() }
        }
    }
}
