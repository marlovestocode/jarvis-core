# Jarvis borrows the phone mid-task: design

Date: 2026-12-08. Asked for by Marquis in the Jarvis App project. Builds on agent mode (PR 48).

## Why

A PC agent task (src/core/tasks) often stalls on something only the phone has: a verification code texted to him, a photo of a
document, where he is right now, or a fingerprint OK. Today the task just fails or waits for him to walk back to the PC. He wants
the task to pause, ask the phone, and carry on by itself once he answers on the phone.

## Goals

- A task step can ask the phone for one of four things: a texted **code**, a **photo**, the phone's **location**, or a plain
  fingerprint **OK** for the next step.
- The phone gets a notification, opens straight onto a request card in the Agent screen, and he answers in one or two taps.
- The task resumes on its own the moment the answer arrives, and later steps can use the answer through the normal `$ref`.
- Works for tasks started at the PC (voice/desk) and tasks planned from the phone.

## Anti-goals (a failure even if it works)

- Anything read silently. Every hand-over is shown to him first and sent only after his fingerprint. The app never reads his
  texts in bulk and never takes a location or photo in the background.
- A model-written request that can trick him. The card always shows the task title, the step, and what will be sent, in the
  app's own words; the model's `why` text is shown as a quote, never as the button text.
- Codes or locations kept on disk longer than the step needs.
- Installing or launching on the phone from this thread (only the combined-release thread installs).

## Non-goals

- Saved places / arrive-leave presence (a parallel thread builds that). The location answer may later attach a place name from it.
- An always-on phone link. This uses the existing push ping + live inbox connection.

## Approaches considered

1. **A `phone_ask` tool that pauses the task (picked).** The step's tool returns a marker; the runner parks the task in a new
   status `awaiting_phone`, exactly like `awaiting_confirm` parks it on a yes. A new phone route answers it and resumes the run.
   Reuses the runner's write-ahead store, resume, blocker and announcement paths. Small, fits agent mode.
2. Let any tool call out to the phone mid-call (blocking await inside the tool). Rejected: a step would hang for minutes holding the
   run, breaks pause/cancel and crash recovery, and the store would not know the task is waiting on him.
3. A separate "phone requests" queue outside tasks. Rejected: duplicates the task checklist the Agent screen already shows, and
   the answer could not feed later steps by `$ref`.

## How it works

### PC side

- New tool `phone_ask` (src/core/tools, risk: not `confirm`, effect read): args `{ kind: 'code'|'photo'|'location'|'ok', why: string ≤160,
  from?: string ≤40 (expected sender, codes only), of?: string ≤60 (what to photograph) }`. Called outside a task it refuses
  ("phone_ask only works as a step of a task"). Inside a task it returns a text starting with a new marker `NEEDS_PHONE = 'Needs your phone: '`.
- Runner (runner.js): a step result starting with `NEEDS_PHONE` sets the step `pending`, `step.phone = { kind, why, from, of, asked: now, expires }`,
  and the task status `awaiting_phone` (add to status.js transitions, types, `blocker()` so only one task waits on him at a time,
  `announcement()` → "Your task "X" needs your phone: <kind words>." pushed through the proactive engine).
  Expiry: code 10 min, others 30 min. An expired request turns the task `paused`; resume asks the phone again.
- New runner method `answerPhone(id, stepId, answer)` → validates kind/expiry, marks the step `done` with the answer, clears
  `step.phone`, and continues the run detached (like resume). `declinePhone(id, stepId)` → step `failed` with "He declined on the
  phone", task `failed` (replan/cancel as usual).
- Secrets out of the store: for `code` and `location` the value lives in an in-memory map keyed `taskId:stepId`; the stored
  `step.result.text` is a redacted line ("Code received from the phone (6 digits)" / "Location received from the phone").
  `doneResults()` overlays the in-memory value so `$ref` gets the real one. The map entry is dropped when the task finishes or 30 min after.
  After a PC restart the value is gone: a later step needing it fails with a clear reason, and replan can ask again.
  Photos are saved as `data/tasks/<id>/<step>.jpg` (deleted when the task is deleted) and the result text is that path plus a
  one-line description from the existing /api/photo describer.
- Phone server routes (owner only, add to OWNER_ONLY):
  - `/api/task` view gains `needs: 'phone'` and `request: { step, kind, why, from, of, expires }`.
  - `POST /api/task/answer { id, step, kind, value?, image?, lat?, lon?, acc?, challenge, signature }`: fingerprint signs
    `task:<id>:<step>:phone:<sha256(kind + value-or-image-hash-or-latlon)>` via the existing `confirmed()`; then `answerPhone`.
    Code: 3–10 chars `[A-Za-z0-9-]`. Image: JPEG ≤1.5 MB like /api/photo (ROUTE_MAX entry). Location: finite lat/lon, kept exact (he approved sending it).
  - `POST /api/task/decline { id, step }` (no fingerprint: declining never acts).
- Tool lists: add `phone_ask` to REMOTE_TOOLS so phone-planned tasks can use it (it only asks the owner's own phone, read effect).
  Teach the planner (task_run description / brain prompt) when to use it: "a site texts a code", "needs a photo of", "where I am".
- Inbox/push: when a task goes `awaiting_phone`, put an inbox item kind `task-phone` with text "<title>: needs your phone" and send the
  push ping, so the phone notifies even with the app closed.

### Phone side (android/, Kotlin, ai.jarvis.phone)

- Agent.kt: `AgentTask` parses `needs == "phone"` and `request`. The task card shows a **request card** at the top: icon per kind,
  "<Task title> needs your phone", the step label, the quoted `why`, a countdown to expiry, and **Decline**.
  - **code**: starts Google's SMS User Consent API (`SmsRetriever.startSmsUserConsent(from?)`). When a text arrives Android asks
    "Allow Jarvis to read this one message?"; on Allow the app pulls the first 4–8 digit code, shows the code big, and **Send code**
    asks for the fingerprint. A "Type it instead" field is always there (also the path when Play services consent is unavailable).
    No READ_SMS permission.
  - **photo**: Take photo (existing camera path in Photo.kt/CameraGate) or Pick from gallery → preview → **Send photo** + fingerprint.
  - **location**: one fresh fix (FusedLocation / LocationManager current location, no background permission) → shows the spot on the
    existing map tile / as an address line → **Send location** + fingerprint.
  - **ok**: shows the next step's label and **Approve** + fingerprint.
- Notification: AlertWatch/inbox handler maps `task-phone` items to a high-priority notification that deep-links to Agent with the task open
  (WidgetNav place "agent" + task id).
- Accessibility per phone-accessibility.md: roles, 48 dp targets, contrast, reduced motion for the countdown.
- Unit tests for parsing and code extraction (pure Kotlin). App builds only on the PC; do not install or launch.

## Builder's calls

- Exact wording, icons, and layout of the request card (follow the Agent screen's current style).
- Code extraction regex and how multiple numbers in one text are handled (prefer a 4–8 digit run next to "code"; let him tap another).
- Whether location shows a mini map or only an address line.
- Test layout (node:test for runner/server, JUnit for Kotlin) following each folder's existing tests.

## Delivery

Branch `claude/phone-borrow` from `claude/phone-combined`, draft PR into it. Push only with Marquis's OK. The PC needs a restart to
pick up the routes, which also needs his OK.
