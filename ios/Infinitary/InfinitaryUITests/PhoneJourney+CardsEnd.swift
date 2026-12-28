import XCTest

/// The cards-end part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INF-20685, the captain: "when i scroll a card down, when the scroll reaches near the bottom, there's a weird state
    /// where the UI doesn't look quite right" and "if i just swipe really quickly which causes a big scroll momentum, and the
    /// scroll auto reaches the end, the whole UI will "bounce" a bit".
    /// Data: a first mate's note several screens long whose one button comes after its words (`card-end`), read once with
    /// nothing under the top bar, beside a short neighbour, and once with a focused project's row there, which leaves and returns with the bar.
    /// Completion, each time: wherever a slow scroll near the end rests, the top bar and the bottom row are both back with
    /// the button whole, or both away; and a fast swipe into the end rests on it, so a further pull springs back to the
    /// same place. Each step's problems are gathered and reported together.
    func testCardEnd() async throws {
        try await launchJoined()
        let raised = try await home("card-end")
        let title = try XCTUnwrap(raised["title"] as? String)
        showCard(title)
        waitForShownBodyRevealed()
        var problems = cardEndProblems("no row under the bar")

        let fixture = try await home("project-filter-fixture")
        let projects = try XCTUnwrap(fixture["projects"] as? [[String: Any]])
        let north = try XCTUnwrap(projects.first?["id"] as? String)
        XCTAssertTrue(app.buttons["project-filter"].waitForPresence(timeout: 20), app.debugDescription)
        pickInFilter(north)
        XCTAssertTrue(app.buttons["project-focus-pill"].waitForPresence(timeout: 20), app.debugDescription)
        showCard(title)
        waitForShownBodyRevealed()
        problems += cardEndProblems("a project's row under the bar")
        XCTAssertTrue(problems.isEmpty, problems.joined(separator: "\n"))
    }

    private func cardEndProblems(_ step: String) -> [String] {
        let tabs = app.descendants(matching: .any).matching(identifier: "phone-tabs").firstMatch
        let box = app.textFields["message-box"]
        let scroll = app.scrollViews["card-scroll"].firstMatch
        let body = app.webViews.matching(identifier: "card-body").firstMatch
        let done = app.buttons["note-done"]
        var problems: [String] = []
        let say = { (words: String) in problems.append("\(step): \(words)") }

        settleCardScroll(scroll, body: body, up: false)
        for _ in 0..<30 {
            let left = done.frame.maxY - scroll.frame.maxY
            if left <= 160 { break }
            dragInCardMargin(scroll, from: scroll.frame.minY + scroll.frame.height * 0.8,
                             by: -min(max(left - 120, 40), scroll.frame.height * 0.6), speed: left > 700 ? 300 : 60)
        }
        if tabs.exists { say("the top bar was back before the end of the words") }
        // Each short drag rests somewhere in the stretch where the row rides back in, which is about 90 points tall.
        for drag in 1...16 {
            dragInCardMargin(scroll, from: scroll.frame.midY, by: -34, speed: phoneNoGlideSpeed)
            waitForSteadyTarget(done)
            if tabs.exists {
                if !box.isHittable { say("the top bar came back without the bottom row") }
                if !done.isHittable || done.frame.maxY > min(scroll.frame.maxY, box.frame.minY) + 0.5 {
                    say("at the end the button stands at \(done.frame), cut by the card's edge at \(scroll.frame.maxY)")
                }
                break
            }
            if box.exists && box.frame.minY < app.frame.maxY - 1 {
                say("drag \(drag) rested with the bottom row part way in, at \(box.frame.minY) of \(app.frame.maxY), and the top bar away")
            }
        }
        picture("card-end \(step), slowly")
        if !tabs.exists { say("short drags never reached the end of the words") }

        settleCardScroll(scroll, body: body, up: false)
        let start = app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: scroll.frame.minX + 8, dy: scroll.frame.minY + scroll.frame.height * 0.8))
        // The bars come back only at the end, so the first swipe after which they stand is the one that ran into it: a
        // touch after that one would put the words right and hide a slip.
        var ended = false
        for _ in 0..<10 where !ended {
            start.press(forDuration: 0.02, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -scroll.frame.height * 0.6)),
                        withVelocity: XCUIGestureVelocity(rawValue: 3500), thenHoldForDuration: 0)
            ended = tabs.waitForPresence(timeout: 2)
        }
        guard ended else { return problems + ["\(step): fast swipes never brought the top bar back"] }
        waitForSteadyTarget(done)
        picture("card-end \(step), fast")
        let landed = done.frame.minY
        dragInCardMargin(scroll, from: scroll.frame.midY, by: -90, speed: 200)
        waitForSteadyTarget(done)
        if abs(done.frame.minY - landed) > 2 {
            say("a fast swipe rested \(landed - done.frame.minY) points short of the end")
        }
        return problems
    }
}
