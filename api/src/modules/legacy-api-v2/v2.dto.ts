import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsPositive, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

/** Champs communs à la création et à la mise à jour d'un compte proxy. */
class AccountFieldsDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) label?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(4) @MaxLength(128) password?: string;
  @ApiPropertyOptional({ description: "'*' or comma-separated IP addresses" }) @IsOptional() @IsString() @MaxLength(4000) allowed_ips?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) threads_limit?: number;
  @ApiPropertyOptional({ description: '0 = unlimited' }) @IsOptional() @IsInt() @Min(0) traffic_limit_bytes?: number;
  @ApiPropertyOptional({ example: 'US,FR' }) @IsOptional() @IsString() @MaxLength(1000) country_filter?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(2592000) sticky_session_ttl?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200000) custom_proxies?: string;
  @ApiPropertyOptional({ description: '0 = unlimited' }) @IsOptional() @IsInt() @Min(0) bandwidth_limit?: number;
  @ApiPropertyOptional({ nullable: true, example: '2027-01-31' }) @ValidateIf((o) => !!o.expires_at) @IsISO8601() expires_at?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) tags?: string;
  @ApiPropertyOptional({ description: 'Category name ("" = global pool)' }) @IsOptional() @IsString() @MaxLength(100) pool?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20000) blocked_domains?: string;
  @ApiPropertyOptional({ description: 'Panel user id ("" = none)' }) @IsOptional() @IsString() @MaxLength(64) owner_id?: string;
}

export class CreateAccountDto extends AccountFieldsDto {
  @ApiPropertyOptional({ description: 'Generated when omitted' }) @IsOptional() @IsString() @MinLength(3) @MaxLength(64) username?: string;
}

export class UpdateAccountDto extends AccountFieldsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() is_blocked?: boolean;
}

export class BulkDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @IsString({ each: true }) ids!: string[];
  @ApiProperty({ enum: ['block', 'unblock', 'reset_usage', 'delete'] }) @IsIn(['block', 'unblock', 'reset_usage', 'delete']) action!: 'block' | 'unblock' | 'reset_usage' | 'delete';
}

export class AddTrafficDto {
  @ApiProperty({ example: 5, description: 'Gigabytes (1 GB = 10^9 bytes) added to the current limit' }) @IsNumber() @IsPositive() @Max(1_000_000) gb!: number;
}

export class ListValuesDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(2000) @IsString({ each: true }) values!: string[];
}

export class ImportProxiesDto {
  @ApiProperty({ type: [String], description: 'One proxy per entry: ip:port, ip:port:user:pass or proto://[user:pass@]ip:port' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5000) @IsString({ each: true }) proxies!: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) category?: string;
}
