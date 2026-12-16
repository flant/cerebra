// Index-level settings suggested in the settings editors, transcribed from
// OpenSearch's index-settings.md rather than from memory. Not exhaustive.
// "final" is static that cannot change even on a closed index.
const BOOLEAN_ENUM = ["true", "false"];

export interface TemplateSettingHint {
  key: string;
  kind: "static" | "dynamic" | "final";
  hint: string;
  /** A closed set of values the field offers as a <select>, "true"/"false" included; absent means free text. */
  enum?: string[];
}

export const TEMPLATE_SETTING_HINTS: TemplateSettingHint[] = [
  // Static
  { key: "index.number_of_routing_shards", kind: "static", hint: "Number of routing shards used to split an index" },
  { key: "index.shard.check_on_startup", kind: "static", hint: "Check shards for corruption on startup (default false): false, checksum, or true", enum: ["false", "checksum", "true"] },
  { key: "index.codec", kind: "static", hint: "Stored-field compression (default default): default, best_compression, zstd, zstd_no_dict, qat_lz4, qat_deflate, qat_zstd", enum: ["default", "best_compression", "zstd", "zstd_no_dict", "qat_lz4", "qat_deflate", "qat_zstd"] },
  { key: "index.codec.compression_level", kind: "static", hint: "Compression ratio vs. speed tradeoff, 1-6 (default 3)" },
  { key: "index.routing_partition_size", kind: "static", hint: "Shards a custom routing value can land on (default 1 = off); must be < number_of_shards" },
  { key: "index.load_fixed_bitset_filters_eagerly", kind: "static", hint: "Preload cached filters (default true)", enum: BOOLEAN_ENUM },
  { key: "index.queries.cache.enabled", kind: "static", hint: "Enable the per-node query cache for frequently used filters (default true)", enum: BOOLEAN_ENUM },
  { key: "index.query.parse.allow_unmapped_fields", kind: "static", hint: "Allow unmapped fields in query parsing (default true)", enum: BOOLEAN_ENUM },
  { key: "index.query_string.lenient", kind: "static", hint: "Lenient parsing for query strings (default false)", enum: BOOLEAN_ENUM },
  { key: "index.store.type", kind: "static", hint: "Filesystem impl for shard data (default fs): fs, hybridfs, mmapfs, niofs", enum: ["fs", "hybridfs", "mmapfs", "niofs"] },
  { key: "index.store.stats_refresh_interval", kind: "static", hint: "Refresh interval for index store statistics (default 10s)" },
  { key: "index.check_pending_flush.enabled", kind: "static", hint: "Check for pending flushes on an update, flushing buffers to disk (default true)", enum: BOOLEAN_ENUM },
  { key: "index.use_compound_file", kind: "static", hint: "Pack newly written segment files into a compound file (default true)", enum: BOOLEAN_ENUM },
  { key: "index.mapping.ignore_malformed", kind: "static", hint: "Index (rather than reject) documents with malformed field values (default false)", enum: BOOLEAN_ENUM },
  { key: "index.store.preload", kind: "static", hint: "File extensions to preload into the filesystem cache on open (default [])" },
  { key: "index.merge.policy", kind: "static", hint: "Merge policy controlling how segments are merged (default default): tiered, log_byte_size, default", enum: ["tiered", "log_byte_size", "default"] },

  // Final (static, and can never change - not even on a closed index)
  { key: "index.number_of_shards", kind: "final", hint: "Primary shard count (default 1)" },
  { key: "index.sort.field", kind: "final", hint: "Field(s) to sort segments by at index time" },
  { key: "index.sort.order", kind: "final", hint: "asc (default) or desc, paired with index.sort.field", enum: ["asc", "desc"] },
  { key: "index.sort.mode", kind: "final", hint: "min or max, for sorting on a multi-valued field", enum: ["min", "max"] },
  { key: "index.sort.missing", kind: "final", hint: "_last or _first, for documents missing the sort field", enum: ["_last", "_first"] },
  { key: "index.append_only.enabled", kind: "final", hint: "Prevent any updates to documents in the index (default false)", enum: BOOLEAN_ENUM },
  { key: "index.derived_source.enabled", kind: "final", hint: "Generate _source dynamically instead of storing it, to save space (default false)", enum: BOOLEAN_ENUM },
  { key: "index.soft_deletes.enabled", kind: "final", hint: "Mark deleted docs as deleted rather than removing them immediately (default true)", enum: BOOLEAN_ENUM },
  { key: "index.replication.type", kind: "final", hint: "DOCUMENT (default) or SEGMENT replication strategy", enum: ["DOCUMENT", "SEGMENT"] },

  // Dynamic
  { key: "index.codec.qatmode", kind: "dynamic", hint: "Hardware acceleration mode for qat_* codecs (default auto): auto, hardware", enum: ["auto", "hardware"] },
  { key: "index.hidden", kind: "dynamic", hint: "Hide from wildcard-matched queries and listings (default false)", enum: BOOLEAN_ENUM },
  { key: "index.soft_deletes.retention_lease.period", kind: "dynamic", hint: "How long to retain a shard's operation history (default 12h)" },
  { key: "index.bulk.adaptive_shard_selection.enabled", kind: "dynamic", hint: "Pick a single shard for append-only bulk indexing (default false)", enum: BOOLEAN_ENUM },
  { key: "index.number_of_replicas", kind: "dynamic", hint: "Replica shards per primary (defaults to cluster.default_number_of_replicas, 1)" },
  { key: "index.number_of_search_replicas", kind: "dynamic", hint: "Search replica shards per primary (default 0)" },
  { key: "index.auto_expand_replicas", kind: "dynamic", hint: "Auto-scale replica count with data node count, e.g. 0-2 or 0-all (disabled by default)" },
  { key: "index.auto_expand_search_replicas", kind: "dynamic", hint: "Auto-scale search replica count with available search nodes (disabled by default)" },
  { key: "index.blocks.write", kind: "dynamic", hint: "Block all write requests, making the index read-only (default false)", enum: BOOLEAN_ENUM },
  { key: "index.search.idle.after", kind: "dynamic", hint: "Idle time before a shard with no search traffic goes idle (default 30s)" },
  { key: "index.search.default_pipeline", kind: "dynamic", hint: "Search pipeline used when none is set on the request; _none disables" },
  { key: "index.refresh_interval", kind: "dynamic", hint: "How often new writes become searchable (default 1s); -1 disables" },
  { key: "index.max_result_window", kind: "dynamic", hint: "Max from+size for a search of the index (default 10000)" },
  { key: "index.max_inner_result_window", kind: "dynamic", hint: "Max from+size for nested/top hits in an aggregation (default 100)" },
  { key: "index.max_rescore_window", kind: "dynamic", hint: "Max window_size for rescore requests (defaults to max_inner_result_window, 10000)" },
  { key: "index.max_docvalue_fields_search", kind: "dynamic", hint: "Max docvalue_fields allowed in a query (default 100)" },
  { key: "index.max_script_fields", kind: "dynamic", hint: "Max script_fields allowed in a query (default 32)" },
  { key: "index.max_ngram_diff", kind: "dynamic", hint: "Max min_gram/max_gram spread for ngram tokenizers (default 1)" },
  { key: "index.max_shingle_diff", kind: "dynamic", hint: "Max shingle size spread for the shingle token filter (default 3)" },
  { key: "index.max_refresh_listeners", kind: "dynamic", hint: "Max refresh listeners allowed per shard" },
  { key: "index.analyze.max_token_count", kind: "dynamic", hint: "Max tokens returned from the _analyze API (default 10000)" },
  { key: "index.highlight.max_analyzed_offset", kind: "dynamic", hint: "Max characters a highlight request can analyze (default 1000000)" },
  { key: "index.max_terms_count", kind: "dynamic", hint: "Max terms a terms query can accept (default 65536)" },
  { key: "index.max_regex_length", kind: "dynamic", hint: "Max character length of regex in a regexp query (default 1000)" },
  { key: "index.query.default_field", kind: "dynamic", hint: "Field(s) queried when a query specifies none" },
  { key: "index.query.max_nested_depth", kind: "dynamic", hint: "Max nesting levels for nested queries (default 20, minimum 1)" },
  { key: "index.requests.cache.enable", kind: "dynamic", hint: "Enable/disable the index request cache (default true)", enum: BOOLEAN_ENUM },
  { key: "index.routing.allocation.enable", kind: "dynamic", hint: "Shard allocation for this index (default all): all, primaries, new_primaries, none", enum: ["all", "primaries", "new_primaries", "none"] },
  { key: "index.unassigned.node_left.delayed_timeout", kind: "dynamic", hint: "Delay before reallocating a replica after its node left the cluster (default 1m)" },
  { key: "index.priority", kind: "dynamic", hint: "Recovery order after a restart - higher goes first (default 1)" },
  { key: "index.routing.rebalance.enable", kind: "dynamic", hint: "Shard rebalancing for this index (default all): all, primaries, replicas, none", enum: ["all", "primaries", "replicas", "none"] },
  { key: "index.gc_deletes", kind: "dynamic", hint: "How long to retain a deleted document's version number (default 60s)" },
  { key: "index.optimize_doc_id_lookup.fuzzy_set.enabled", kind: "dynamic", hint: "Use a Bloom filter to speed up document ID lookups (default false)", enum: BOOLEAN_ENUM },
  { key: "index.optimize_doc_id_lookup.fuzzy_set.false_positive_probability", kind: "dynamic", hint: "False-positive rate for the ID-lookup Bloom filter, 0.01-0.50 (default 0.20)" },
  { key: "index.routing.allocation.total_shards_per_node", kind: "dynamic", hint: "Cap on this index's primary+replica shards per node (default -1 = unlimited)" },
  { key: "index.routing.allocation.total_primary_shards_per_node", kind: "dynamic", hint: "Cap on this index's primary shards per node, remote-backed clusters only (default -1 = unlimited)" },
  { key: "index.derived_source.translog.enabled", kind: "dynamic", hint: "Read documents from the translog when derived source is enabled (defaults to index.derived_source.enabled)", enum: BOOLEAN_ENUM },
  { key: "index.flush_after_merge", kind: "dynamic", hint: "Size after which to flush following a merge (default 512MB)" },
  { key: "index.max_slices_per_pit", kind: "dynamic", hint: "Max slices per point-in-time search (default 1024)" },
  { key: "index.unreferenced_file_cleanup.enabled", kind: "dynamic", hint: "Clean up index files no longer referenced (default true)", enum: BOOLEAN_ENUM },
  { key: "index.warmer.enabled", kind: "dynamic", hint: "Enable index warmer functionality (default true)", enum: BOOLEAN_ENUM },
  { key: "index.allocation.max_retries", kind: "dynamic", hint: "Max allocation retries before giving up, 0+ (default 5)" },
  { key: "index.max_adjacency_matrix_filters", kind: "dynamic", hint: "Max adjacency matrix filters in aggregations, 2+ (default 100)" },
  { key: "index.max_slices_per_scroll", kind: "dynamic", hint: "Max slices per scroll request, 1+ (default 1024)" },
  { key: "index.optimize_auto_generated_id", kind: "dynamic", hint: "Optimize indexing for auto-generated document IDs (default true)", enum: BOOLEAN_ENUM },
  { key: "index.translog.generation_threshold_size", kind: "dynamic", hint: "Size that triggers a new translog generation, 64KB+ (default 64MB)" },
  { key: "index.translog.durability", kind: "dynamic", hint: "request (fsync every write, default) or async (fsync on sync_interval)", enum: ["request", "async"] },
  { key: "index.translog.sync_interval", kind: "dynamic", hint: "fsync frequency under async durability, 100ms+ (default 5s)" },
  { key: "index.translog.flush_threshold_size", kind: "dynamic", hint: "Uncommitted translog size that triggers a flush, 56b+ (default 512mb)" },
  { key: "index.translog.retention.age", kind: "dynamic", hint: "Max translog age retained for peer recovery, soft-deletes-disabled indices only (default -1 = disabled)" },
  { key: "index.translog.retention.size", kind: "dynamic", hint: "Max translog size retained for peer recovery (default -1 = disabled)" },
  { key: "index.soft_deletes.retention.operations", kind: "dynamic", hint: "Max soft-deleted operations retained (default 0 = unlimited)" },
  { key: "index.remote_store.translog.keep_extra_gen", kind: "dynamic", hint: "Extra translog generations kept in the remote store beyond what recovery needs (default 0)" },
  { key: "index.remote_store.translog.buffer_interval", kind: "dynamic", hint: "Buffering interval before uploading translog data to the remote store (inherits the cluster setting)" },
  { key: "index.blocks.read_only", kind: "dynamic", hint: "Block all writes, making the index read-only; reads still work (default false)", enum: BOOLEAN_ENUM },
  { key: "index.routing.allocation.require.temp", kind: "dynamic", hint: "Require shards on nodes with a matching temperature attribute (hot/warm/cold); unset = any node" },
  { key: "index.periodic_flush_interval", kind: "dynamic", hint: "Periodic flush interval (default -1 = disabled; 10m for pull-based ingestion indexes)" },

  // Merge policy (tiered)
  { key: "index.merge.policy.max_merge_at_once", kind: "dynamic", hint: "Max segments merged at once, 2+ (default 30)" },
  { key: "index.merge.policy.segments_per_tier", kind: "dynamic", hint: "Allowed segments per tier, 2.0+ (default 10.0)" },
  { key: "index.merge.policy.floor_segment", kind: "dynamic", hint: "Smallest segment size the merge policy distinguishes (default 16mb)" },
  { key: "index.merge.policy.max_merged_segment", kind: "dynamic", hint: "Max size of a segment produced by a background merge (default 5gb)" },
  { key: "index.merge.policy.deletes_pct_allowed", kind: "dynamic", hint: "Deleted-doc percentage before merging reclaims the space, 5.0-50.0 (default 20.0)" },
  { key: "index.merge.policy.expunge_deletes_allowed", kind: "dynamic", hint: "Deleted-doc percentage a segment needs before only_expunge_deletes rewrites it, 0.0-100.0 (default 10.0)" },

  // Merge scheduler
  { key: "index.merge.scheduler.max_thread_count", kind: "dynamic", hint: "Max threads merging at once per shard (default max(1, min(4, node.processors/2)))" },
  { key: "index.merge.scheduler.auto_throttle", kind: "dynamic", hint: "Auto-throttle merges to avoid overwhelming the system (default true)", enum: BOOLEAN_ENUM },
  { key: "index.merge_on_flush.enabled", kind: "dynamic", hint: "Reduce segment count by merging on flush (default true)", enum: BOOLEAN_ENUM },
  { key: "index.merge_on_flush.max_full_flush_merge_wait_time", kind: "dynamic", hint: "Wait time for merges when merge_on_flush is enabled (default 10s)" },
  { key: "index.merge_on_flush.policy", kind: "dynamic", hint: "Merge policy used when merge_on_flush is enabled (default default)", enum: ["tiered", "log_byte_size", "default"] },
];
