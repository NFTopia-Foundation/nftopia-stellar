import type { ConfigService } from '@nestjs/config';
import type { EmailService } from '../modules/email/email.service';
import { IndexerLagAlertService } from './indexer-lag-alert.service';

describe('IndexerLagAlertService (#811)', () => {
  const emailService = { sendIndexerLagAlertEmail: jest.fn() };
  let env: Record<string, string | undefined>;
  let service: IndexerLagAlertService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-11-20T00:00:00Z'));
    env = {
      INDEXER_ALERT_EMAIL: 'ops@nftopia.test',
      INDEXER_LAG_ALERT_LEDGERS: '50',
      INDEXER_LAG_ALERT_DEBOUNCE_MS: '60000',
    };
    emailService.sendIndexerLagAlertEmail.mockResolvedValue(undefined);
    service = new IndexerLagAlertService(
      { get: (k: string) => env[k] } as unknown as ConfigService,
      emailService as unknown as EmailService,
    );
  });

  afterEach(() => jest.useRealTimers());

  it('does nothing when lag is at or below the threshold', async () => {
    await service.checkLag('contract_event', 50);
    expect(emailService.sendIndexerLagAlertEmail).not.toHaveBeenCalled();
  });

  it('sends the first alert immediately when lag exceeds the threshold', async () => {
    await service.checkLag('contract_event', 75);
    expect(emailService.sendIndexerLagAlertEmail).toHaveBeenCalledWith(
      'ops@nftopia.test',
      'contract_event',
      75,
      50,
      0,
    );
  });

  it('suppresses alerts inside the debounce window and reports the suppressed count in the next one', async () => {
    await service.checkLag('contract_event', 75);
    await service.checkLag('contract_event', 80);
    await service.checkLag('contract_event', 90);
    expect(emailService.sendIndexerLagAlertEmail).toHaveBeenCalledTimes(1);

    jest.setSystemTime(Date.now() + 61_000);
    await service.checkLag('contract_event', 100);
    expect(emailService.sendIndexerLagAlertEmail).toHaveBeenCalledTimes(2);
    expect(emailService.sendIndexerLagAlertEmail).toHaveBeenLastCalledWith(
      'ops@nftopia.test',
      'contract_event',
      100,
      50,
      2,
    );
  });

  it('debounces each pipeline independently', async () => {
    await service.checkLag('contract_event', 75);
    await service.checkLag('horizon_ingest', 75);
    expect(emailService.sendIndexerLagAlertEmail).toHaveBeenCalledTimes(2);
  });

  it('does nothing when INDEXER_ALERT_EMAIL is unset', async () => {
    env.INDEXER_ALERT_EMAIL = undefined;
    await service.checkLag('contract_event', 75);
    expect(emailService.sendIndexerLagAlertEmail).not.toHaveBeenCalled();
  });

  it('never throws when the email send fails', async () => {
    emailService.sendIndexerLagAlertEmail.mockRejectedValue(new Error('smtp'));
    await expect(
      service.checkLag('contract_event', 75),
    ).resolves.toBeUndefined();
  });

  it('defaults the threshold to 50 ledgers when unconfigured', () => {
    env.INDEXER_LAG_ALERT_LEDGERS = undefined;
    expect(service.resolveThreshold()).toBe(50);
  });
});
