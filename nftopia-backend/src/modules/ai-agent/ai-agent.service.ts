import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { MessageEvent } from '@nestjs/common';
import { Observable } from 'rxjs';
import Anthropic from '@anthropic-ai/sdk';
import type {
  BetaMessage,
  BetaMessageParam,
} from '@anthropic-ai/sdk/resources/beta/messages';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NftService } from '../nft/nft.service';
import { ListingService } from '../listing/listing.service';
import { CollectionService } from '../collection/collection.service';
import { OrderService } from '../order/order.service';
import { AuctionService } from '../auction/auction.service';
import { resolveToolSet } from './tools/tool-set.registry';
import {
  cachedSystemPrompt,
  recordUsageArgs,
  withCachedTools,
} from './ai-cache';
import type { ToolSetName } from './tools/tool-set.types';
import type { DraftListingResult } from './tools/creator-copilot.tools';
import { AiUsageService } from './ai-usage.service';
import { ChatSessionService } from './chat-session.service';
import { AiToolCallLog } from './entities/ai-tool-call-log.entity';
import { PromptInjectionService } from './prompt-injection.service';
import {
  AiAgentHealthService,
  type AnthropicHealthStatus,
} from './ai-agent-health.service';
import { AiChatStreamRegistryService } from './ai-chat-stream-registry.service';
import {
  AI_MODEL_REFUSED_CODE,
  AI_REFUSAL_USER_MESSAGE,
  AI_TRUNCATION_MESSAGE,
  AI_TRUNCATION_NOTICE,
  assessStopReason,
  refusalException,
  truncatedException,
  type AiStopAssessment,
} from './ai-stop-reason';
import type { ChatTurnDto } from './dto/chat-request.dto';

/**
 * Running token total across every tool-runner iteration of one chat
 * exchange (#816) — each iteration is a separate billed request, so
 * recording only the final iteration's usage undercounts any exchange that
 * makes more than one tool call.
 */
interface AggregatedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

function createEmptyUsage(): AggregatedUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
  };
}

function addUsage(total: AggregatedUsage, usage: BetaMessage['usage']): void {
  total.inputTokens += usage.input_tokens;
  total.outputTokens += usage.output_tokens;
  total.cacheCreationInputTokens += usage.cache_creation_input_tokens ?? 0;
  total.cacheReadInputTokens += usage.cache_read_input_tokens ?? 0;
}

export const SYSTEM_PROMPT = `You are the NFTopia marketplace assistant. You help users find NFTs, \
listings, and collections on the NFTopia Stellar marketplace, answer questions about the \
status of their own past orders (purchases and sales), and answer questions about auctions \
and bids, using the tools available to you. get_auction alone does not include bid history — \
always call get_auction_bids when a question depends on actual bid activity (e.g. the current \
highest bid or whether anyone has bid), rather than assuming it. Only state facts returned by \
your tools — never invent prices, ownership, availability, order status, or bid amounts. If a \
search returns no results, say so plainly instead of guessing. Keep answers concise.`;

export const CREATOR_COPILOT_SYSTEM_PROMPT = `You are the NFTopia creator co-pilot. Given an NFT's \
metadata (and, when available, its collection's floor price), draft a marketplace listing for \
it: a concise, compelling title, a short description, and a suggested price with your \
reasoning. Ground the price in the data given — the collection floor price or the NFT's own \
last sale price when present — rather than inventing a number. You MUST call draft_listing \
exactly once with your suggestion; do not reply with plain text. This is a draft only: the \
creator will review and can edit anything before it is ever published.`;

@Injectable()
export class AiAgentService {
  private readonly logger = new Logger(AiAgentService.name);
  private readonly client = new Anthropic();

  constructor(
    private readonly nftService: NftService,
    private readonly listingService: ListingService,
    private readonly collectionService: CollectionService,
    private readonly orderService: OrderService,
    private readonly auctionService: AuctionService,
    private readonly aiUsageService: AiUsageService,
    private readonly chatSessionService: ChatSessionService,
    @InjectRepository(AiToolCallLog)
    private readonly toolCallLogRepo: Repository<AiToolCallLog>,
    private readonly promptInjectionService: PromptInjectionService,
    private readonly aiAgentHealthService: AiAgentHealthService,
    private readonly streamRegistry: AiChatStreamRegistryService,
  ) {}

  /**
   * Short-circuits chat()/chatStream() while Anthropic is known to be
   * down/unconfigured (#643), instead of letting every request pay for its
   * own doomed attempt (and, for an auth failure, an avoidable billed call).
   * checkAnthropic() is itself cache-backed (AiAgentHealthService), so this
   * doesn't add a reachability round-trip to every chat message.
   *
   * Thrown outside of chat()'s/chatStream()'s try/catch around the Anthropic
   * call, so it reaches the caller as-is rather than through
   * mapAnthropicError's generic fallback — see that method's explicit
   * ServiceUnavailableException passthrough.
   */
  private async assertAnthropicAvailable(): Promise<void> {
    const status = await this.aiAgentHealthService.checkAnthropic();
    if (status === 'up') return;

    throw this.assistantUnavailableError(status);
  }

  /**
   * The 'assistant temporarily unavailable' response (#643): a distinct,
   * machine-readable `code` (mirroring AiUsageService's cap-exceeded shape)
   * so a client can render this differently from a generic failure, rather
   * than just a prose message.
   */
  private assistantUnavailableError(
    status: AnthropicHealthStatus,
  ): ServiceUnavailableException {
    return new ServiceUnavailableException({
      statusCode: 503,
      code: 'AI_ASSISTANT_UNAVAILABLE',
      message:
        'The AI assistant is temporarily unavailable. Please try again shortly.',
      anthropicStatus: status,
    });
  }

  private getToolLogger(userId: string, sessionId: string) {
    return (
      toolName: string,
      args: Record<string, unknown>,
      resultSummary: string,
      durationMs: number,
    ) => {
      const redactedArgs = { ...args };
      // Redaction policy: Redact free-text user inputs which might contain PII or abuse
      const sensitiveFields = ['search', 'reason', 'message', 'content'];
      for (const field of sensitiveFields) {
        if (typeof redactedArgs[field] === 'string') {
          redactedArgs[field] = '[REDACTED]';
        }
      }

      this.toolCallLogRepo
        .save({
          userId,
          sessionId,
          toolName,
          args: redactedArgs,
          resultSummary,
          durationMs,
        })
        .catch((err) => {
          this.logger.error(
            `Failed to save tool call log: ${(err as Error).message}`,
          );
        });
    };
  }

  /**
   * A queued-retry for a degraded Anthropic API (so a chat sent while down
   * could be delivered automatically once it recovers, rather than the
   * caller having to resend) is explicitly deferred — out of scope for
   * #643, which is about fail-safe degradation (a clear, fast, distinct
   * "unavailable" response) rather than delivery guarantees. Worth
   * revisiting as a follow-up if that gap matters in practice.
   */
  async chat(
    userId: string,
    toolSet: ToolSetName,
    message: string,
    sessionId?: string,
  ): Promise<{ reply: string; sessionId: string }> {
    await this.assertAnthropicAvailable();
    await this.aiUsageService.assertWithinCap(userId);

    // Screen the message for prompt-injection / jailbreak attempts before
    // touching the session or forwarding anything to the model.  We use a
    // placeholder session id in the log if no session exists yet, because
    // the real id is only known after loadOrCreateSession.
    const screening = this.promptInjectionService.screen(message);
    if (screening.flagged) {
      this.promptInjectionService.logFlagged(
        userId,
        sessionId ?? 'pre-session',
        screening.category!,
        message,
      );
      throw new BadRequestException(screening.reason);
    }

    // History always comes from the database — never from client input —
    // and ownership of an existing session is enforced here too (#487).
    const { session, history } =
      await this.chatSessionService.loadOrCreateSession(userId, sessionId);

    const tools = resolveToolSet(toolSet, {
      nftService: this.nftService,
      listingService: this.listingService,
      collectionService: this.collectionService,
      orderService: this.orderService,
      auctionService: this.auctionService,
      userId,
      toolLogger: this.getToolLogger(userId, session.id),
    });

    const messages: BetaMessageParam[] = [
      ...history.map((turn) => ({ role: turn.role, content: turn.content })),
      { role: 'user', content: message },
    ];

    try {
      const runner = this.client.beta.messages.toolRunner({
        model: 'claude-opus-5',
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        system: cachedSystemPrompt(SYSTEM_PROMPT),
        tools: withCachedTools(tools),
        messages,
      });

      // Iterate every turn of the tool-calling loop instead of just
      // awaiting the runner (#816) so usage reflects all of them, not only
      // the final one.
      let finalMessage: BetaMessage | undefined;
      const usage = createEmptyUsage();
      for await (const message of runner) {
        finalMessage = message;
        addUsage(usage, message.usage);
      }
      if (!finalMessage) {
        throw new InternalServerErrorException(
          'Tool runner produced no messages',
        );
      }

      // Fire-and-forget: recordUsage never throws, and the reply must not
      // wait on the write.
      void this.aiUsageService.recordUsage(
        ...recordUsageArgs(userId, finalMessage.model, finalMessage.usage),
        userId,
        finalMessage.model,
        usage.inputTokens,
        usage.outputTokens,
        'chat',
        usage.cacheCreationInputTokens,
        usage.cacheReadInputTokens,
      );

      // A refused turn is a terminal outcome, not a reply (#819): return a
      // clear user-facing message and never persist the empty/partial
      // assistant content into the session history.
      const assessment = assessStopReason(finalMessage);
      if (assessment.outcome === 'refusal') {
        this.logger.warn(
          `Chat request refused by model (category=${assessment.refusal?.category ?? 'unknown'})`,
        );
        return { reply: AI_REFUSAL_USER_MESSAGE, sessionId: session.id };
      }

      const textBlocks = finalMessage.content.filter(
        (block): block is Extract<typeof block, { type: 'text' }> =>
          block.type === 'text',
      );
      const rawReply = textBlocks
        .map((block) => block.text)
        .join('\n')
        .trim();

      // Surface truncation explicitly instead of silently returning a partial
      // answer as if it were complete (#819).
      const reply =
        assessment.outcome === 'truncated'
          ? rawReply
            ? `${rawReply}${AI_TRUNCATION_NOTICE}`
            : AI_TRUNCATION_MESSAGE
          : rawReply;

      await this.chatSessionService.appendExchange(session.id, message, reply);

      return { reply, sessionId: session.id };
    } catch (error) {
      throw this.mapAnthropicError(error);
    }
  }

  /**
   * Streaming variant of chat(). Emits a `stream_start` event first
   * (carrying the id a dropped connection can reconnect with — #644), then
   * `text` deltas as they're generated, a `tool_call` event whenever the
   * model starts a tool_use block, and a terminal `done` event with the
   * full assembled reply. A mid-stream `pause_turn` (long-running
   * server-tool turns) is resumed transparently by pushing the paused
   * assistant turn back into the runner, per the Anthropic SDK's documented
   * streaming pause/resume pattern — the caller never sees a truncated
   * answer.
   *
   * The generation itself (runGeneration) is registered with
   * AiChatStreamRegistryService and run detached from this specific
   * subscriber: if the original connection drops, the generation keeps
   * going and keeps buffering, so resumeChatStream() can pick it back up
   * instead of the caller having to restart the whole exchange. See
   * docs/ai-chat-streaming-reconnect.md for the client-facing contract.
   *
   * Errors are delivered via the Observable's error channel. NestJS's SSE
   * response controller emits a terminal `error` SSE event for them once
   * streaming has started, or a normal HTTP error response if none of the
   * stream has been written yet (e.g. a cap-exceeded rejection).
   */
  chatStream(
    userId: string,
    toolSet: ToolSetName,
    message: string,
    sessionId?: string,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let tornDown = false;
      let innerSubscription: { unsubscribe: () => void } | null = null;

      void (async () => {
        try {
          await this.assertAnthropicAvailable();
          await this.aiUsageService.assertWithinCap(userId);

          // Screen for injection/jailbreak before opening the session or
          // the streaming connection to the model.
          const screening = this.promptInjectionService.screen(message);
          if (screening.flagged) {
            this.promptInjectionService.logFlagged(
              userId,
              sessionId ?? 'pre-session',
              screening.category!,
              message,
            );
            throw new BadRequestException(screening.reason);
          }

          const { session, history } =
            await this.chatSessionService.loadOrCreateSession(
              userId,
              sessionId,
            );

          const handles = this.streamRegistry.start(userId, session.id);
          handles.append({
            type: 'stream_start',
            data: { streamId: handles.streamId, sessionId: session.id },
          });

          // Detached from this subscriber on purpose (#644): dropping this
          // connection must not abort the generation — see tornDown below.
          void this.runStreamGeneration(
            userId,
            toolSet,
            message,
            session.id,
            history,
            handles,
          );

          if (tornDown) return;
          const attached = this.streamRegistry.attach(
            handles.streamId,
            userId,
            -1,
          );
          innerSubscription = attached.subscribe({
            next: (event) => subscriber.next(event),
            error: (error: Error) => subscriber.error(error),
            complete: () => subscriber.complete(),
          });
        } catch (error) {
          subscriber.error(this.mapAnthropicError(error));
        }
      })();

      return () => {
        tornDown = true;
        innerSubscription?.unsubscribe();
      };
    });
  }

  /**
   * Reattaches to an in-flight or recently-completed stream from `afterSeq`
   * onward (#644), instead of restarting the exchange from scratch. Throws
   * NotFoundException if the stream is unknown or its resume window has
   * expired, or ForbiddenException if the caller didn't start it.
   */
  resumeChatStream(
    userId: string,
    streamId: string,
    afterSeq: number,
  ): Observable<MessageEvent> {
    return this.streamRegistry.attach(streamId, userId, afterSeq);
  }

  /**
   * The actual Anthropic tool-runner loop for chatStream(), extracted so it
   * can run independent of any one subscriber's connection (#644). Reports
   * every event through `handles` (buffered + broadcast by
   * AiChatStreamRegistryService) rather than touching an Observable
   * directly, and always resolves via exactly one of handles.complete() /
   * handles.fail() — there is no longer an "the caller stopped listening"
   * early return, since the whole point is that the generation keeps going
   * regardless.
   */
  private async runStreamGeneration(
    userId: string,
    toolSet: ToolSetName,
    message: string,
    sessionId: string,
    history: ChatTurnDto[],
    handles: {
      append: (event: MessageEvent) => void;
      complete: () => void;
      fail: (error: Error) => void;
    },
  ): Promise<void> {
    try {
      const tools = resolveToolSet(toolSet, {
        nftService: this.nftService,
        listingService: this.listingService,
        collectionService: this.collectionService,
        orderService: this.orderService,
        auctionService: this.auctionService,
        userId,
        toolLogger: this.getToolLogger(userId, sessionId),
      });

      const messages: BetaMessageParam[] = [
        ...history.map((turn) => ({
          role: turn.role,
          content: turn.content,
        })),
        { role: 'user', content: message },
      ];

      const runner = this.client.beta.messages.toolRunner({
        model: 'claude-opus-5',
        max_tokens: 64000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        system: cachedSystemPrompt(SYSTEM_PROMPT),
        tools: withCachedTools(tools),
        messages,
        stream: true,
      });

      const replyParts: string[] = [];
      let lastMessage: BetaMessage | null = null;
      let assessment: AiStopAssessment | null = null;
      const usage = createEmptyUsage();

      for await (const stream of runner) {
        for await (const event of stream) {
          if (
            event.type === 'content_block_start' &&
            event.content_block.type === 'tool_use'
          ) {
            handles.append({
              type: 'tool_call',
              data: {
                id: event.content_block.id,
                name: event.content_block.name,
              },
            });
          } else if (
            event.type === 'content_block_delta' &&
            event.delta.type === 'text_delta'
          ) {
            replyParts.push(event.delta.text);
            handles.append({
              type: 'text',
              data: { text: event.delta.text },
            });
          }
        }

        lastMessage = await stream.finalMessage();
        addUsage(usage, lastMessage.usage);
        if (lastMessage.stop_reason === 'pause_turn') {
          runner.pushMessages({
            role: 'assistant',
            content: lastMessage.content,
          });
          continue;
        }

        // Stop the tool-runner loop on refusal/truncation — there is no
        // answer to continue building, and continuing after a refusal would
        // keep billing for a declined request (#819).
        assessment = assessStopReason(lastMessage);
        if (assessment.outcome !== 'ok') {
          break;
        }
      }

      const finalMessage = lastMessage ?? (await runner.done());
      if (!lastMessage) {
        // The for-await loop above never ran (no stream iterations
        // observed), so usage is still at zero — fall back to the one
        // message we do have instead of under-reporting it entirely.
        addUsage(usage, finalMessage.usage);
      }

      // Fire-and-forget, same contract as chat(): never blocks the
      // stream and never throws (see AiUsageService.recordUsage). usage is
      // summed across every tool-runner iteration (#816), not just this
      // final one.
      void this.aiUsageService.recordUsage(
        ...recordUsageArgs(userId, finalMessage.model, finalMessage.usage),
        userId,
        finalMessage.model,
        usage.inputTokens,
        usage.outputTokens,
        'chat',
        usage.cacheCreationInputTokens,
        usage.cacheReadInputTokens,
      );

      // Refusal: emit an explicit `refusal` event followed by a terminal
      // error carrying the same clear message, and never persist an
      // empty/partial assistant turn in the session history (#819).
      if (assessment?.outcome === 'refusal') {
        this.logger.warn(
          `Chat stream refused by model (category=${assessment.refusal?.category ?? 'unknown'})`,
        );
        handles.append({
          type: 'refusal',
          data: {
            code: AI_MODEL_REFUSED_CODE,
            message: AI_REFUSAL_USER_MESSAGE,
            category: assessment.refusal?.category ?? null,
            sessionId,
          },
        });
        throw refusalException(assessment.refusal);
      }

      // Truncation: make it explicit in the streamed text and the stored
      // exchange rather than passing off a partial answer as complete (#819).
      if (assessment?.outcome === 'truncated') {
        const notice = replyParts.length
          ? AI_TRUNCATION_NOTICE
          : AI_TRUNCATION_MESSAGE;
        replyParts.push(notice);
        handles.append({ type: 'text', data: { text: notice } });
      }

      const reply = replyParts.join('').trim();
      await this.chatSessionService.appendExchange(sessionId, message, reply);

      handles.append({
        type: 'done',
        data: { reply, sessionId },
      });
      handles.complete();
    } catch (error) {
      handles.fail(this.mapAnthropicError(error));
    }
  }

  /**
   * Drafts a marketplace listing (title/description/suggested price) for
   * an NFT the caller owns (#528). Ownership is checked here, *before* the
   * Anthropic API is ever called, so an unauthorized attempt costs nothing
   * and never reaches the model — the 'creator-copilot' tool set's
   * draft_listing tool then defensively re-checks the model's answer is
   * about the same NFT (see creator-copilot.tools.ts).
   *
   * Never persists a listing: the result is handed back for the creator to
   * review and edit. Publishing is a separate, explicit action via the
   * existing listing-creation endpoint.
   */
  async draftListing(
    userId: string,
    nftId: string,
  ): Promise<DraftListingResult> {
    await this.aiUsageService.assertWithinCap(userId);

    const nft = await this.nftService.findById(nftId);
    if (nft.ownerId !== userId) {
      throw new ForbiddenException(
        'You can only draft a listing for an NFT you own.',
      );
    }

    let floorPrice: string | undefined;
    if (nft.collectionId) {
      try {
        const stats = await this.collectionService.getStats(nft.collectionId);
        floorPrice = stats.floorPrice;
      } catch {
        // Best-effort context for the model — a stats lookup failure
        // should not block drafting, just leave the price ungrounded by
        // a floor price.
      }
    }

    const tools = resolveToolSet('creator-copilot', {
      expectedNftId: nftId,
      toolLogger: this.getToolLogger(userId, `copilot:${nftId}`),
    });
    const draftListingTool = tools.find((t) => t.name === 'draft_listing');
    if (!draftListingTool) {
      throw new InternalServerErrorException(
        'creator-copilot tool set is misconfigured',
      );
    }

    const nftContext = {
      id: nft.id,
      name: nft.name,
      description: nft.description ?? null,
      lastPrice: nft.lastPrice ?? null,
      collectionFloorPrice: floorPrice ?? null,
    };
    const prompt = `Draft a marketplace listing for this NFT:\n${JSON.stringify(nftContext, null, 2)}`;

    try {
      const response = await this.client.beta.messages.create({
        model: 'claude-opus-5',
        max_tokens: 2000,
        system: cachedSystemPrompt(CREATOR_COPILOT_SYSTEM_PROMPT),
        tools: withCachedTools(tools),
        tool_choice: { type: 'tool', name: 'draft_listing' },
        messages: [{ role: 'user', content: prompt }],
      });

      void this.aiUsageService.recordUsage(
        ...recordUsageArgs(
          userId,
          response.model,
          response.usage,
          'creator-copilot',
        ),
      );

      // Check stop_reason before trusting the tool payload (#819): a
      // refusal has no draft, and a max_tokens-truncated response must not
      // be parsed as a complete draft (its tool input may be cut off).
      const assessment = assessStopReason(response);
      if (assessment.outcome === 'refusal') {
        this.logger.warn(
          `Creator co-pilot refused draft request (category=${assessment.refusal?.category ?? 'unknown'})`,
        );
        throw refusalException(assessment.refusal);
      }
      if (assessment.outcome === 'truncated') {
        throw truncatedException();
      }

      const toolUseBlock = response.content.find(
        (block): block is Extract<typeof block, { type: 'tool_use' }> =>
          block.type === 'tool_use' && block.name === 'draft_listing',
      );
      if (!toolUseBlock) {
        throw new InternalServerErrorException(
          'AI assistant did not return a draft listing',
        );
      }

      const parsedInput: unknown = draftListingTool.parse(toolUseBlock.input);
      const resultJson = await draftListingTool.run(parsedInput);
      return JSON.parse(resultJson as string) as DraftListingResult;
    } catch (error) {
      throw this.mapAnthropicError(error);
    }
  }

  private mapAnthropicError(error: unknown): Error {
    if (error instanceof ForbiddenException) {
      // Cap-exceeded, already a clear typed/user-facing error — pass through.
      return error;
    }
    if (error instanceof ServiceUnavailableException) {
      // Already a clear typed/user-facing error (e.g. assertAnthropicAvailable's
      // AI_ASSISTANT_UNAVAILABLE, thrown from inside chatStream()'s try block) —
      // pass through rather than falling into the generic mapping below.
      return error;
    }
    if (error instanceof UnprocessableEntityException) {
      // Typed refusal/truncation errors from ai-stop-reason (#819) already
      // carry a user-facing message and machine-readable code — pass through.
      return error;
    }
    if (error instanceof Anthropic.RateLimitError) {
      this.logger.warn('Anthropic rate limit hit');
      return new ServiceUnavailableException(
        'AI assistant is busy, please try again shortly',
      );
    }
    if (error instanceof Anthropic.AuthenticationError) {
      this.logger.error(
        'Anthropic authentication failed — check ANTHROPIC_API_KEY',
      );
      return new InternalServerErrorException('AI assistant is misconfigured');
    }
    if (error instanceof Anthropic.APIError) {
      this.logger.error(`Anthropic API error: ${error.message}`);
      return new ServiceUnavailableException(
        'AI assistant is temporarily unavailable',
      );
    }
    this.logger.error('Unexpected error in AI assistant', error as Error);
    return new InternalServerErrorException('AI assistant failed to respond');
  }

  async getToolLogs(query: {
    userId?: string;
    sessionId?: string;
    toolName?: string;
    page?: number;
    limit?: number;
  }): Promise<{ data: AiToolCallLog[]; total: number }> {
    const qb = this.toolCallLogRepo.createQueryBuilder('log');
    if (query.userId)
      qb.andWhere('log.userId = :userId', { userId: query.userId });
    if (query.sessionId)
      qb.andWhere('log.sessionId = :sessionId', { sessionId: query.sessionId });
    if (query.toolName)
      qb.andWhere('log.toolName = :toolName', { toolName: query.toolName });

    const page = query.page ?? 1;
    const limit = query.limit ?? 50;

    qb.orderBy('log.createdAt', 'DESC');
    qb.skip((page - 1) * limit);
    qb.take(limit);

    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }
}
