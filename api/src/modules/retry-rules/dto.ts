import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateRetryRuleDto {
  @ApiPropertyOptional({ example: 'Réessayer les 403 et 429' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ description: 'Catégorie (pool) concernée. Exactement UN de `pool` ou `username`.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  pool?: string;

  @ApiPropertyOptional({ description: 'Compte proxy concerné (prioritaire sur la catégorie).' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  username?: string;

  @ApiProperty({ example: '403,429,5xx', description: 'Statuts HTTP déclencheurs : codes 100-599 ou classes 4xx/5xx, séparés par des virgules.' })
  @IsString()
  @MaxLength(200)
  statuses!: string;

  @ApiPropertyOptional({ example: 2, minimum: 1, maximum: 5 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  retries?: number;

  @ApiPropertyOptional({ example: 10, minimum: 0, maximum: 1440, description: 'Écarte le proxy fautif pendant N minutes (0 = non).' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  banMinutes?: number;

  @ApiPropertyOptional({ example: 'US', description: 'Pays demandé aux nouvelles tentatives (dans le filtre pays du compte seulement).' })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  switchCountry?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateRetryRuleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) statuses?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(5) retries?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1440) banMinutes?: number;
  @ApiPropertyOptional({ description: 'Chaîne vide = retirer.' }) @IsOptional() @IsString() @MaxLength(2) switchCountry?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}

export class TestRetryRuleDto {
  @ApiProperty({ example: 429 })
  @IsInt()
  @Min(100)
  @Max(599)
  status!: number;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) username?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) pool?: string;
}
