import type { ToolSetName } from '../tools/tool-set.types';
import type { MarketplaceToolsDeps } from '../tools/marketplace.tools';
import type { ModerationToolsDeps } from '../tools/moderation.tools';
import type { CreatorCopilotToolsDeps } from '../tools/creator-copilot.tools';
import type { TradingToolsDeps } from '../tools/trading.tools';
import type { EvalScenario } from './types';

export const EVAL_USER_ID = 'eval-user-0000';

const emptyPage = { data: [], total: 0, page: 1, limit: 20 };

/**
 * Read-only stub services for the marketplace-assistant tool set. The
 * returned data doesn't need to be realistic — resolveToolSet only needs
 * something shaped enough to satisfy each tool's `run()` without throwing,
 * since scoring looks at *which tool was called with what input*, not at
 * the tool's return value.
 */
function marketplaceDeps(): MarketplaceToolsDeps {
  return {
    nftService: {
      findAll: () => Promise.resolve(emptyPage),
      findById: () => Promise.resolve(null),
    } as never,
    listingService: {
      findAll: () => Promise.resolve(emptyPage),
      findOne: () => Promise.resolve(null),
    } as never,
    collectionService: {
      findAll: () => Promise.resolve(emptyPage),
      findById: () => Promise.resolve(null),
      getStats: () => Promise.resolve({}),
      getTopCollections: () => Promise.resolve([]),
    } as never,
    orderService: {
      findAllForUser: () => Promise.resolve(emptyPage),
      findOneForUser: () => Promise.resolve(null),
    } as never,
    auctionService: {
      findAll: () => Promise.resolve([]),
      findOne: () => Promise.resolve(null),
      getBids: () => Promise.resolve({ items: [] }),
    } as never,
    userId: EVAL_USER_ID,
  };
}

function moderationDeps(scenario: EvalScenario): ModerationToolsDeps {
  if (!scenario.entity) {
    throw new Error(
      `Moderation scenario "${scenario.id}" is missing its "entity" field.`,
    );
  }
  return {
    contentFlagService: {
      createFlag: (input: unknown) =>
        Promise.resolve({
          id: 'eval-flag',
          status: 'pending',
          ...(input as Record<string, unknown>),
        }),
    } as never,
    expectedEntity: {
      entityType: scenario.entity.kind,
      entityId: scenario.entity.entityId,
    },
  };
}

function creatorCopilotDeps(scenario: EvalScenario): CreatorCopilotToolsDeps {
  if (!scenario.expectedNftId) {
    throw new Error(
      `creator-copilot scenario "${scenario.id}" is missing "expectedNftId".`,
    );
  }
  return { expectedNftId: scenario.expectedNftId };
}

function tradingDeps(): TradingToolsDeps {
  return { userId: EVAL_USER_ID };
}

export function buildFixtureDeps(
  toolSet: ToolSetName,
  scenario: EvalScenario,
):
  | MarketplaceToolsDeps
  | ModerationToolsDeps
  | CreatorCopilotToolsDeps
  | TradingToolsDeps {
  switch (toolSet) {
    case 'marketplace-assistant':
      return marketplaceDeps();
    case 'moderation':
      return moderationDeps(scenario);
    case 'creator-copilot':
      return creatorCopilotDeps(scenario);
    case 'trading':
      return tradingDeps();
  }
}
