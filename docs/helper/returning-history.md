# Returning a task’s history

A task that moved off a computer out of reach can bring its newer history home when that computer returns.
The first mate stages the incoming record under `crewmates/<task>/sessions.returning/`, beside `sessions.whole/`, and scrubs due words before moving it into the live record (`RecordCopy.copyAgain`).
The staged record has no writer, so the pass also checks its last line when it lacks a newline.
The live Antigravity store stays separate, even if an older worker still sends its own store.
App startup removes abandoned `sessions.returning/` folders without touching the live session folders.
