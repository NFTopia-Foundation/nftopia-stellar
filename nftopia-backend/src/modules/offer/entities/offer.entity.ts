import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../../../users/user.entity';
import { OfferStatus } from '../interfaces/offer.interface';

@Entity('offers')
@Index(['nftContractId', 'nftTokenId', 'status'])
@Index(['bidderId', 'status'])
export class Offer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  nftContractId: string;

  @Column()
  nftTokenId: string;

  /** User who made the offer */
  @Column({ type: 'uuid', nullable: true })
  bidderId?: string | null;

  @ManyToOne(() => User, { eager: true, nullable: true })
  @JoinColumn({ name: 'bidderId' })
  bidder?: User | null;

  /** Current owner of the NFT at the time of offer creation */
  @Column({ type: 'uuid', nullable: true })
  ownerId?: string | null;

  @ManyToOne(() => User, { eager: true, nullable: true })
  @JoinColumn({ name: 'ownerId' })
  owner?: User | null;

  @Column({ type: 'decimal', precision: 20, scale: 7 })
  amount: number;

  @Column({ default: 'XLM' })
  currency: string;

  @Column()
  expiresAt: Date;

  @Column({ default: OfferStatus.PENDING })
  status: OfferStatus;

  /** On-chain transaction hash generated after acceptance */
  @Column({ type: 'varchar', length: 128, nullable: true })
  txHash?: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
