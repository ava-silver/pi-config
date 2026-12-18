---
name: investigating-deploys
description: CLIs and queries for investigating Datadog deployments, rollouts, and prod telemetry (ddr, rapid, pup, atlas, Mosaic). Use when checking whether a deploy rolled out cleanly, why a rollout stopped or a datacenter runs an old version, or whether metrics, logs, and monitors look right after a release.
---

# Investigating deploys and prod telemetry

All commands here are read-only. Run them from `~/dd/dd-source` for Rapid services. Use the CLI before the Mosaic web UI. Never run `retry`, `pause`, `stop-rollout`, `rollback`, `prompt respond`, or "pass the gate" unless asked.

## Rollout state: `ddr`

`ddr` prints INFO log lines before the output. Use `2>/dev/null` and `sed -n '/^[{\[]/,$p'` before piping to `jq`.

- **Per-datacenter state:** `ddr pipeline status --service <svc> --pipeline prod` shows each segment's `live_revision`, `target_revision`, `in_sync`, and workflow status. A segment that is `in_sync: false` or whose last workflow failed is the lead.
- **Segment history:** `ddr pipeline history --service <svc> -p prod -s prod/prod/<dc>.prod.dog -l 10` lists workflows with `status`, `artifact_revision`, `started_at`, `finished_at`, and `temporal_workflow` IDs.
- **Runs:** `ddr conductor history <svc> -t prod --limit 10 --output json`, then `ddr conductor describe --run-id <guid> --full --output json`. A run's headline status can read **SUCCESSFUL** while a datacenter segment failed, so always check `pipeline status` too.
- **Prompts:** `ddr conductor prompt list --run-id <guid> --output json`.
- **Versions:** the `rolloutId` in `describe` is the revision (for example R26) used by `pipeline` segments.

## Failure text and gate details

- `ddr` doesn't return the error text; get it from Temporal or Mosaic:
- **Temporal (works without the UI):** `ddr pipeline history ... -s <segment>` prints a failed workflow's `workflow_id` (`wf-...`) and `run_id`. Deploy workflows live in namespace `v1:deploy-0` on the `release` context, so pass `--namespace`:
  - `atlas temporal -c release --append-auth-headers -- workflow describe --namespace v1:deploy-0 -w <wf-id> -r <run-id>`
  - `atlas temporal -c release --append-auth-headers -- workflow show --namespace v1:deploy-0 -w <wf-id> -o json 2>/dev/null | python3 ~/dd/claude-marketplace/change-orchestration/skills/temporal-workflow-inspector/scripts/decode-workflow-results.py`
  - The decoded output shows each child task's `STATUS`, `path` (for example `gate-and-deploy-us1.prod.dog > us1.prod.dog-2`), the full error `MESSAGE`, and its finish time. Child IDs are in the `CHILD_START` lines; run the same command on them to go deeper.
  - `atlas temporal` needs the `temporal` CLI (`brew install temporal`, set in `~/nix-config/hosts/work/default.nix`). The `atlas workflow history` command doesn't reach `v1:deploy-0`.
- **Safe-rollout gates:** the controller emits Datadog events. Search the evaluation ID from the error: `pup events search --read-only --from 2d --query '<evaluation-id>' --jq '.data | map({t:.attributes.timestamp, msg:.attributes.message, tags:.attributes.tags})'`. They name the gate (for example `canary`), the step, the cluster (`kube_cluster_name`), and the controller's retry count (`SafeRolloutSupervisorGaveUp`).
- **Which rule failed:** use the Deployment Gates API through `pup api`, not `pup deployment-gates` (its operations are disabled in pup). The default pup session lacks the `deployment_gates_read` scope, so use the `gates` session; if it's missing or expired, run `pup auth login --org gates --extra-scopes deployment_gates_read`.
  - Gate result: `pup api --org gates --read-only 'v2/deployment_gates/evaluations?filter[evaluation_id]=<id>&filter[from]=<ISO start - 1h>&filter[to]=<ISO start + 1h>'`
  - Rule results (failed monitor and URL, faulty APM resources, reason): `pup api --org gates --read-only 'v2/deployment_gates/evaluations/rules?filter[gate_evaluation_id]=<id>&filter[from]=...&filter[to]=...'`
  - Rules are keyed by `filter[gate_evaluation_id]`, gates by `filter[evaluation_id]`. The default window is the last 24 hours and the maximum is 30 days, so always pass `filter[from]` and `filter[to]` for older evaluations. `GET v2/deployments/gates/evaluation/<id>` returns 403 for this account; use the list endpoints.
  - Also filterable by `filter[service]`, `filter[env]`, `filter[status]=fail`.
- **How gating is wired (Rapid):** every Rapid target except gov always gets a Datadog Deployment Gate (DDG) with an enforcing FDD rule (new-vs-old error rate from APM) plus the monitors marked `deployGate: true` in `rapid.json`. The Safe Rollout Controller releases a canary fraction (10% then 100%) per cluster and asks the DDG for a verdict (the `canary` gate, `step-00`). A failed verdict blocks the rest of that cluster and the later clusters. Docs: `~/dd/dd-source/domains/ai_sdlc_lab/docs/testing-cd-guide/08-gates-and-verification.md` (sections "Diagnose a blocked or failed gate" and "Rapid gates"). The Deployment Gates API reference is at https://docs.datadoghq.com/api/latest/deployment-gates/.
- Mosaic is the fallback for the same error text: open the run (`Mosaic Link` from `ddr conductor describe`), pick the failed segment in the **Segment** dropdown, expand the failed task, and click **Show full error message**. Drive it through the `browser` skill or `~/dd/claude-marketplace/mosaic/skills/read-mosaic-status`; use `set viewport 1400 1600` and click the `link` refs in a row, not the `cell` refs.

## Telemetry: `pup` (prod org)

`pup` is already authenticated to the prod org. Add `--read-only` to every call.

- **Metrics:** `pup metrics query --read-only --from 7d --query 'sum:<metric>{*} by {tag}.as_count()'`. Per-series output is in `.data.series[]` with `.expression` and `.pointlist` (`[ms, value]`). For large output, parse in Python rather than `--jq`.
- **Which version runs where:** `max:kubernetes.pods.running{kube_namespace:rapid-<team>,kube_deployment:<svc>} by {datacenter,kube_cluster_name,version,kube_replica_set}.rollup(max,3600)`. A cluster whose old `version` never drops to 0 didn't take the rollout.
- **Segment a metric by build:** group by `version`. Rapid services also have `datacenter`, `service`, and `env:prod`.
- **Error rate against last week:** `sum:trace.http.request.errors{service:<svc>,env:prod}.as_count()` and `...hits...` for `--from 24h` and `--from 8d --to 7d`. Metric names vary by Rapid flavor, so list candidates before assuming.
- **Logs:** `pup logs search --read-only --from 7d --query 'service:<svc> env:prod "<text>"' --limit 20 --jq '.data | map(.attributes.message[0:300])'`. Query narrow phrases. Unfiltered `status:error` is noisy.
- **Monitors:** `pup monitors search --query '<name>' | jq -r '.data.monitors[] | "\(.id) \(.status) \(.name)"'`, then `pup monitors get <id>`.
- **Rapid service deploy gates:** `extensions.monitoring` in the service's `rapid.json` lists the deploy-gate monitors.

## Other CLIs

- `rapid describe` shows service metadata. `rapid release --branch <b> --wait` deploys a branch to staging (a write: only when asked).
- `gh` and `gt` need the repo as the working directory.
- `acli jira workitem view <KEY>` reads tickets. Use `comment list --key <KEY> --json | jq` for comments (some bodies are ADF objects).
- `/usr/bin/sdp` is an Xcode stub, not a Datadog tool. Ignore it.

## Marketplace skills (`~/dd/claude-marketplace/<plugin>/skills/`)

Load these when the task matches: `dd/conductor`, `dd/rapid`, `dd/trebuchet`, `change-orchestration/*` (deployment locks, cordons, notification prompts, Temporal inspector), `mosaic/read-mosaic-status`, `orgstore/orgstore-toolbox` (row lookups), `production-operations`, `snap-toolbox/*` (Snap queues).

## Checklist: "did it roll out cleanly?"

1. `ddr pipeline status`: every segment `in_sync`, last workflow `succeeded`.
2. Pods by `version`, `datacenter`, and `kube_cluster_name`: no old version still running after the rollout.
3. The new feature's metrics by `version`: reported in every datacenter that is GA.
4. Deploy-gate monitors and service monitors are OK; 5xx rate against last week.
5. Log search for the feature's new error lines.
6. Check whether a datacenter is GA before treating its absence as a problem (for example, us7 for Vercel isn't GA).
