# Back up and restore indices

Open **Snapshots** on the intended cluster. Start with a repository already registered in Elasticsearch or OpenSearch. If the selector is empty, check repository registration and [service account access](permissions.md#backend-service-account).

## Create a snapshot

1. Choose the repository. Review its settings and the cluster's recovery limits before changing throughput. Repository limits apply to that repository. Cluster recovery settings can affect other recovery work.
2. Select **Create snapshot**. Choose a unique lowercase name beginning with a letter or digit. The remaining characters may also include dots, underscores and hyphens.
3. Select the indices to include. Filtering the list only changes what you see. **Leaving the selection empty requests all indices.** Use explicit names for a limited backup.
4. Leave global state off for an index-only backup. Choose **Create** and follow the progress bar. Check the final state and open the snapshot to review the indices and shard counts.

The list refreshes every five minutes by default. While it contains an `IN_PROGRESS` snapshot, the page also queries cluster-wide snapshot status every 15 seconds by default. It matches results by repository and name, checks UUIDs when available and displays byte progress.

When a snapshot leaves the active list, Cerebra rechecks its repository for the final state, even if other snapshots are running. The table and open details dialog update together. If the repository still reports `IN_PROGRESS`, Cerebra retries on the next progress poll. This requires only `snapshot:read`.

With `cluster:read`, **Refresh** requests a cache refresh. Without it, the button reloads the list from the server.

Only `SUCCESS` counts as coverage. A partial snapshot can lack shards. Failed, running and empty snapshots cannot be selected for restore in the console. Before deleting a snapshot, verify that another usable copy exists. Snapshot deletion has its own permission.

## Slow snapshot listings

If `GET _snapshot/<repo>/_all` fails with `Client.Timeout exceeded while awaiting headers`, try `requestTimeoutSeconds: 120` on the affected entry under `hosts` in the application or Helm values. This changes the timeout for all requests to that cluster. Allow enough time at the ingress and any other proxies for requests from the browser.

The full cache refresh has twice the host timeout, with a minimum of 60 seconds. Optional size lookups during that refresh still share a 15-second limit. A response size error is separate. Check `responseLimits.snapshotsMiB` (32 MiB by default) and available memory before increasing it.

## Restore a single index

For a recovery drill, use a distinct prefix so you can inspect the recovered data alongside the original.

1. Open a successful snapshot and check the index list, version and size. Choose **Restore**.
2. The dialog initially selects every index. Click **Clear**, filter the list and select one index. **Select shown** adds matches to the current selection.
3. Keep **Restore under a new name** enabled. Enter `review` in **Prefix** to turn `logs-api-2026.11.17` into `review-logs-api-2026.11.17`. The default prefix is `restored`. Cerebra inserts the hyphen. The prefix must be nonempty and cannot contain a dollar sign or backslash.
4. Leave **Replicas** blank to inherit the snapshot setting or enter a count appropriate for the destination. Turn off **Include aliases** for an isolated test. Restoring aliases can make existing searches include the copy.
5. Check the selected count and size, when available, on the **Restore** button. Confirm the destination names and submit.

The UI marks known collisions. The server checks final names against the cluster and returns HTTP 409 for existing targets. If you disable renaming, every original name must be free. Protected Cerebra and cluster security indices are excluded from restore operations. The API supports the UI's literal prefix pattern or original names.

> [!CAUTION]
> **Restore global cluster state** is off by default. Enabling it can replace settings, templates, policies and security configuration. It requires both `snapshot:write` and `snapshot:restore:global-state`. Check what the snapshot contains before considering this option.

## Follow a restore

```mermaid
flowchart TD
    Start[Restore accepted] --> Track[Track target indices]
    Reload[Open or reload Snapshots] --> Discover[Discover active recoveries]
    Discover --> Track
    Track --> Poll[Poll tracked indices every 2 seconds]
    Poll -->|Active| Display[Update bytes and percentage]
    Display --> Poll
    Poll -->|Target leaves recovery| Free[Free tracking slots]
    Free -->|After discovery cooldown| Discover
    Poll -->|HTTP 4xx| Stop[Show error and stop polling]
```

The [tracking hook](../web/frontend/src/hooks/useRestoreTracking.ts) allows up to 60 seconds for newly submitted targets to appear. Once it has observed recovery, the page removes each target when it leaves active recovery. Check index health and data in **Overview** before using the recovered index.

- One progress request covers up to `snapshotCache.restoreProgressLimit` indices across all restores on this page. The default is 32 and the maximum is 256. The cluster still receives the full selection.
- When a slot opens, the page looks for more active recoveries. It waits at least 30 seconds between discovery requests. Transient errors trigger retries. A rejected progress request (HTTP 4xx) stops that poll.
- After reload, each rediscovered index has its own cancellation control. The cluster's list lacks the original grouping.
- Cerebra tries for up to 30 seconds to tag new targets with a `cerebra-restored-YYYYMMDD-HHMMSS` alias in UTC. The **Restored** filter uses these aliases. If tagging fails, check the target by name and inspect the server logs.

## Cancel a restore

> [!WARNING]
> **Delete & cancel** deletes the named target indices. To recover their contents later, start a new restore from the snapshot.

Review every target shown by **Cancel restore** before confirming. The [server](../internal/httpapi/snapshots.go) requires `snapshot:read` and `index:delete`. It checks each target for active snapshot recovery immediately before deletion. A missing or completed recovery returns HTTP 409. Recovery can still finish between that check and deletion.

Cancellation can partially succeed. The UI removes successfully deleted targets and continues tracking the rest. Review the reported failures and check current index state before retrying.
