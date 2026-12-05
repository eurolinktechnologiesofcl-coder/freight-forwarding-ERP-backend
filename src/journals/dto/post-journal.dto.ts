import { IsDateString, IsOptional } from 'class-validator';

export class PostJournalDto {
  @IsOptional()
  @IsDateString()
  postingDate?: string;
}
