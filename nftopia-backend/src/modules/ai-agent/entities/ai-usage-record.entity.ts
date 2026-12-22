import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * One row per completed /ai/chat call. Token counts are summed across
 * every tool-runner iteration of the exchange (#816), not just its final
 * turn — see AiAgentService.chat / runStreamGeneration.
 */
@Entity('ai_usage_records')
@Index(['userId', 'createdAt'])
export class AiUsageRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'tool_set', type: 'varchar', length: 50, default: 'chat' })
  toolSet: string;

  @Column({ type: 'varchar', length: 100 })
  model: string;

  @Column({ name: 'input_tokens', type: 'int' })
  inputTokens: number;

  @Column({ name: 'output_tokens', type: 'int' })
  outputTokens: number;

  /** Tokens used to create the prompt-cache entry (#818); 0 on legacy rows. */
  @Column({ name: 'cache_creation_input_tokens', type: 'int', default: 0 })
  cacheCreationInputTokens: number;

  /** Tokens read back from the prompt cache (#818); 0 on legacy rows. */
  @Column({ name: 'cache_read_input_tokens', type: 'int', default: 0 })
  cacheReadInputTokens: number;

  @Column({ name: 'total_tokens', type: 'int' })
  totalTokens: number;

  @Column({
    name: 'cache_creation_input_tokens',
    type: 'int',
    default: 0,
  })
  cacheCreationInputTokens: number;

  @Column({
    name: 'cache_read_input_tokens',
    type: 'int',
    default: 0,
  })
  cacheReadInputTokens: number;

  @Column({
    name: 'estimated_cost_usd',
    type: 'decimal',
    precision: 12,
    scale: 6,
  })
  estimatedCostUsd: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
