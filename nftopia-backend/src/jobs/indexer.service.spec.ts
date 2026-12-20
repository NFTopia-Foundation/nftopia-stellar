import { IndexerService, HORIZON_INGEST_PIPELINE } from './indexer.service';
import { SystemSettings } from './system-settings.entity';
import { StellarNft } from '../nft/entities/stellar-nft.entity';
import { ContractEventDlq } from './entities/contract-event-dlq.entity';
import { NftTransferEvent } from './entities/nft-transfer-event.entity';
import { PrometheusService } from '../common/metrics/prometheus';
import { IndexerLagAlertService } from './indexer-lag-alert.service';
import { Repository } from 'typeorm';

// reportHorizonLag is private — accessed via this narrow surface so the
// test exercises the real implementation without widening the class API.
interface WithReportHorizonLag {
  reportHorizonLag(
    server: { ledgers: () => unknown },
    cursorLedger: number,
  ): Promise<void>;
}

describe('IndexerService lag metrics and alerting (#811)', () => {
  let service: IndexerService;
  let prometheus: {
    incrementIndexerRun: jest.Mock;
    setIndexerLedgers: jest.Mock;
  };
  let lagAlert: { checkLag: jest.Mock };

  const makeServer = (sequence: number | undefined) => ({
    ledgers: jest.fn().mockReturnValue({
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      call: jest.fn().mockResolvedValue({
        records: sequence === undefined ? [] : [{ sequence }],
      }),
    }),
  });

  beforeEach(() => {
    prometheus = {
      incrementIndexerRun: jest.fn(),
      setIndexerLedgers: jest.fn(),
    };
    lagAlert = { checkLag: jest.fn().mockResolvedValue(undefined) };

    // Constructed directly (not via Test.createTestingModule) so Nest's
    // onModuleInit lifecycle hook never fires here — that hook starts the
    // real, unbounded ingestion loop, which has no place in a unit test.
    service = new IndexerService(
      {} as unknown as Repository<SystemSettings>,
      {} as unknown as Repository<StellarNft>,
      {} as unknown as Repository<ContractEventDlq>,
      {} as unknown as Repository<NftTransferEvent>,
      prometheus as unknown as PrometheusService,
      lagAlert as unknown as IndexerLagAlertService,
    );
  });

  it('sets the lag gauges from the latest Horizon ledger and the given cursor', async () => {
    const server = makeServer(150);

    await (service as unknown as WithReportHorizonLag).reportHorizonLag(
      server,
      100,
    );

    expect(prometheus.setIndexerLedgers).toHaveBeenCalledWith(
      HORIZON_INGEST_PIPELINE,
      150,
      100,
    );
    expect(lagAlert.checkLag).toHaveBeenCalledWith(HORIZON_INGEST_PIPELINE, 50);
  });

  it('falls back to the cursor (zero lag) when Horizon returns no ledger record', async () => {
    const server = makeServer(undefined);

    await (service as unknown as WithReportHorizonLag).reportHorizonLag(
      server,
      100,
    );

    expect(prometheus.setIndexerLedgers).toHaveBeenCalledWith(
      HORIZON_INGEST_PIPELINE,
      100,
      100,
    );
    expect(lagAlert.checkLag).toHaveBeenCalledWith(HORIZON_INGEST_PIPELINE, 0);
  });

  it('never throws when fetching the latest ledger fails, and skips the gauges/alert', async () => {
    const server = {
      ledgers: jest.fn().mockReturnValue({
        order: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        call: jest.fn().mockRejectedValue(new Error('Horizon down')),
      }),
    };

    await expect(
      (service as unknown as WithReportHorizonLag).reportHorizonLag(
        server,
        100,
      ),
    ).resolves.toBeUndefined();

    expect(prometheus.setIndexerLedgers).not.toHaveBeenCalled();
    expect(lagAlert.checkLag).not.toHaveBeenCalled();
  });
});
