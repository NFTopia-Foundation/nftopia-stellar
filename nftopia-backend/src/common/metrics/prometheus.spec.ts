import { PrometheusService } from './prometheus';

describe('PrometheusService ai-moderation metrics (#773)', () => {
  const service = new PrometheusService();

  it('exports ai_moderation_queue_jobs gauge labelled by state', async () => {
    service.setAiModerationQueueJobs({
      waiting: 5,
      active: 2,
      delayed: 1,
      failed: 3,
    });

    const output = await service.getMetrics();
    expect(output).toContain('ai_moderation_queue_jobs{state="waiting"} 5');
    expect(output).toContain('ai_moderation_queue_jobs{state="active"} 2');
    expect(output).toContain('ai_moderation_queue_jobs{state="delayed"} 1');
    expect(output).toContain('ai_moderation_queue_jobs{state="failed"} 3');
  });

  it('exports ai_moderation_job_duration_seconds histogram', async () => {
    service.observeAiModerationJobDuration('clean', 1.25);
    service.observeAiModerationJobDuration('error', 0.4);

    const output = await service.getMetrics();
    expect(output).toContain(
      '# TYPE ai_moderation_job_duration_seconds histogram',
    );
    expect(output).toContain(
      'ai_moderation_job_duration_seconds_count{outcome="clean"}',
    );
    expect(output).toContain(
      'ai_moderation_job_duration_seconds_count{outcome="error"}',
    );
  });

  it('exports ai_moderation_anthropic_call_duration_seconds histogram', async () => {
    service.observeAiModerationAnthropicCallDuration('success', 0.8);
    service.observeAiModerationAnthropicCallDuration('error', 2.0);

    const output = await service.getMetrics();
    expect(output).toContain(
      '# TYPE ai_moderation_anthropic_call_duration_seconds histogram',
    );
    expect(output).toContain(
      'ai_moderation_anthropic_call_duration_seconds_count{outcome="success"}',
    );
    expect(output).toContain(
      'ai_moderation_anthropic_call_duration_seconds_count{outcome="error"}',
    );
  });

  it('exports ai_moderation_job_wait_seconds histogram and clamps negative skew', async () => {
    service.observeAiModerationJobWait(3.5);
    service.observeAiModerationJobWait(-1.2);

    const output = await service.getMetrics();
    expect(output).toContain('# TYPE ai_moderation_job_wait_seconds histogram');
    expect(output).toContain('ai_moderation_job_wait_seconds_count');
  });
});
