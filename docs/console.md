# Work in the console

Choose a cluster from the top bar. The selector appears when your account has access to multiple clusters. Open your account to check the current role and permissions before making changes. **Jump** opens the command palette. On a phone, use the menu.

## Locate a shard

1. On **Overview**, check cluster health and the number of unassigned, initializing and relocating shards. If the page shows a stale-data banner, wait for a successful refresh before acting. The page retains its last successful response.
2. Filter by index or node. **Table** puts indices in rows and nodes in columns. Use **Group** to collapse daily or rollover series, or **Shard sizes** to compare the size of copies.
3. Switch to **Matrix** to put nodes in rows and page through indices as columns. On phones, use the index cards and open an index for its shard list.
4. Select a numbered shard to inspect the primary or replica, its node, size and statistics. Expand the allocation explanation to see the cluster's decision. A relocating shard appears on both its source and destination.

Overview polls every ten seconds and shortens the delay to 1.5 seconds while shards relocate or initialize. The snapshot coverage indicator has its [own refresh schedule](configuration.md#snapshot-cache-and-polling).

## Investigate a busy node

Open **Nodes** and order by problems. Compare disk, heap, CPU and one-minute load. A load of `9.6/8` is 120% of eight cores. High load with low CPU warrants checking waiting threads, storage and garbage collection. The readings alone cannot identify the cause.

Open a node's details to inspect thread pools and memory. Return to **Overview** and enable **Overloaded** to bring stressed nodes to the front. Check shard sizes and available space before moving data.

- To move a shard, drag it to an eligible node or right-click it and select a destination. Avoid nodes that already hold a copy. Watch the transfer in Overview.
- To drain a node for maintenance, choose **Exclude** on Nodes and confirm. This changes the transient allocation exclusion by node name. Check that the cluster has enough capacity and verify relocation finishes. Use **Include back** when the node can receive shards again.
- For a failed allocation, inspect the explanation, correct the cause and retry failed allocations. Cancelling an allocation interrupts recovery and can leave the shard unassigned.

> [!CAUTION]
> **Recover** allocates empty primaries for shards without a live copy. This can permanently discard data. Check for recoverable copies and [snapshots](snapshots.md) first. Review the affected indices and shard numbers, especially when using the cluster-wide action. If the plan changes, Cerebra requires a new review and confirmation.

## Change settings or maintain an index

Open **View & edit cluster settings** from Overview. Inspect persistent and transient values and turn on **Show defaults** for the baseline. A transient override can mask a persistent change. The server rejects wildcard keys and blocks sensitive settings including remote connections, security and cluster blocks. See the [settings handler](../internal/httpapi/settings.go) for the full list.

Select an index name to inspect its aliases, shards, template matches and snapshot coverage. Open its settings to change an index-specific value such as the replica count. Review pending changes and save. If you see a write conflict or storage error, the editor retains the draft. Check current values before explicitly retrying.

Refresh makes recent changes searchable. Flush, clearing caches and force merge can generate substantial work. Closing an index interrupts access until you reopen it.

> [!WARNING]
> **Delete index** removes the index. Cerebra checks for a successful snapshot and revalidates the newest cached match against the cluster. An unreadable repository, missing backup or failed verification blocks normal deletion. Refresh coverage and investigate. An explicit override requires typing the index name. If the server refuses a previously verified deletion, the **Delete without backup** dialog requires a fresh confirmation. A successful check cannot prevent another process from removing the backup.

## Preview an index template

1. Choose **Templates** and open an index template. Review the index patterns, priority and ordered component references. On narrower screens, switch between the index and component lists.
2. Edit **Settings** or **Mappings** in the form, or switch to **JSON** for the same draft.
3. Choose **Preview effective settings**. Inspect the simulated settings, merged mappings and overlapping templates. Run the preview again after editing. Simulation leaves the saved template unchanged.
4. Save only after reviewing the result. If the template changed or disappeared during editing, reopen it and reconcile the changes before saving again.

Template changes affect future matching indices. A match shown for an existing index reflects current rules and cannot establish which definition created it.

**Export JSON** saves the current PUT body as JSON. It excludes the template name, revision and referenced component bodies. To reuse a definition, import its components first, then import the index template and check its preview. **Import JSON** replaces the draft and keeps the editor's name and revision. Read-only users can export definitions.

For access requirements, see the [permission table](permissions.md#permission-table).
