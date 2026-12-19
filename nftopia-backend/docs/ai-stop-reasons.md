# AI stop-reason handling (#819)

Anthropic messages end with a `stop_reason`. Two values are **not** successful
replies and previously fell through as normal/empty/clean results:

- `refusal` — the model or a streaming classifier declined the request. The
  accompanying `stop_details` (`type: 'refusal'`) carries `category`
  (`cyber`, `bio`, `frontier_llm`, `reasoning_extraction`, `general_harms`)
  and an optional `explanation`.
- `max_tokens` — the answer was cut off at the token limit.

`src/modules/ai-agent/ai-stop-reason.ts` centralises classification
(`assessStopReason`), user-facing copy, structured `422` exceptions and the
`model_refused` content-flag reason so every path behaves consistently.

## Chat (`POST /ai/chat`)

- **Refusal**: returns `{ reply: AI_REFUSAL_USER_MESSAGE, sessionId }` — a
  clear user-facing message — and does **not** call
  `ChatSessionService.appendExchange`. The empty/partial assistant text never
  enters the session history. Usage is still recorded because the call was
  billed.
- **`max_tokens`**: the reply is returned with `AI_TRUNCATION_NOTICE` appended
  (or `AI_TRUNCATION_MESSAGE` alone when there is no text), so a partial
  answer is never presented as complete. The stored exchange contains the
  same visible notice.

## Streaming (`POST /ai/chat/stream`)

- **Refusal**: the generation stops immediately (no further tool-runner
  iterations and no `done` event). It emits:

  ```json
  { "type": "refusal", "data": { "code": "AI_MODEL_REFUSED", "message": "…", "category": "general_harms", "sessionId": "…" } }
  ```

  followed by the terminal SSE `error` event carrying the same user-facing
  message. The exchange is not persisted. Resuming the stream replays the
  same refusal/error sequence.
- **`max_tokens`**: a `text` delta with the truncation notice is emitted and
  the `done` event's `reply` (and the persisted exchange) includes it.

## Creator co-pilot (`draftListing`)

- **Refusal**: throws `422` with body
  `{ statusCode: 422, code: 'AI_MODEL_REFUSED', message, category }`. No
  draft is returned and no listing is created.
- **`max_tokens`**: throws `422` with
  `{ statusCode: 422, code: 'AI_RESPONSE_TRUNCATED', message }` instead of
  parsing a possibly-cut-off `draft_listing` tool input.

Both `422` exception types pass through `mapAnthropicError` unchanged.

## Moderation (`AiModerationProcessor`)

- **Refusal**: treated as needing human review. A `content_flags` row is
  created for the listing with a `reason` beginning `model_refused:` (severity
  `high`, confidence `0`) and the job's outcome is counted as the distinct
  `refused` value of `ai_moderation_jobs_processed_total`. It is never counted
  as `clean`. On-chain-only listings (non-UUID id) cannot have a flag row; the
  refusal is still logged and counted as `refused`.
- **`max_tokens`** (with no `flag_content` tool call): no verdict was
  produced, so the job records `error` and is re-thrown for Bull to retry.
  Exhausted retries already route to human review via `onFailed` (#748) —
  truncated moderation is never auto-cleared.

## Tests

`ai-stop-reason.spec.ts` covers classification and exception/flag-reason
builders. `ai-agent.service.spec.ts`, `ai-agent.service.stream.spec.ts` and
`ai-moderation.processor.spec.ts` cover mocked `refusal` and `max_tokens`
responses on every path.
