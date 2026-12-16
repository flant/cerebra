# Service storage specification

## Purpose

Store Cerebra service data in the selected cluster across application restarts.

## Requirements

### Requirement: Managed storage per host

Features needing persistent data SHALL use the fixed hidden write alias `.cerebra` in each host cluster. Cerebra SHALL create its first versioned index automatically and reject unrelated targets. No configuration SHALL override the alias or disable creation or migration. Failures SHALL prevent dependent operations without blocking login or other hosts.

Verification: `TestStorageGuards`, `TestWriteRequiresStorage` and `TestBootstrapRace`.

#### Scenario: Creation is denied
- **WHEN** a feature needs storage and the service account cannot create the missing index
- **THEN** the feature reports an error and stops before the requested write

#### Scenario: An existing alias belongs to another application
- **WHEN** its target or mapping fails validation
- **THEN** Cerebra refuses to adopt the index or overwrite its data

### Requirement: Safe schema changes

On encountering an older schema Cerebra SHALL automatically block writes, refresh and copy service documents into a new generation before switching the alias atomically. Leases SHALL stay behind. The retired index SHALL remain read-only and old clients SHALL refuse new writes.

Verification: `TestMigrationRejectsPartialCopy` and `TestComposeStorage`.

#### Scenario: A copy is incomplete
- **WHEN** the reindex request times out or reports failures
- **THEN** the alias stays on the original generation and the new index remains available for inspection

### Requirement: Exclusive writes across replicas
Writers SHALL acquire renewable leases before reading state, check ownership and revisions before writes and release locks before responding. Local waits SHALL honor cancellation. Reads and simulations SHALL require no lease.

Verification: `TestLeaseRenewalAndLoss`, `TestDocumentGuards`, `TestClusterWriteLeases`, `TestWriteQueueCancellationAndRelease`, `TestComposeReplicaLeases`, `TestComposeReplicas` and `TestBackendIntegration/replica-restart`.

#### Scenario: Concurrent operations in one cluster
- **WHEN** different replicas change cluster or index settings, allocation exclusions, snapshot rates or repository settings
- **THEN** those operations share the settings lease
- **AND** both template kinds share a separate lease

#### Scenario: Crash recovery
- **WHEN** the owner stops renewing every 30 seconds and the 90-second lease expires
- **THEN** another replica can claim it by revision and the old owner cannot renew it

#### Scenario: Unable to establish ownership
- **WHEN** a protected write encounters contention, expiry or inaccessible storage
- **THEN** Cerebra rejects the mutation with 409 for a conflict or 503 for unavailable storage
- **AND** unrelated lease groups and other hosts remain independent

#### Scenario: A second replica begins an update
- **WHEN** one replica holds a lease
- **THEN** a second replica receives 409 for the same key and can write under a different key
- **AND** the second replica can acquire the original key after release

### Requirement: Settings drafts survive failed writes

The cluster and index settings dialogs SHALL keep pending edits visible on a lock conflict or storage failure. Only an explicit save SHALL retry the request.

Verification: `settings-leases.spec.ts`.

#### Scenario: Another replica is writing settings
- **WHEN** a save returns 409 or 503
- **THEN** the dialog shows the error and retains the edited values
- **AND** the operator can retry with the same changes

### Requirement: Protect service indices in Overview

Cerebra SHALL identify service generations in Overview and block direct index mutations and shard relocation for the alias and its generations even when no feature currently uses them.

Verification: `TestProtectedServiceIndices` and `service-index.spec.ts` check API and UI guards. `TestDeleteIndexRequiresSnapshotOrOverride`, `TestRecoveryRejectsProtectedIndices` and `TestRestoreRejectsProtectedIndices` cover overrides, batch recovery and restore targets and sources.

#### Scenario: An administrator tries to delete the storage index
- **WHEN** an administrator requests deletion of the active or a retired generation
- **THEN** Cerebra rejects the request before contacting the backend
