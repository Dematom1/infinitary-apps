package com.getinfinitary.app.journeys

import android.graphics.Point
import android.graphics.Rect
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/**
 * The `cards-end` part (scripts/android-test-plan.ts), what the iPhone's `testCardEnd` checks. INF-20685, the captain:
 * "when i scroll a card down, when the scroll reaches near the bottom, there's a weird state where the UI doesn't look
 * quite right" and "if i just swipe really quickly which causes a big scroll momentum, and the scroll auto reaches the
 * end, the whole UI will "bounce" a bit".
 *
 * Data: a first mate's note several screens long whose one button comes after its words (`card-end`), beside a short
 * neighbour, read once with nothing under the top bar and once with a focused project's row there, which leaves and
 * returns with the bar. Completion, each time: wherever a slow scroll near the end rests, the top bar and the bottom row
 * are both back with the button whole, or both away; and a fast swipe into the end rests on it, so a further pull moves
 * nothing. Each step's problems are gathered and reported together.
 */
@RunWith(AndroidJUnit4::class)
class CardsEndJourney : CardLayoutJourney() {
    @Test fun cardRestsWholeAtItsEnd() {
        launchFresh()
        join()
        cardTitle(JOIN_NOTE)
        val title = home("card-end").getString("title")
        showCard(title)
        val card = listed(title)
        waitForBody(card)
        val problems = cardEndProblems("no row under the bar", card).toMutableList()

        val north = home("project-filter-fixture").getJSONArray("projects").getJSONObject(0).getString("id")
        requireVisible(By.res("project-filter"), "Filter, once the computer has projects", REACH_MS)
        pickInFilter(north)
        requireVisible(By.res("focus-row"), "the focused project's row", REACH_MS)
        showCard(title)
        waitForBody(card)
        problems += cardEndProblems("a project's row under the bar", card)
        requireNoProblems(problems)
    }

    private fun cardEndProblems(step: String, card: Listed): List<String> {
        val problems = mutableListOf<String>()
        fun say(words: String) { problems += "$step: $words" }
        fun barBack(timeout: Long) = device.wait(Until.hasObject(By.res("settings-button")), timeout) == true
        // The bars' own return is no scroll `awaitSettled` waits for.
        fun done(): Rect? = runCatching { stableTarget(interval = 250) { device.findObject(By.res("note-done"))?.visibleBounds } }.getOrNull()

        settle(card, up = false)
        val area = scroller(frame(card) ?: return listOf("$step: no frame for ${card.title}\n${dump()}")).visibleBounds
        val x = area.left + dp(8f).toInt()
        /** Drags the words up by `travel` and holds still before the lift, so no fling moves them after it. */
        fun drag(travel: Int) {
            val from = area.centerY() + travel / 2
            device.swipe(arrayOf(Point(x, from), Point(x, from - travel), Point(x, from - travel)), 40)
            CardNodes.awaitSettled()
        }

        // The button joins the screen as the end nears; from there short drags rest somewhere in the stretch where the row
        // rides back in.
        for (attempt in 0 until 40) {
            if (device.hasObject(By.res("note-done"))) break
            drag(area.height() / 4)
        }
        var back = false
        for (attempt in 1..16) {
            back = barBack(1_000)
            val box = device.findObject(By.res("message-box"))?.visibleBounds?.takeIf { it.top < device.displayHeight && it.height() > 0 }
            if (back) {
                if (!device.wait(Until.hasObject(By.res("message-box")), 5_000)) say("the top bar came back without the bottom row")
                done()
                if (!pressableTag(card, "note-done")) say("at the end the button is cut, at ${done()}")
                break
            }
            if (box != null) say("drag $attempt rested with the bottom row part way in, at $box, and the top bar away")
            drag(dp(34f).toInt())
        }
        picture("card-end $step slowly")
        if (!back) say("short drags never reached the end of the words")

        settle(card, up = false)
        // The bars come back only at the end, so the first swipe after which they stand is the one that ran into it: a touch
        // after that one would put the words right and hide a slip.
        var ended = false
        for (attempt in 0 until 12) {
            device.swipe(x, area.top + area.height() * 4 / 5, x, area.top + area.height() / 5, FAST_STEPS)
            CardNodes.awaitSettled()
            ended = barBack(2_000)
            if (ended) break
        }
        if (!ended) return problems + "$step: fast swipes never brought the top bar back"
        val landed = done()
        picture("card-end $step fast")
        drag(dp(90f).toInt())
        val pulled = done()
        if (landed == null || pulled == null) say("the button is out of sight after a fast swipe, $landed then $pulled")
        else if (abs(landed.top - pulled.top) > dp(2f)) say("a fast swipe rested ${(landed.top - pulled.top) / density} dp short of the end")
        return problems
    }

    private companion object {
        /** About 25 ms, a flick hard enough that its fling runs a screen or more. */
        const val FAST_STEPS = 5
    }
}
