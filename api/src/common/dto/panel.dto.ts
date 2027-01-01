import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';

export class SetupDto {
  @ApiProperty({ example: 'admin@bloume.fr' })
  @IsEmail()
  email!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiPropertyOptional({ example: 'UHQ Panel OS by Bloume.fr' })
  @IsOptional()
  @IsString()
  siteName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  publicProxyHost?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  publicProxyPort?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  registrationEnabled?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() defaultLang?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() scrapeInterval?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() proxyCheckInterval?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() geoResolveInterval?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() checkerConcurrency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scraperProxy?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() groqApiKey?: string;
}

export class DatabaseSetupDto {
  @ApiProperty({ example: 'postgresql://user:pass@host:5432/uhqpanel' })
  @IsString()
  databaseUrl!: string;
}

export class LoginDto {
  @ApiProperty({ example: 'admin@bloume.fr' })
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  password!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  captchaToken?: string;

  @ApiPropertyOptional({ description: 'Jeton de l\'addon Sécurité (empreinte d\'appareil), si l\'addon est actif' })
  @IsOptional()
  @IsString()
  securityToken?: string;
}

export class Login2faDto {
  @ApiProperty({ description: 'Jeton temporaire renvoyé par /auth/login quand requires2fa=true' })
  @IsString()
  tempToken!: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  code!: string;
}

export class RegisterDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  captchaToken?: string;

  @ApiPropertyOptional({ description: 'Jeton de l\'addon Sécurité (empreinte d\'appareil), si l\'addon est actif' })
  @IsOptional()
  @IsString()
  securityToken?: string;
}

export class UpdateSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsString() vpnMaxTunnels?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnMaxStored?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnRotateMinutes?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnRotatePercent?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnShardSize?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() siteName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) siteDescription?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() logoUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) registrationEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() defaultLang?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() publicProxyHost?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() publicProxyPort?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() proxyTimeout?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() proxyRacingTimeout?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() connectionIdleTimeout?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() scrapeInterval?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() scraperMinPoolSize?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() proxyCheckInterval?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() geoResolveInterval?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() checkerConcurrency?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() checkerTimeout?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) skipDeadProxies?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() deadProxyMaxRetries?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['off', 'archived', 'ko']) deadProxyPurge?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) deadProxyPurgeManual?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) checkerAutoStartEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) scraperAutoStartEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) checkerPrioritizeUnknownCountry?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() auditLogRetentionMonths?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notificationRetentionDays?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) require2faForAdmins?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) trustCloudflareIps?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() poolHealthSnapshotRetentionDays?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() trafficSnapshotRetentionDays?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) poolLowAlertEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() poolLowThresholdPct?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) proxyAuthAutoBanEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() proxyAuthFailBanThreshold?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() proxyAuthFailBanWindowSec?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() proxyAuthAutoBanDurationHours?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnBanDurationHours?: string;
  @ApiPropertyOptional({ enum: ['proxycheck', 'vpndetection', 'ip2location', 'local'] }) @IsOptional() @IsIn(['proxycheck', 'vpndetection', 'ip2location', 'local']) vpnCheckProvider?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnCheckApiKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnDetectionApiKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() ip2locationApiKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnBlockTypes?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) vpnLocalLists?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnCidrSources?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vpnCheckQuota?: string;
  @ApiPropertyOptional({ enum: ['ip-api', 'internetdata'] }) @IsOptional() @IsIn(['ip-api', 'internetdata']) geoProvider?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() internetdataApiKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() scraperProxy?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() groqApiKey?: string;
  // SMTP
  @ApiPropertyOptional() @IsOptional() @IsString() smtpHost?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() smtpPort?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() smtpUser?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() smtpPass?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() smtpFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) smtpSecure?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) emailOnRegister?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) emailOnLogin?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) emailResetEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) smtpReportsEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() smtpReportEmail?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() smtpReportFrequency?: string;
  // Captcha
  @ApiPropertyOptional() @IsOptional() @IsString() captchaProvider?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() captchaSiteKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() captchaSecretKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() captchaCapEndpoint?: string;
  // Maintenance Mode
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) maintenanceModeEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) panelUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) updateWebhookUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) updateWebhookToken?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(8) updateWebhookMethod?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) emailHeaderText?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) emailFooterText?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4) emailLanguage?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) updateWebhookAuthHeader?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(16) updateWebhookAuthScheme?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) updateWebhookBody?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) updateWebhookHeaders?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(24) updateWebhookPreset?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) healthAlertsEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) heartbeatUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) customerAlertsEnabled?: boolean;
  // Options facultatives dans l'identifiant proxy (-country-, -session-, -ttl-)
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) usernameOptionsEnabled?: boolean;
  // Page d'état publique
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) statusPageEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) statusPageMessage?: string;
  // Webhooks
  @ApiPropertyOptional() @IsOptional() @IsString() discordWebhookUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) discordAlertsEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() slackWebhookUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) slackAlertsEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() bloumechatWebhookUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) outgoingWebhookUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) outgoingWebhookSecret?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) bloumechatAlertsEnabled?: boolean;
  // Backups
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) backupDatabaseEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() backupIntervalCron?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() backupStorageType?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() backupLocalPath?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() backupS3Endpoint?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() backupS3Bucket?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() backupS3AccessKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() backupS3SecretKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() backupS3Region?: string;
  // Invitations
  @ApiPropertyOptional() @IsOptional() @IsBoolean() @Transform(({ value }) => value === undefined || value === null ? value : (value === 'true' || value === true)) invitationsEnabled?: boolean;
}

export class CreatePanelUserDto {
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty({ minLength: 8 }) @IsString() @MinLength(8) password!: string;
  @ApiPropertyOptional({ enum: ['ADMIN', 'USER', 'SUPPORT'], default: 'USER' })
  @IsOptional()
  @IsIn(['ADMIN', 'USER', 'SUPPORT'])
  role?: 'ADMIN' | 'USER' | 'SUPPORT';
}

export class UpdatePanelUserDto {
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional({ enum: ['ADMIN', 'USER', 'SUPPORT'] })
  @IsOptional()
  @IsIn(['ADMIN', 'USER', 'SUPPORT'])
  role?: 'ADMIN' | 'USER' | 'SUPPORT';
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ minLength: 8 }) @IsOptional() @IsString() @MinLength(8) password?: string;
  @ApiPropertyOptional() @IsOptional() expiresAt?: string | null;
}

export class AssignProxyDto {
  @ApiProperty()
  @IsString()
  proxyId!: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'admin@bloume.fr' })
  @IsEmail()
  email!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  captchaToken?: string;

  @ApiPropertyOptional({ description: 'Jeton de l\'addon Sécurité (empreinte d\'appareil), si l\'addon est actif' })
  @IsOptional()
  @IsString()
  securityToken?: string;
}

export class ResetPasswordDto {
  @ApiProperty()
  @IsString()
  token!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  captchaToken?: string;
}

export class SmtpTestDto {
  @ApiProperty({ example: 'test@bloume.fr' })
  @IsEmail()
  email!: string;
}

export class WebhookTestDto {
  @ApiProperty({ enum: ['discord', 'slack', 'bloumechat'], example: 'discord' })
  @IsIn(['discord', 'slack', 'bloumechat'])
  target!: string;
}

export class RunBackupDto {
  @ApiPropertyOptional({
    enum: ['local', 's3'],
    description: 'Force la destination de CETTE sauvegarde manuelle uniquement (sinon utilise le réglage global backupStorageType).',
  })
  @IsOptional()
  @IsIn(['local', 's3'])
  storageType?: 'local' | 's3';
}

export class TestS3Dto {
  @ApiPropertyOptional() @IsOptional() @IsString() endpoint?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() region?: string;
  @ApiProperty() @IsString() bucket!: string;
  @ApiPropertyOptional({ description: 'Vide/masqué = utilise la valeur déjà enregistrée en settings.' })
  @IsOptional()
  @IsString()
  accessKey?: string;
  @ApiPropertyOptional({ description: 'Vide/masqué = utilise la valeur déjà enregistrée en settings.' })
  @IsOptional()
  @IsString()
  secretKey?: string;
}

/** Settings secrets masqués (••••) en lecture — révélables via /settings/reveal après confirmation du mot de passe. */
export const REVEALABLE_SECRETS = [
  'scraperProxy',
  'groqApiKey',
  'smtpPass',
  'captchaSecretKey',
  'discordWebhookUrl',
  'slackWebhookUrl',
  'bloumechatWebhookUrl',
  'outgoingWebhookUrl',
  'outgoingWebhookSecret',
  'backupS3SecretKey',
  'vpnCheckApiKey',
  'vpnDetectionApiKey',
  'ip2locationApiKey',
  'internetdataApiKey',
  'updateWebhookToken',
] as const;

export class RevealSettingDto {
  @ApiProperty({ enum: REVEALABLE_SECRETS, example: 'scraperProxy' })
  @IsIn(REVEALABLE_SECRETS)
  key!: string;

  @ApiProperty({ description: 'Mot de passe du compte panel courant (confirmation).' })
  @IsString()
  @MinLength(1)
  password!: string;
}

export class SetBlockedDto {
  @ApiProperty()
  @IsBoolean()
  is_blocked!: boolean;
}

export class BulkSubUsersDto {
  @ApiProperty({ enum: ['block', 'unblock', 'delete', 'reset-traffic'], example: 'block' })
  @IsIn(['block', 'unblock', 'delete', 'reset-traffic'])
  action!: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  ids!: string[];
}

export class ImportProxiesDto {
  @ApiProperty({ description: 'Liste de proxies au format ip:port ou proto://ip:port, un par ligne.' })
  @IsString()
  text!: string;

  @ApiPropertyOptional({ enum: ['http', 'socks4', 'socks5'], description: 'Protocole forcé pour tous les proxies importés.' })
  @IsOptional()
  @IsString()
  protocol?: string;

  @ApiPropertyOptional({ description: 'Nom du pool de proxies à assigner (null = pool global).' })
  @IsOptional()
  @IsString()
  pool?: string;

  @ApiPropertyOptional({
    example: '{user}-country-{country}',
    description: 'Gabarit "pays sélectionnable" appliqué à TOUS les proxies de ce lot (doit contenir {country} ou {COUNTRY} ; {user} optionnel) — pour les fournisseurs où une seule passerelle sert plusieurs pays selon le username. Absent = proxies classiques (pays fixe, déterminé par le checker).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  countryFormat?: string;
}

/** Ce qu'un client peut modifier sur SON compte proxy. Un champ absent reste inchangé ; `null` vide la liste correspondante. */
export class UpdateMyProxyDto {
  @ApiPropertyOptional({ minLength: 4, maxLength: 128 })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @MinLength(4)
  @MaxLength(128)
  @Matches(/^[^\x00-\x1f\x7f]*$/)
  password?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20_000) allowed_ips?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4_000) country_filter?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200_000) blocked_domains?: string | null;
}
