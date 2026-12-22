import { IsISO8601, IsNotEmpty, IsNumber, IsPositive } from 'class-validator';

export class CounterOfferDto {
  @IsNumber()
  @IsPositive()
  amount: number;

  /** ISO 8601 expiration timestamp for the counter-offer. */
  @IsISO8601()
  @IsNotEmpty()
  expiresAt: string;
}
