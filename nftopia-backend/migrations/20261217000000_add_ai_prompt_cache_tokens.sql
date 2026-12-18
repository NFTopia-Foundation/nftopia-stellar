-- Prompt caching accounting (#818): Anthropic reports cache writes/reads
-- separately from regular input tokens. Default existing rows to zero so old
-- records keep their historical cost/total semantics.
ALTER TABLE ai_usage_records
  ADD COLUMN IF NOT EXISTS cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_read_input_tokens INTEGER NOT NULL DEFAULT 0;
