import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectQueue, Process, Processor, OnQueueFailed } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import type { Job, Queue } from 'bull';
import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages';
import { ConfigService } from '@nestjs/config';
import { AiUsageService } from './ai-usage.service';
import { StellarNft } from '../../nft/entities/stellar-nft.entity';
import { Nft } from '../nft/entities/nft.entity';
import { Collection } from '../collection/entities/collection.entity';
import { ContentFlagService } from './content-flag.service';
import { ModerationAlertService } from './moderation-alert.service';
import {
  PrometheusService,
  type AiModerationOutcome,
} from '../../common/metrics/prometheus';
import { resolveToolSet } from './tools/tool-set.registry';
import { DEFAULT_MODERATION_CONFIDENCE_THRESHOLD } from './tools/moderation.tools';
import { assessStopReason, buildModelRefusalReason } from './ai-stop-reason';
import {
  AI_MODERATION_QUEUE_NAME,
  MODERATE_COLLECTION_JOB,
  MODERATE_LISTING_JOB,
  MODERATE_NFT_JOB,
  type CollectionModerationJobData,
  type ListingModerationJobData,
  type NftModerationJobData,
} from './listeners/ai-moderation.types';
import type { ToolLogger } from './tools/tool-set.types';
import { createHash } from 'node:crypto';

export const MODERATION_SYSTEM_PROMPT = `You are the NFTopia content moderation agent. Given an NFT \
listing's name, description, and attributes, decide whether it violates platform policy: \
prohibited or illegal content described in the text, scam or fraud indicators (e.g. \
impersonation, fake giveaways, phishing links), or claimed intellectual property infringement. \
Call flag_content ONLY when you find a genuine, describable violation in the given content — \
never flag content merely for being low-effort, unoriginal, or because you're uncertain. If you \
find no violation, reply with a brief plain-text note and do NOT call any tool. Base your \
decision only on the data given — never invent details not present in the listing.`;

interface ModeratableNftContent {
  name: string | null;
  description: string | null;
  attributes: unknown;
}

export function buildModerationPrompt(content: ModeratableNftContent): string {
  return `Review this NFT listing for policy violations:\n${JSON.stringify(content, null, 2)}`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

export function hashModeratedNftContent(
  content: ModeratableNftContent,
): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(content)))
    .digest('hex');
}

export const COLLECTION_MODERATION_SYSTEM_PROMPT = `You are the NFTopia content moderation agent. Given an NFT \
collection's name, symbol, description, and image URLs, decide whether it violates platform policy: \
prohibited or illegal content described in the text, scam or fraud indicators (e.g. \
impersonation of another collection or brand, fake giveaways, phishing links), or claimed \
intellectual property infringement. Call flag_content ONLY when you find a genuine, describable \
violation in the given content — never flag content merely for being low-effort, unoriginal, or \
because you're uncertain. If you find no violation, reply with a brief plain-text note and do NOT \
call any tool. Base your decision only on the data given — never invent details not present in \
the collection. Image URLs are given as text only; judge them by the URL itself, not by imagined \
image contents.`;

interface ModeratableCollectionContent {
  name: string;
  symbol: string;
  description: string | null;
  imageUrl: string;
  bannerImageUrl: string | null;
}

export function buildCollectionModerationPrompt(
  content: ModeratableCollectionContent,
): string {
  return `Review this NFT collection for policy violations:\n${JSON.stringify(content, null, 2)}`;
}

/**
 * Consumes the `ai-moderation` Bull queue ListingCreatedListener enqueues
 * onto (#527). Resolves the 'moderation' tool set per job and makes a
 * single non-agentic call to Anthropic with `flag_content` available but
 * not forced — unlike AiAgentService.draftListing's forced tool_choice,
 * moderation must be free to conclude "no violation" and call nothing.
 */
const QUEUE_METRICS_REFRESH_INTERVAL_MS = 15_000;

@Injectable()
@Processor(AI_MODERATION_QUEUE_NAME)
export class AiModerationProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiModerationProcessor.name);
  private readonly client = new Anthropic();
  private queueMetricsTimer?: NodeJS.Timeout;

  constructor(
    @InjectRepository(StellarNft)
    private readonly stellarNftRepo: Repository<StellarNft>,
    private readonly contentFlagService: ContentFlagService,
    private readonly prometheusService: PrometheusService,
    private readonly moderationAlertService: ModerationAlertService,
    private readonly aiUsageService: AiUsageService,
    private readonly configService: ConfigService,
    @InjectRepository(Collection)
    private readonly collectionRepo: Repository<Collection>,
    @Optional()
    @InjectQueue(AI_MODERATION_QUEUE_NAME)
    private readonly moderationQueue?: Queue,
    @Optional()
    @InjectRepository(Nft)
    private readonly nftRepo?: Repository<Nft>,
  ) {}

  onModuleInit(): void {
    if (!this.moderationQueue) {
      return;
    }
    void this.refreshQueueDepth();
    this.queueMetricsTimer = setInterval(() => {
      void this.refreshQueueDepth();
    }, QUEUE_METRICS_REFRESH_INTERVAL_MS);
    this.queueMetricsTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.queueMetricsTimer) {
      clearInterval(this.queueMetricsTimer);
      this.queueMetricsTimer = undefined;
    }
  }

  /**
   * Refreshes the `ai_moderation_queue_jobs` Prometheus gauge from Bull's
   * `getJobCounts()`. Best-effort so transient Redis issues never disrupt
   * queue processing or `/metrics` scrapes.
   */
  async refreshQueueDepth(): Promise<void> {
    if (!this.moderationQueue) {
      return;
    }
    try {
      const counts = await this.moderationQueue.getJobCounts();
      this.prometheusService.setAiModerationQueueJobs({
        waiting: counts.waiting,
        active: counts.active,
        delayed: counts.delayed,
        failed: counts.failed,
      });
    } catch (error) {
      this.logger.warn(
        `Failed to refresh ai-moderation queue depth metrics: ${(error as Error).message}`,
      );
    }
  }

  private elapsedSeconds(startNs: bigint): number {
    return Number(process.hrtime.bigint() - startNs) / 1e9;
  }

  private observeJobWait(job: Job): void {
    if (typeof job.timestamp !== 'number' || !Number.isFinite(job.timestamp)) {
      return;
    }
    const processedAtMs =
      typeof job.processedOn === 'number' && Number.isFinite(job.processedOn)
        ? job.processedOn
        : Date.now();
    this.prometheusService.observeAiModerationJobWait(
      Math.max(0, (processedAtMs - job.timestamp) / 1000),
    );
  }

  /**
   * Minimum model confidence (#642) for a moderation result to actually
   * become a reviewable flag. Configurable via
   * AI_MODERATION_CONFIDENCE_THRESHOLD without a code change; also read by
   * getModerationConfig() below for the admin-visible surface.
   */
  getConfidenceThreshold(): number {
    const configured = Number(
      this.configService.get<number | string>(
        'AI_MODERATION_CONFIDENCE_THRESHOLD',
      ),
    );
    return Number.isFinite(configured) && configured >= 0 && configured <= 1
      ? configured
      : DEFAULT_MODERATION_CONFIDENCE_THRESHOLD;
  }

  /**
   * Structured, DB-free logging for individual tool calls — deliberately
   * NOT persisted to ai_tool_call_logs like AiAgentService.getToolLogger:
   * that table's session_id is a required foreign key into chat_sessions,
   * and a moderation job has no chat session to attach to.
   */
  private readonly toolLogger: ToolLogger = (
    toolName,
    _args,
    resultSummary,
    durationMs,
  ) => {
    this.logger.log(
      `tool=${toolName} durationMs=${durationMs} result=${resultSummary}`,
    );
  };

  @Process(MODERATE_LISTING_JOB)
  async handleModerateListing(
    job: Job<ListingModerationJobData>,
  ): Promise<void> {
    const startNs = process.hrtime.bigint();
    let outcome: AiModerationOutcome = 'error';
    this.observeJobWait(job);

    const { listingId, nftContractId, nftTokenId } = job.data;
    const attempt = job.attemptsMade + 1;
    const maxAttempts =
      typeof job.opts.attempts === 'number' ? job.opts.attempts : 1;

    this.logger.log(
      `Processing moderation job for listing=${listingId} nft=${nftContractId}/${nftTokenId} ` +
        `(attempt ${attempt}/${maxAttempts})`,
    );

    try {
      // Idempotency guard (#527): skip a redelivered job whose listing has
      // already been flagged, before spending an Anthropic call on it.
      const existingFlag = await this.contentFlagService.findExistingFlag(
        'listing',
        listingId,
      );
      if (existingFlag) {
        this.logger.log(
          `Listing ${listingId} already has flag ${existingFlag.id} — skipping duplicate moderation.`,
        );
        outcome = 'skipped';
        this.prometheusService.incrementAiModerationJobProcessed('skipped');
        return;
      }

      const nft = await this.stellarNftRepo.findOne({
        where: { contractId: nftContractId, tokenId: nftTokenId },
        relations: ['metadata'],
      });
      if (!nft) {
        this.logger.warn(
          `Listing ${listingId}: NFT ${nftContractId}/${nftTokenId} not found — nothing to moderate.`,
        );
        outcome = 'skipped';
        this.prometheusService.incrementAiModerationJobProcessed('skipped');
        return;
      }

      outcome = await this.runModeration({
        entityType: 'listing',
        entityId: listingId,
        systemPrompt: MODERATION_SYSTEM_PROMPT,
        prompt: buildModerationPrompt({
          name: nft.metadata?.name ?? null,
          description: nft.metadata?.description ?? null,
          attributes: nft.metadata?.attributes ?? null,
        }),
        attempt,
        maxAttempts,
      });
    } finally {
      this.prometheusService.observeAiModerationJobDuration(
        outcome,
        this.elapsedSeconds(startNs),
      );
    }
  }

  @Process(MODERATE_NFT_JOB)
  async handleModerateNft(job: Job<NftModerationJobData>): Promise<void> {
    const startNs = process.hrtime.bigint();
    let outcome: AiModerationOutcome = 'error';
    this.observeJobWait(job);
    const { nftId } = job.data;
    const attempt = job.attemptsMade + 1;
    const maxAttempts =
      typeof job.opts.attempts === 'number' ? job.opts.attempts : 1;

    try {
      if (!this.nftRepo) {
        throw new Error('NFT repository is not configured for moderation');
      }
      const nft = await this.nftRepo.findOne({
        where: { id: nftId },
        relations: ['attributes'],
      });
      if (!nft) {
        this.logger.warn(`NFT ${nftId} not found — nothing to moderate.`);
        outcome = 'skipped';
        this.prometheusService.incrementAiModerationJobProcessed('skipped');
        return;
      }

      const content: ModeratableNftContent = {
        name: nft.name,
        description: nft.description ?? null,
        attributes: nft.attributes ?? null,
      };
      const contentHash = hashModeratedNftContent(content);
      const existingFlag = await this.contentFlagService.findExistingFlag(
        'nft',
        nft.id,
        contentHash,
      );
      if (existingFlag) {
        outcome = 'skipped';
        this.prometheusService.incrementAiModerationJobProcessed('skipped');
        return;
      }

      outcome = await this.runModeration({
        entityType: 'nft',
        entityId: nft.id,
        contentHash,
        systemPrompt: MODERATION_SYSTEM_PROMPT,
        prompt: buildModerationPrompt(content),
        attempt,
        maxAttempts,
      });
    } finally {
      this.prometheusService.observeAiModerationJobDuration(
        outcome,
        this.elapsedSeconds(startNs),
      );
    }
  }

  @Process(MODERATE_COLLECTION_JOB)
  async handleModerateCollection(
    job: Job<CollectionModerationJobData>,
  ): Promise<void> {
    const startNs = process.hrtime.bigint();
    let outcome: AiModerationOutcome = 'error';
    this.observeJobWait(job);

    const { collectionId } = job.data;
    const attempt = job.attemptsMade + 1;
    const maxAttempts =
      typeof job.opts.attempts === 'number' ? job.opts.attempts : 1;

    this.logger.log(
      `Processing moderation job for collection=${collectionId} ` +
        `(attempt ${attempt}/${maxAttempts})`,
    );

    try {
      // Idempotency guard (#821, mirroring listings): skip a redelivered
      // job whose collection has already been flagged, before spending an
      // Anthropic call on it.
      const existingFlag = await this.contentFlagService.findExistingFlag(
        'collection',
        collectionId,
      );
      if (existingFlag) {
        this.logger.log(
          `Collection ${collectionId} already has flag ${existingFlag.id} — skipping duplicate moderation.`,
        );
        outcome = 'skipped';
        this.prometheusService.incrementAiModerationJobProcessed('skipped');
        return;
      }

      // Re-read the row at job time so the latest name/description/images
      // are moderated, not a snapshot from when the event fired.
      const collection = await this.collectionRepo.findOne({
        where: { id: collectionId },
      });
      if (!collection) {
        this.logger.warn(
          `Collection ${collectionId} not found — nothing to moderate.`,
        );
        outcome = 'skipped';
        this.prometheusService.incrementAiModerationJobProcessed('skipped');
        return;
      }

      outcome = await this.runModeration({
        entityType: 'collection',
        entityId: collectionId,
        systemPrompt: COLLECTION_MODERATION_SYSTEM_PROMPT,
        prompt: buildCollectionModerationPrompt({
          name: collection.name,
          symbol: collection.symbol,
          description: collection.description ?? null,
          imageUrl: collection.imageUrl,
          bannerImageUrl: collection.bannerImageUrl ?? null,
        }),
        attempt,
        maxAttempts,
      });
    } finally {
      this.prometheusService.observeAiModerationJobDuration(
        outcome,
        this.elapsedSeconds(startNs),
      );
    }
  }

  /**
   * Shared moderation core for listings and collections (#821): resolves
   * the 'moderation' tool set scoped to the entity under review, makes
   * one non-forced Anthropic call, and persists a flag only when the
   * agent calls flag_content at/above the confidence threshold.
   */
  private async runModeration(args: {
    entityType: 'listing' | 'collection' | 'nft';
    entityId: string;
    contentHash?: string;
    systemPrompt: string;
    prompt: string;
    attempt: number;
    maxAttempts: number;
  }): Promise<AiModerationOutcome> {
    const { entityType, entityId, systemPrompt, prompt, attempt, maxAttempts } =
      args;
    const label =
      entityType === 'listing'
        ? 'Listing'
        : entityType === 'nft'
          ? 'NFT'
          : 'Collection';

    const tools = resolveToolSet('moderation', {
      contentFlagService: this.contentFlagService,
      expectedEntity: { entityType, entityId },
      contentHash: args.contentHash,
      confidenceThreshold: this.getConfidenceThreshold(),
      toolLogger: this.toolLogger,
    });
    const flagContentTool = tools.find((t) => t.name === 'flag_content');
    if (!flagContentTool) {
      throw new Error(
        'moderation tool set is misconfigured: flag_content not found',
      );
    }

    let response: BetaMessage;
    const callStartNs = process.hrtime.bigint();
    let callOutcome: 'success' | 'error' = 'error';
    try {
      response = await this.client.beta.messages.create({
        model: 'claude-opus-5',
        max_tokens: 1024,
        system: systemPrompt,
        tools,
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: prompt }],
      });
      callOutcome = 'success';
    } catch (err) {
      this.logger.error(
        `Moderation call failed for ${entityType}=${entityId} (attempt ${attempt}/${maxAttempts}): ${(err as Error).message}`,
      );
      this.prometheusService.incrementAiModerationJobProcessed('error');
      // Rethrow so Bull schedules the next retry per MODERATION_JOB_OPTIONS.
      throw err;
    } finally {
      this.prometheusService.observeAiModerationAnthropicCallDuration(
        callOutcome,
        this.elapsedSeconds(callStartNs),
      );
    }

    this.logger.log(
      `Moderation call for ${entityType}=${entityId} used ` +
        `${response.usage.input_tokens}+${response.usage.output_tokens} tokens.`,
    );

    void this.aiUsageService.recordUsage(
      null,
      'claude-opus-5',
      response.usage.input_tokens,
      response.usage.output_tokens,
      'moderation',
    );

    // A refusal is NOT a clean verdict (#819): a model that declined to
    // review possibly-problematic content must go to human review to be
    // safe, never be auto-cleared as "no policy violation".
    const assessment = assessStopReason(response);
    if (assessment.outcome === 'refusal') {
      this.logger.warn(
        `${label} ${entityId}: moderation model refused (category=${assessment.refusal?.category ?? 'unknown'}) — queuing for human review.`,
      );
      await this.recordModelRefusalFlag(
        entityType,
        entityId,
        assessment.refusal,
        args.contentHash,
      );
      return 'refused';
    }

    const toolUseBlock = response.content.find(
      (block): block is Extract<typeof block, { type: 'tool_use' }> =>
        block.type === 'tool_use' && block.name === 'flag_content',
    );

    if (!toolUseBlock) {
      if (assessment.outcome === 'truncated') {
        // A response cut off at max_tokens produced no verdict — retrying
        // via Bull is safer than marking it clean; exhausted retries are
        // already routed to human review by onFailed() (#748).
        this.logger.warn(
          `${label} ${entityId}: moderation response was truncated at max_tokens before a verdict was produced — retrying.`,
        );
        this.prometheusService.incrementAiModerationJobProcessed('error');
        throw new Error(
          `Moderation response was truncated (max_tokens) before a verdict for ${entityType}=${entityId}`,
        );
      }
      this.logger.log(
        `${label} ${entityId}: moderation agent found no policy violation.`,
      );
      this.prometheusService.incrementAiModerationJobProcessed('clean');
      return 'clean';
    }

    if (!isUUID(entityId)) {
      // Happens for a listing created via the on-chain-settlement path
      // (ENABLE_ONCHAIN_SETTLEMENT), which doesn't persist a `listings`
      // row and so has no UUID id — flag_content's schema requires one,
      // and there is no DB row to attribute a flag to.
      this.logger.warn(
        `${label} ${entityId} was flagged by the moderation agent, but its id is not a ` +
          `UUID (likely a non-persisted, on-chain-only ${entityType}) — the flag cannot be ` +
          'recorded against it. Skipping.',
      );
      this.prometheusService.incrementAiModerationJobProcessed('skipped');
      return 'skipped';
    }

    try {
      const parsedInput: unknown = flagContentTool.parse(toolUseBlock.input);
      const resultStr = await flagContentTool.run(parsedInput);
      const result = JSON.parse(resultStr as string) as {
        flagged?: boolean;
        id?: string;
      };

      if (result.flagged === false) {
        this.logger.log(
          `${label} ${entityId}: moderation confidence below threshold — auto-cleared, not flagged.`,
        );
        this.prometheusService.incrementAiModerationJobProcessed(
          'below_threshold',
        );
        return 'below_threshold';
      } else {
        this.logger.log(`${label} ${entityId} flagged for moderation review.`);
        this.prometheusService.incrementAiModerationJobProcessed('flagged');
        return 'flagged';
      }
    } catch (err) {
      this.logger.error(
        `Failed to persist moderation flag for ${entityType}=${entityId} (attempt ${attempt}/${maxAttempts}): ${(err as Error).message}`,
      );
      this.prometheusService.incrementAiModerationJobProcessed('error');
      throw err;
    }
  }

  /**
   * Records a `model_refused` content flag for human review (#819) and
   * counts the distinct `refused` outcome. A non-UUID (on-chain-only)
   * listing has no DB row to attach a flag to; the refusal is still counted
   * and logged rather than misreported as clean.
   */
  private async recordModelRefusalFlag(
    entityType: 'listing' | 'collection' | 'nft',
    entityId: string,
    refusal: Parameters<typeof buildModelRefusalReason>[0],
    contentHash?: string,
  ): Promise<void> {
    const label = entityType === 'listing' ? 'Listing' : 'Collection';
    if (!isUUID(entityId)) {
      this.logger.warn(
        `${label} ${entityId}: moderation model refused, but its id is not a UUID ` +
          `(likely an on-chain-only ${entityType}) — the model_refused flag cannot be recorded.`,
      );
      this.prometheusService.incrementAiModerationJobProcessed('refused');
      return;
    }

    try {
      await this.contentFlagService.createFlag({
        entityType,
        entityId,
        reason: buildModelRefusalReason(refusal),
        severity: 'high',
        confidence: 0,
        contentHash,
      });
      this.prometheusService.incrementAiModerationJobProcessed('refused');
    } catch (err) {
      this.logger.error(
        `Failed to record model_refused flag for ${entityType}=${entityId}: ${(err as Error).message}`,
      );
      this.prometheusService.incrementAiModerationJobProcessed('error');
      throw err;
    }
  }

  /**
   * Bull emits `failed` after EVERY failed attempt, not just the last. Only
   * when attempts are exhausted (#748) do we log "permanently failed", bump
   * ai_moderation_jobs_exhausted_total, surface the entity to admins via a
   * `moderation_failed` content flag, and send the (debounced) operator alert.
   * Applies to collection jobs too (#821).
   */
  @OnQueueFailed()
  async onFailed(
    job:
      | Job<ListingModerationJobData>
      | Job<CollectionModerationJobData>
      | Job<NftModerationJobData>,
    err: Error,
  ): Promise<void> {
    const entityType: 'listing' | 'collection' | 'nft' =
      'collectionId' in job.data
        ? 'collection'
        : 'nftId' in job.data
          ? 'nft'
          : 'listing';
    const entityId: string =
      'collectionId' in job.data
        ? job.data.collectionId
        : 'nftId' in job.data
          ? job.data.nftId
          : (job.data as ListingModerationJobData).listingId;
    const maxAttempts =
      typeof job.opts.attempts === 'number' ? job.opts.attempts : 1;

    if (job.attemptsMade < maxAttempts) {
      this.logger.warn(
        `Moderation attempt ${job.attemptsMade}/${maxAttempts} failed for ${entityType}=${entityId}; retry scheduled: ${err.message}`,
      );
      return;
    }

    this.logger.error(
      `Moderation job permanently failed for ${entityType}=${entityId}: ${err.message}`,
    );
    this.prometheusService.incrementAiModerationJobsExhausted();
    await this.flagExhausted(entityType, entityId, err.message);
    // The alert email template labels its id field as a listing id, so
    // prefix collection ids to keep the operator alert unambiguous.
    await this.moderationAlertService.alertExhausted(
      entityType === 'collection' ? `collection:${entityId}` : entityId,
      err.message,
    );
  }

  /**
   * Puts an entity whose moderation never completed into the existing admin
   * review queue. Best-effort: an @OnQueueFailed handler must not throw.
   */
  private async flagExhausted(
    entityType: 'listing' | 'collection' | 'nft',
    entityId: string,
    errorMessage: string,
  ): Promise<void> {
    if (!isUUID(entityId)) {
      // Non-persisted (on-chain-only) listing — no content_flags row possible.
      return;
    }
    try {
      const existing = await this.contentFlagService.findExistingFlag(
        entityType,
        entityId,
      );
      if (existing) {
        return;
      }
      await this.contentFlagService.createFlag({
        entityType,
        entityId,
        reason: `moderation_failed: AI moderation exhausted all retries without completing (${errorMessage})`,
        severity: 'medium',
        confidence: 0,
      });
    } catch (flagErr) {
      this.logger.error(
        `Failed to record moderation_failed flag for ${entityType}=${entityId}: ${flagErr instanceof Error ? flagErr.message : String(flagErr)}`,
      );
    }
  }
}
