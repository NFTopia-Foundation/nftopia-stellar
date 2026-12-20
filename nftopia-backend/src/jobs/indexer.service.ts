import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Horizon } from 'stellar-sdk';
import { SystemSettings } from './system-settings.entity';
import { StellarNft } from '../nft/entities/stellar-nft.entity';
import { ContractEventDlq } from './entities/contract-event-dlq.entity';
import {
  NftTransferEvent,
  NftTransferEventType,
} from './entities/nft-transfer-event.entity';
import { PrometheusService } from '../common/metrics/prometheus';
import { IndexerLagAlertService } from './indexer-lag-alert.service';

const LAST_LEDGER_KEY = 'last_ingested_ledger';
const HORIZON_URL =
  process.env.HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
const FACTORY_CONTRACT = process.env.FACTORY_CONTRACT_ID ?? '';
const MARKETPLACE_CONTRACT = process.env.MARKETPLACE_CONTRACT_ID ?? '';

/** Prometheus `pipeline` label for this service (#811). */
export const HORIZON_INGEST_PIPELINE = 'horizon_ingest';

@Injectable()
export class IndexerService implements OnModuleInit {
  private readonly logger = new Logger(IndexerService.name);
  private running = false;

  constructor(
    @InjectRepository(SystemSettings)
    private readonly settingsRepo: Repository<SystemSettings>,
    @InjectRepository(StellarNft)
    private readonly nftRepo: Repository<StellarNft>,
    @InjectRepository(ContractEventDlq)
    private readonly dlqRepo: Repository<ContractEventDlq>,
    @InjectRepository(NftTransferEvent)
    private readonly transferEventRepo: Repository<NftTransferEvent>,
    private readonly prometheus: PrometheusService,
    private readonly lagAlert: IndexerLagAlertService,
  ) {}

  onModuleInit() {
    void this.startIngestion();
  }

  async startIngestion(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.logger.log('Stellar ledger ingestion daemon started');

    while (this.running) {
      try {
        await this.ingestNext();
      } catch (err) {
        this.logger.error('Ingestion error', err);
        await this.sleep(5000);
      }
    }
  }

  stopIngestion(): void {
    this.running = false;
  }

  private async ingestNext(): Promise<void> {
    const lastLedger = await this.getLastIngestedLedger();
    const server = new Horizon.Server(HORIZON_URL);

    const contracts = [FACTORY_CONTRACT, MARKETPLACE_CONTRACT].filter(Boolean);
    if (contracts.length === 0) {
      await this.sleep(30000);
      return;
    }

    let maxLedger = lastLedger;
    let hadFetchError = false;

    for (const contractId of contracts) {
      try {
        const txPage = await server
          .transactions()
          .forAccount(contractId)
          .cursor(lastLedger > 0 ? String(lastLedger) : 'now')
          .order('asc')
          .limit(50)
          .call();

        for (const tx of txPage.records) {
          const ledger = tx.ledger_attr ?? 0;
          await this.processTransaction(tx, contractId);
          if (ledger > maxLedger) maxLedger = ledger;
        }
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response
          ?.status;
        if (status === 429) {
          this.logger.warn('Horizon rate limit hit, backing off');
          this.prometheus.incrementIndexerRun(
            HORIZON_INGEST_PIPELINE,
            'fetch_error',
          );
          await this.sleep(10000);
          return;
        }
        hadFetchError = true;
        this.logger.warn(
          `Failed to fetch txs for ${contractId}: ${String(err)}`,
        );
      }
    }

    if (maxLedger > lastLedger) {
      await this.setLastIngestedLedger(maxLedger);
    }

    this.prometheus.incrementIndexerRun(
      HORIZON_INGEST_PIPELINE,
      hadFetchError ? 'fetch_error' : 'success',
    );
    await this.reportHorizonLag(server, maxLedger);

    await this.sleep(6000); // ~1 ledger interval
  }

  /**
   * Updates the lag gauges and checks the alert threshold (#811). Never
   * throws — a failed lag check must not interrupt the ingestion loop.
   */
  private async reportHorizonLag(
    server: Horizon.Server,
    cursorLedger: number,
  ): Promise<void> {
    try {
      const latestPage = await server.ledgers().order('desc').limit(1).call();
      const latestLedger = latestPage.records[0]?.sequence ?? cursorLedger;
      this.prometheus.setIndexerLedgers(
        HORIZON_INGEST_PIPELINE,
        latestLedger,
        cursorLedger,
      );
      await this.lagAlert.checkLag(
        HORIZON_INGEST_PIPELINE,
        Math.max(0, latestLedger - cursorLedger),
      );
    } catch (err) {
      this.logger.warn(
        `Failed to fetch latest ledger for lag metrics: ${String(err)}`,
      );
    }
  }

  public async processTransaction(
    tx: Horizon.ServerApi.TransactionRecord,
    contractId: string,
  ): Promise<void> {
    const memo = tx.memo ?? '';
    const eventType = this.parseEventType(memo);

    if (!eventType) return;

    this.logger.debug(
      `Processing ${eventType} event from contract ${contractId}`,
    );

    try {
      switch (eventType) {
        case 'mint':
          await this.handleMint(tx, contractId);
          break;
        case 'sale':
          await this.handleSale(tx, contractId);
          break;
        case 'transfer':
          await this.handleTransfer(tx, contractId);
          break;
      }
    } catch (err) {
      this.logger.error(`Failed to process ${eventType} event: ${String(err)}`);
      try {
        const dlqEntity = this.dlqRepo.create({
          contractId,
          ledger: tx.ledger_attr ?? 0,
          txHash: tx.hash,
          eventIndex: 0, // Not explicitly available, default to 0
          eventType,
          payload: tx as unknown as Record<string, unknown>,
          errorMessage: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
          firstFailedAt: new Date(),
          lastFailedAt: new Date(),
          nextRetryAt: new Date(Date.now() + 60 * 1000), // Retry in 1 minute
          status: 'pending',
          attemptCount: 1,
        });
        await this.dlqRepo.save(dlqEntity);
        this.logger.log(
          `dlqEnqueued: 1 for txHash=${tx.hash} contract=${contractId}`,
        );
      } catch (dlqErr) {
        this.logger.error(
          `Failed to save to DLQ for txHash=${tx.hash}: ${String(dlqErr)}`,
        );
      }
    }
  }

  private parseEventType(memo: string): 'mint' | 'sale' | 'transfer' | null {
    const lower = memo.toLowerCase();
    if (lower.includes('mint')) return 'mint';
    if (lower.includes('sale') || lower.includes('execute')) return 'sale';
    if (lower.includes('transfer')) return 'transfer';
    return null;
  }

  private async handleMint(
    tx: Horizon.ServerApi.TransactionRecord,
    contractId: string,
  ): Promise<void> {
    const tokenId = this.extractTokenId(tx.memo ?? '');
    if (!tokenId) return;

    // Check if NFT already exists
    const existing = await this.nftRepo.findOne({
      where: { contractId, tokenId },
    });
    if (!existing) {
      // Create NFT record
      const nft = this.nftRepo.create({
        contractId,
        tokenId,
        owner: tx.source_account,
        mintedAt: new Date(tx.created_at),
      });
      await this.nftRepo.save(nft);
      this.logger.log(`Minted NFT ${contractId}:${tokenId}`);
    }

    // Create transfer event for mint
    const transferEvent = this.transferEventRepo.create({
      nftContractId: contractId,
      tokenId,
      fromAddress: '0x0000000000000000000000000000000000000000', // Zero address for mint
      toAddress: tx.source_account,
      transactionHash: tx.hash,
      eventType: NftTransferEventType.MINT,
      currency: 'XLM',
      ledgerSequence: tx.ledger_attr ?? 0,
      timestamp: new Date(tx.created_at).getTime(),
      memo: tx.memo ?? undefined,
    });

    await this.transferEventRepo.save(transferEvent);
    this.logger.log(`Transfer event saved for mint ${contractId}:${tokenId}`);
  }

  private async handleSale(
    tx: Horizon.ServerApi.TransactionRecord,
    contractId: string,
  ): Promise<void> {
    const tokenId = this.extractTokenId(tx.memo ?? '');
    if (!tokenId) return;

    const nft = await this.nftRepo.findOne({ where: { contractId, tokenId } });
    if (!nft) {
      this.logger.warn(`NFT ${contractId}:${tokenId} not found for sale event`);
      return;
    }

    // Update sales count
    nft.salesCount = (nft.salesCount ?? 0) + 1;
    await this.nftRepo.save(nft);

    // Extract price from memo or metadata
    const price = this.extractPriceFromMemo(tx.memo ?? '');

    // Create transfer event for sale
    const transferEvent = this.transferEventRepo.create({
      nftContractId: contractId,
      tokenId,
      fromAddress: nft.owner, // Previous owner
      toAddress: tx.source_account, // New owner (buyer)
      transactionHash: tx.hash,
      eventType: NftTransferEventType.SALE,
      price: price || undefined,
      currency: 'XLM',
      ledgerSequence: tx.ledger_attr ?? 0,
      timestamp: new Date(tx.created_at).getTime(),
      memo: tx.memo ?? undefined,
    });

    await this.transferEventRepo.save(transferEvent);
    this.logger.log(`Transfer event saved for sale ${contractId}:${tokenId}`);

    // Update NFT owner
    nft.owner = tx.source_account;
    await this.nftRepo.save(nft);
  }

  private async handleTransfer(
    tx: Horizon.ServerApi.TransactionRecord,
    contractId: string,
  ): Promise<void> {
    const tokenId = this.extractTokenId(tx.memo ?? '');
    if (!tokenId) return;

    const nft = await this.nftRepo.findOne({ where: { contractId, tokenId } });
    if (!nft) {
      this.logger.warn(
        `NFT ${contractId}:${tokenId} not found for transfer event`,
      );
      return;
    }

    // Create transfer event
    const transferEvent = this.transferEventRepo.create({
      nftContractId: contractId,
      tokenId,
      fromAddress: nft.owner,
      toAddress: tx.source_account,
      transactionHash: tx.hash,
      eventType: NftTransferEventType.TRANSFER,
      currency: 'XLM',
      ledgerSequence: tx.ledger_attr ?? 0,
      timestamp: new Date(tx.created_at).getTime(),
      memo: tx.memo ?? undefined,
    });

    await this.transferEventRepo.save(transferEvent);
    this.logger.log(
      `Transfer event saved for transfer ${contractId}:${tokenId}`,
    );

    // Update NFT owner
    nft.owner = tx.source_account;
    await this.nftRepo.save(nft);
  }

  private extractTokenId(memo: string): string | null {
    const match = memo.match(/token[_-]?id[:\s=]+([A-Za-z0-9]+)/i);
    return match ? match[1] : null;
  }

  private extractPriceFromMemo(memo: string): string | null {
    const match = memo.match(/price[:\s=]+([0-9.]+)/i);
    return match ? match[1] : null;
  }

  private async getLastIngestedLedger(): Promise<number> {
    const setting = await this.settingsRepo.findOne({
      where: { key: LAST_LEDGER_KEY },
    });
    return setting ? parseInt(setting.value, 10) : 0;
  }

  private async setLastIngestedLedger(ledger: number): Promise<void> {
    await this.settingsRepo.save({
      key: LAST_LEDGER_KEY,
      value: String(ledger),
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
