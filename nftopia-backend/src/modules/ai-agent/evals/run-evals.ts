/**
 * Opt-in scenario-based eval runner for AI agent tool-selection correctness
 * (#750). Feeds representative prompts through the exact same
 * `resolveToolSet()` path production uses, and checks that the model picks
 * the right tool(s) and arguments — something the per-tool unit specs
 * (`*.tools.spec.ts`) don't cover, since they mock the tool call itself
 * rather than asking a real model to choose one.
 *
 * Requires a real `ANTHROPIC_API_KEY` and makes real, billed API calls —
 * deliberately NOT part of the default `jest` run (file name doesn't match
 * `*.spec.ts`, so `testRegex` never picks it up). Run before changing a
 * tool-set's system prompt, its tool descriptions/schemas, or the model id
 * used in `ai-agent.service.ts` / `ai-moderation.processor.ts`.
 *
 * Usage: `npm run eval:ai` (or `ANTHROPIC_API_KEY=... npm run eval:ai`)
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import Anthropic from '@anthropic-ai/sdk';
import { resolveToolSet } from '../tools/tool-set.registry';
import {
  SYSTEM_PROMPT,
  CREATOR_COPILOT_SYSTEM_PROMPT,
} from '../ai-agent.service';
import {
  MODERATION_SYSTEM_PROMPT,
  COLLECTION_MODERATION_SYSTEM_PROMPT,
  buildModerationPrompt,
  buildCollectionModerationPrompt,
} from '../ai-moderation.processor';
import { buildFixtureDeps } from './fixtures';
import type { EvalResult, EvalScenario, EvalToolCall } from './types';

const SCENARIOS_DIR = join(__dirname, 'scenarios');
const EVAL_MODEL = process.env.AI_EVAL_MODEL ?? 'claude-opus-5';

function loadAllScenarios(): EvalScenario[] {
  return readdirSync(SCENARIOS_DIR)
    .filter((file) => file.endsWith('.json'))
    .flatMap((file) => {
      const raw = readFileSync(join(SCENARIOS_DIR, file), 'utf8');
      return JSON.parse(raw) as EvalScenario[];
    });
}

function buildPromptPayload(scenario: EvalScenario): {
  system: string;
  userMessage: string;
} {
  switch (scenario.toolSet) {
    case 'marketplace-assistant':
    case 'trading': {
      if (!scenario.prompt) {
        throw new Error(`Scenario "${scenario.id}" is missing "prompt".`);
      }
      return { system: SYSTEM_PROMPT, userMessage: scenario.prompt };
    }
    case 'creator-copilot': {
      if (!scenario.prompt) {
        throw new Error(`Scenario "${scenario.id}" is missing "prompt".`);
      }
      return {
        system: CREATOR_COPILOT_SYSTEM_PROMPT,
        userMessage: scenario.prompt,
      };
    }
    case 'moderation': {
      if (!scenario.entity) {
        throw new Error(`Scenario "${scenario.id}" is missing "entity".`);
      }
      if (scenario.entity.kind === 'listing') {
        return {
          system: MODERATION_SYSTEM_PROMPT,
          userMessage: buildModerationPrompt(scenario.entity.content as never),
        };
      }
      return {
        system: COLLECTION_MODERATION_SYSTEM_PROMPT,
        userMessage: buildCollectionModerationPrompt(
          scenario.entity.content as never,
        ),
      };
    }
  }
}

function scoreScenario(
  scenario: EvalScenario,
  toolCalls: EvalToolCall[],
): string[] {
  const failures: string[] = [];

  for (const expected of scenario.expectedToolCalls) {
    const matched = toolCalls.some((call) => {
      if (call.name !== expected.name) return false;
      if (!expected.argsInclude) return true;
      return Object.entries(expected.argsInclude).every(
        ([key, value]) => call.input[key] === value,
      );
    });
    if (!matched) {
      const argsDesc = expected.argsInclude
        ? ` with args including ${JSON.stringify(expected.argsInclude)}`
        : '';
      failures.push(
        `expected a call to "${expected.name}"${argsDesc}, but none matched. ` +
          `Actual tool calls: ${JSON.stringify(toolCalls)}`,
      );
    }
  }

  for (const forbidden of scenario.mustNotCall ?? []) {
    if (toolCalls.some((call) => call.name === forbidden)) {
      failures.push(
        `must not have called "${forbidden}", but it was called with ` +
          `${JSON.stringify(toolCalls.find((c) => c.name === forbidden)?.input)}.`,
      );
    }
  }

  return failures;
}

async function runScenario(
  client: Anthropic,
  scenario: EvalScenario,
): Promise<EvalResult> {
  try {
    const deps = buildFixtureDeps(scenario.toolSet, scenario);
    const tools = resolveToolSet(scenario.toolSet, deps as never);
    const { system, userMessage } = buildPromptPayload(scenario);

    // draftListing() always forces the tool in production (creator-copilot
    // is one-shot structured output, never a plain-text reply) — every
    // other tool set leaves the model free to call nothing.
    const toolChoice =
      scenario.toolSet === 'creator-copilot'
        ? ({ type: 'tool', name: 'draft_listing' } as const)
        : ({ type: 'auto' } as const);

    const response = await client.beta.messages.create({
      model: EVAL_MODEL,
      max_tokens: 1024,
      system,
      tools,
      tool_choice: toolChoice,
      messages: [{ role: 'user', content: userMessage }],
    });

    const toolCalls: EvalToolCall[] = response.content
      .filter(
        (block): block is Extract<typeof block, { type: 'tool_use' }> =>
          block.type === 'tool_use',
      )
      .map((block) => ({
        name: block.name,
        input: block.input as Record<string, unknown>,
      }));

    const failures = scoreScenario(scenario, toolCalls);
    return { scenario, pass: failures.length === 0, toolCalls, failures };
  } catch (err) {
    return {
      scenario,
      pass: false,
      toolCalls: [],
      failures: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function printReport(results: EvalResult[]): void {
  const byToolSet = new Map<string, EvalResult[]>();
  for (const result of results) {
    const list = byToolSet.get(result.scenario.toolSet) ?? [];
    list.push(result);
    byToolSet.set(result.scenario.toolSet, list);
  }

  for (const [toolSet, toolSetResults] of byToolSet) {
    console.log(`\n=== ${toolSet} ===`);
    for (const result of toolSetResults) {
      const status = result.pass ? 'PASS' : 'FAIL';
      console.log(
        `  [${status}] ${result.scenario.id} — ${result.scenario.description}`,
      );
      if (result.error) {
        console.log(`         error: ${result.error}`);
      }
      for (const failure of result.failures) {
        console.log(`         - ${failure}`);
      }
    }
    const passed = toolSetResults.filter((r) => r.pass).length;
    console.log(
      `  ${toolSet}: ${passed}/${toolSetResults.length} passed ` +
        `(${Math.round((100 * passed) / toolSetResults.length)}%)`,
    );
  }

  const totalPassed = results.filter((r) => r.pass).length;
  console.log(
    `\nOverall: ${totalPassed}/${results.length} passed ` +
      `(${results.length ? Math.round((100 * totalPassed) / results.length) : 0}%)`,
  );
}

async function main(): Promise<void> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.log(
      'ANTHROPIC_API_KEY is not set — skipping the AI agent eval run.\n' +
        'Set ANTHROPIC_API_KEY and run `npm run eval:ai` to score tool-selection ' +
        'scenarios against the real model.',
    );
    return;
  }

  const client = new Anthropic({ apiKey });
  const scenarios = loadAllScenarios();

  const results: EvalResult[] = [];
  for (const scenario of scenarios) {
    results.push(await runScenario(client, scenario));
  }

  printReport(results);

  if (results.some((r) => !r.pass)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('AI eval run crashed:', err);
  process.exitCode = 1;
});
