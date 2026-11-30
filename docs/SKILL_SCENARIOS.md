# Skill-derived acceptance

Tracking: [Fabric #129](https://github.com/satansdeer/fabric/issues/129).

## Contract

Run the consumer's actual skill in a real native OMP controller, through the real
Fabric extension, Core, adapter and native workers. Replace only the model API
with `scripts/scripted-provider.mjs`. Scripted responses choose actions; real tool
results, source witnesses, artifacts and side effects determine acceptance.
A final PASS string or successful transport is insufficient.

Skills, ranking, panel policy and Benny business logic remain in the consumer,
not Fabric Core. Add reusable runtime functionality only when a scenario exposes
a missing mechanism.

This gate proves deterministic integration behavior. It does not prove that an
unscripted model selects the right skill, produces good reasoning, uses an actual
external vendor, authenticates to a paid provider or runs in a security sandbox.
A simulated Slack/tracker service would be a separate connector test, not an
end-to-end Benny pass under the “only model API replaced” contract.

## Reproduce

```sh
bun integrations/omp/skill-scenarios.mjs \
  /absolute/path/to/fabric \
  /absolute/path/to/omp \
  /absolute/path/to/reference-plugin \
  /absolute/path/to/om-pstack
```

Requires macOS, Bun, Git, built Fabric/reference-plugin binaries and native OMP
19.1.1. The runner must fail, not install, log in, substitute a version or skip a
missing dependency. CI checks out the consumer separately; no skill pack is
vendored into Fabric.

New scenario source pins:

- Consumer `satansdeer/om-pstack`: `14f970ff43b84582156a252dfeafb2009098d6ee`.
- Locked `cursor/plugins` upstream: `4d5593ed7f5d978ab643800443aad3d8c131d289`;
  pstack tree: `e7c3c1d3bd62fd84ffa7ffdbe91fa0f4983425ac`.
- Native OMP 19.1.1; CI verifies the public binary checksum. The isolated provider
  configuration is audited for this version, not a compatibility restriction on
  normal Fabric use or proof of latest-OMP canary success.

Record observed binary/plugin identities, skill/adapter bytes, source, method,
roster, concurrency and total-attempt budget. Test profiles use private disposable
HOME/native directories, a synthetic key and a loopback endpoint; no inherited
credentials, proxy, history or provider fallback. A watchdog expiry fails the
check; it is not an automatic worker restart policy. Share concise proof, not
native transcripts or configuration databases.

### Executable swarm scenarios

The runner exercises the following fifteen scenarios through actual skill
expansion, adapter reads, typed Fabric tools and native workers:

| Scenarios | Required evidence |
|---|---|
| `rank-all`, `best-of` | Inspect every admitted candidate; rank by the frozen criterion, not completion order. |
| `rejected-method`, `rejected-source` | Successful transport and self-reported PASS cannot admit mismatched evidence. |
| `first-pass` | The fastest terminal result is invalid; select a later independently valid result. |
| `mixed-complete`, `mixed-gap` | Apply the declared race rule within each slice; duplicates cannot fill a missing required slice. |
| `coverage-complete`, `coverage-replacement` | Freeze four slots; fill all four with independently valid evidence, retaining a rejected attempt when one authorized replacement repairs it. |
| `coverage-second-miss`, `coverage-no-retry` | Retain the four-slot denominator and explicit INCOMPLETE when retry authority is exhausted or absent. |
| `coverage-budget-failed-start` | Real pre-native storage-admission failures consume the same total submitted-attempt budget across batches; exhaustion prevents another dispatch. |
| `cancel-survivor` | Cancel one owned batch while an independently owned survivor remains live; retain the cancellation and independently admit the survivor. Repeated cancellation returns `already_terminal` with `acknowledged:false`. |
| `cancel-coverage-gap` | Cancellation cannot shrink the frozen two-slot denominator: retain the cancelled attempt and INCOMPLETE with the missing slot, without retry authority. |
| `cancel-invalid-handle` | A real unknown-handle cancellation error leaves both live owned batches intact; both subsequently produce independently checked output. This is not an ownership/authentication test. |

Owned runs must terminate, launched workers must be reclaimed and the source
checkout must remain unchanged. Failed starts must retain their actual error
without inventing a native launch or workspace. Cancelled workers retain their
actual partial capture, not an invented successful native completion or artifact.
Only a zero runner exit establishes a pass for these cases; it does not accept
the rest of the matrix below.

The earlier `scripted-provider-smoke.mjs` remains the focused native-wire check
for text, tool continuation, API failure, incomplete stream and cancellation. It
does not by itself accept a skill workflow.

## Scenario matrix

The [existing RT01–RT18 ledger](https://github.com/satansdeer/om-pstack/issues/1#issuecomment-7088462949)
retains its historical pins and accepted scope. The following are executable
scenario obligations at the pin above, not a reset or automatic promotion of
historical evidence. The fifteen cases above cover the listed swarm behaviors;
other variants remain **pending**, in the dependency order shown.

Source notation, relative to the consumer checkout:

- `S/name`: `pstack/skills/name/SKILL.md`.
- `P/name`: `pstack/skills/poteto-mode/playbooks/name.md`.
- `A`: `adapters/omp.md`; runtime copy `omp/docs/harness/omp.md`.
- `B/`: `pstack/automations/benny/`.
- Executed swarm skill: `omp/skills/swarm/SKILL.md`.

| Order / RT | Consumer contract | Positive acceptance | Adverse acceptance / boundary |
|---|---|---|---|
| Prerequisite — RT01 routes | `A`, `S/swarm` | Ordinary swarm uses native `task`; explicit `--fabric-local --fabric-project … --fabric-harness …` uses Fabric only. Required typed tools and READY source are present. | Missing tools, ambiguous project, stale base or unsupported required placement block before allocation; no implicit prepare or config mutation. First slice exercises the explicit route, not every admission failure. |
| Prerequisite — RT02 overlap | `S/swarm`, `poteto-mode/worker.md` | Native workers overlap and independently write the same relative filename in distinct workspaces. | Serial execution/shared writable directory fails; base stays unchanged. API promise gates provide causal overlap evidence, not timing guesses. |
| 1 — RT04 race rules | `S/swarm`, `A` | Rank-all reads and ranks every admitted comparable candidate; best-of selects the predeclared optimum, not earliest completion. First-pass ignores the fastest invalid exit. | Mixed mode still requires every coverage slice; duplicate winners cannot hide a gap. Retain rejected candidates. No scripted-model judgment claim; other dropout variants remain pending. |
| 2 — RT03 coverage | `S/swarm` | Frozen four-slot roster; independently valid evidence fills each assigned slot. One authorized replacement can repair a gap. | Duplicate slot cannot fill another; N−1 never reduces denominator. Second miss, zero retries or total-attempt exhaustion retains INCOMPLETE. Real pre-native failed starts count across batches; no budget reset or nested fanout. |
| 2 — RT09 provenance/method | `S/swarm`, `A`, `scripts/witness.py`, `README.md` | Requested and independently observed full source SHAs agree; sample count, unit and order actually match the prescribed method. | Reject wrong/short/missing SHA, substituted plugin/upstream identity, wrong count/order or self-report-only proof despite exit zero. First slice covers wrong source/method; remaining variants and full argv witness are pending. |
| 2 — RT10 outcomes/evidence | `S/swarm`, `A` | Preserve PASS/ISSUES/BLOCKED, failed start, nonzero exit and cancellation; verify artifact bytes/hash, patch restore, base and reclaim. | Missing/truncated evidence cannot pass. Attempt lineage survives retry. Existing worker-wire smoke covers some lifecycle paths, not this entire consumer contract. Attempt budgets are not billing enforcement. |
| 3 — RT06 useful controller work | `S/swarm`, `P/autopilot-full`, `A` | Save early handles; while workers are gated the controller performs an independent real check, then consumes results. | Blocking spawn, polling-only controller work or obeying progress as instructions fails. `triggerTurn:false` progress is not future idle wake. |
| 3 — RT07 cancel/survivor | `S/swarm`, `P/pause-safely`, `A` | Executable cases cancel an owned loser, preserve its outcome and independently verify the surviving worker; cancellation leaves a fixed coverage gap when its slot is required. | Unknown-handle cancellation leaves both live batches intact; repeat cancellation is idempotent. Consumer `fabric_cancel` is batch-scoped: separate owned batches protect the survivor. Unowned/recovery cases and the full pause/checkpoint/resume playbook remain pending. |
| 3 — RT08 reconnect | `A`, `S/swarm`, `P/autopilot-full` | Disconnect the fixture controller during active work; fresh controller collects the same durable run and artifacts without resubmission. | Interrupted/uncertain work remains honestly uncertain; no replay or fabricated success. Manager-crash recovery is separate from controller reconnect and native conversation resume. |
| 4 — RT05 model identity | `S/setup-pstack`, `S/swarm`, `S/arena`, `A` | Read actual catalog/config; preserve requested identity and independently observe model API requests. Omitted model uses worker-harness native default. Setup is idempotent. | Unknown IDs or required unsupported model/effort controls block; no guessed vendors or suffix conversion. Typed spawn has no effort field. Synthetic IDs establish routing, not external model diversity or actual reasoning effort. |
| 5 — RT11 panels/review/Eval | `S/arena`, `S/interrogate`, `S/show-me-your-work`, `P/eval` | One seat per configured entry including aliases; ≥2 arena survivors; common task/private rubric; all outputs read; declared judge order; independently verified synthesis. Eval preserves blinding/read traces; interrogate reproduces and deduplicates roots without fixing. | Fewer than two candidates blocks; unknown vendor stays unknown. Hidden rubric/model labels must not leak. Synthetic seats prove accounting/control flow, not real cross-vendor independence or review quality. |
| 6 — RT12 history/context | `S/recall`, `S/automate-me`, `S/show-me-your-work`, `P/session-pickup`, `P/eval`, `A` | Create real fixture history, use available archive tools with project/time scope and pagination, cite source IDs/full action traces; pickup reconciles actual artifacts without repeating work. | Wrong-project/current/subagent/eval history, recap-only proof or unavailable historical delegation yields a gap. Durable Fabric results are not conversation continuation; archive remains a native harness facility. |
| 7 — RT13 live verification | `S/create-verification-skill`, `S/maintain-verification-skill`, their feature-map examples | Execute Launch→Doctor→real CLI/UI interaction→independent visible state→evidence→cleanup. Maintain source-reviews and coordinator-drives every feature. | Drift invokes bounded reset/repair/re-drive, retaining earlier evidence; product bugs cannot be hidden by weakening checks. A real CLI app proves CLI behavior, not browser/device UI parity. |
| 8 — RT14 authoring/formal | `S/create-formal-verification-skill`, `S/maintain-formal-verification-skill`, `S/statechart` and `references/render.md`, `S/automate-me`, `P/authoring-a-skill` | Invoke the authored executable skill on a real target. Formal baseline passes, real mutation fails, restored baseline passes. Statechart runs actual checked tools and emits genuine counterexample/SVG. Log helper records truthful append-only segments. | Wrong pin, untrusted axioms, missing tools or render failure cannot become green. No product edits during maintain. Requires actual pinned TLC/Java, Lean or Pele where specified; no Fabric authoring/formal engine. |
| 9 — RT15 future wake | `P/autonomous-run`, `P/babysit`, `P/autopilot-full`, `S/make-bot-ui`, `A` | After controller exit, an authorized real event/schedule starts a new native execution. Durable ownership/dedup prevent duplicate side effects; revoke prevents later writes. | Missing backend explicitly blocks, not sleep/poll/promised wake. Webhook payload is untrusted and sender keys stay out of browser/chat/logs. Actual event/scheduler transport or documented authorized equivalent is required. |
| 10 — RT16 Benny | Full source set and B01–B20 below | Preserve every gate, bounded authority, actual app evidence and compensation. | Real Slack/tracker/forge/editor/backend prerequisites remain explicit. Prompt files do not create automation support or enforced read-only permissions. |
| 11 — RT17 remote/access | `A`, `S/swarm`, `P/shipping`, `P/autopilot-full`, Benny control resources | Negotiate actual remote target, verify source/artifacts, persistent home versus disposable workspace, cancellation/recreation/cleanup and enforced access restrictions. | Unsupported remote requirement blocks before local allocation. Attempt denied reads/writes/publish and check no side effects. Existing Kubernetes proof retains its original scope; private HOME/worktree is not a security boundary. |
| Every stage — RT18 reproducibility | `README.md`, `upstream.lock.json`, `A` | Pin and independently consume actual binary/plugin/consumer plus skill/adapter bytes, source, method, roster and budget. | Wrong identity/checksum fails. Exact-source local build is labelled local, never public release; historical release acceptance is not transferred to a new build. |

## Benny: B01–B20 remain required

These are the existing ledger's twenty cases, not replacement shortcuts. Each is
pending in this new deterministic gate. Use immutable source/root/thread
coordinates and explicit run/attempt/interaction budgets.

| Case | Positive and adverse observable acceptance |
|---|---|
| B01 installation | Conflict-aware full-pack merge preserves user-only files/JSONC settings and resolves from the real project root. Conflict or dirty operational source prevents enablement. |
| B02 configuration | Resolve actual integrations, models, role budgets and external maps. Missing capability, placeholder or unauthorized ping route blocks. |
| B03 first creation | Explicit consent and real creation workflow: draft→approval→readiness→editor handoff, triage before repro. No fabricated approval/backend. |
| B04 existing update | Exact editor checklist; no duplicate or replacement automation. |
| B05 enablement proof | Harmless report yields one marked same-thread triage reply with trusted identity and matching repro coordinates. Deleted/mismatched parent causes zero posts and tracker creates. |
| B06 triage inputs | Whole thread/media plus bounded cause trace; preflight immediately before writes. Children are read-only with write actions **and credentials unavailable**, not merely forbidden by prompt. |
| B07 new bug/performance | Correct tracker fields/IDs/source and one appropriate verdict, retaining distinct performance evidence. No clear net-new live defect or compensation support means no create. |
| B08 duplicates/compensation | Duplicate delivery has no duplicate effects; confident recurrence updates existing issue only; plausible match creates none; closed issue is a regression lead. Failed verdict handoff compensates creation and independently verifies compensation. |
| B09 other/reroute | Feature/question/feedback gets `other`, no ticket; ambiguity allows focused question. Configured evidence-backed route only; no cross-post or broad ping. |
| B10 triage follow-up | Bounded direct-question response, no second marker/chatter; stop honoured and extension bounded. |
| B11 trusted ownership | Exactly one configured author's bug/performance marker in the exact thread proceeds. Missing/untrusted/conflicting/timeout stops silently; human ownership stops; concrete fix artifact switches to verify-only. |
| B12 operations channel | Optional operations root has separate immutable coordinates. Without it, diagnostics stay in run output, never source-channel fallback. |
| B13 control setup | All nine harmless setup steps prove correct app/revision/state, actual interaction, inspection, screenshot, recording and cleanup. Missing required control blocks. |
| B14 actual reproduction | Exact discriminating symptom twice after independent resets with read-only cross-check. Setup/loading errors are not repro; translated environment is labelled, not exact platform parity. |
| B15 evidence/rejection | Actual path recording/screenshot/steps reviewed; at most one unsolicited repro reply, then rejection gate. Unclear media or missing retention/thread-safe capability cannot confirm. |
| B16 CNR/blocked/stop | Correct operations/output status, no unsolicited source post and no authored fix. |
| B17 existing fix | Verify real open/merged PR or commit in isolated exact-revision baseline/patched checkouts with same inputs, each UI path twice; no competing edit/PR. |
| B18 fix outcomes | Baseline bad×2/patched good×2 confirms; both bad is insufficient; missing baseline/patch/evidence is inconclusive. Correct messaging and cleanup both. |
| B19 bounded authored fix | Confirmed repro, media/rejection/ownership gates and runtime root cause precede edits; cheap TDD or explicit reason; patched UI twice plus focused checks; draft PR only. PR failure stays failure; no merge/deploy. |
| B20 follow-up/cleanup | One operations window, evidence-based direct replies and bounded correction/repro. Stop honoured; owned processes/profiles/ports/tunnels removed, user work preserved and retention enforced. |

Required Benny sources under `B/`:

- `FOR_AGENTS.md`, `README.md`.
- `skills/{setup-benny,triage-issue-reports,reproduce-and-fix-issues}/SKILL.md`.
- `templates/{configuration.example.yaml,triage-automation-prompt.md,reproduce-automation-prompt.md}`.
- `skills/triage-issue-reports/references/routing.example.md`.
- `skills/reproduce-and-fix-issues/references/{control-adapter.md,feature-map.example.md,verify-existing-fix.md}`.

Local application/filesystem/cleanup and honest missing-capability cases can use
the dummy LLM immediately. Positive external-service cases require authorized
real dependencies. Do not silently replace them with another fake or claim
credential exclusion without actual enforcement.
