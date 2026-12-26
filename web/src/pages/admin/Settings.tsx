import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Copy, Eye, EyeOff, RefreshCw, Send,
  Globe, Server, Radio, Shield, ShieldCheck, Mail, Key,
  Bell, Database, Trash2, Download, Upload, Palette, RotateCcw, BarChart3,
  Puzzle, ShoppingCart, FileText, ChevronDown,
} from 'lucide-react';
import { api, apiError } from '@/lib/api';
import { addonApi } from '@/lib/addonApi';
import { useT, useI18n } from '@/lib/i18n';
import { useSite } from '@/lib/site';
import { useTheme } from '@/lib/theme';
import { hexToHslTriplet, hslTripletToHex, THEME_VARS, type ThemeColors, type ThemeVar } from '@/lib/color';
import { Button, Input, Label, Switch } from '@/components/ui';
import { useConfirm } from '@/components/ConfirmDialog';
import { CategoryFallbacks } from '@/components/CategoryFallbacks';
import { RetryRules } from '@/components/RetryRules';
import { BackupVerifyDialog } from '@/components/BackupVerifyDialog';
import { AntiVpnStatus } from '@/components/AntiVpnStatus';
import { BackupAutoStatus } from '@/components/BackupAutoStatus';
import { cn } from '@/lib/utils';
import { UPDATE_PRESETS } from '@/lib/updatePresets';
import { EmailTemplates } from '@/components/EmailTemplates';
import { toast } from '@/lib/toast';

// ── Tabs definition ──────────────────────────────────────────────────────────
// `group` regroupe visuellement les onglets dans la sidebar (voir SETTINGS_GROUPS
// ci-dessous) ; `descKey` alimente le chapeau affiché en tête de chaque panneau
// ET le sous-texte sous le libellé dans la sidebar — un onglet = un peu plus
// de contexte que juste une icône + un mot.
const TABS = [
  { key: 'dashboard', icon: BarChart3, labelKey: 'settings.dashboard', descKey: 'settings.dashboardDesc', group: 'overview' },
  { key: 'general',  icon: Globe,   labelKey: 'settings.general', descKey: 'settings.generalDesc', group: 'general' },
  { key: 'theme',    icon: Palette, labelKey: 'settings.theme', descKey: 'settings.themeDesc', group: 'general' },
  { key: 'security', icon: ShieldCheck, labelKey: 'settings.security', descKey: 'settings.securityDesc', group: 'security' },
  { key: 'captcha',  icon: Shield,  labelKey: 'settings.captcha', descKey: 'settings.captchaDesc', group: 'security' },
  { key: 'apikey',   icon: Key,     labelKey: 'settings.apiKey', descKey: 'settings.apiKeyDesc', group: 'security' },
  { key: 'proxy',    icon: Server,  labelKey: 'settings.proxy', descKey: 'settings.proxyDesc', group: 'engine' },
  { key: 'scraper',  icon: Radio,   labelKey: 'settings.scraper', descKey: 'settings.scraperDesc', group: 'engine' },
  { key: 'smtp',     icon: Mail,    labelKey: 'settings.smtp', descKey: 'settings.smtpDesc', group: 'comms' },
  { key: 'webhooks', icon: Bell,    labelKey: 'settings.webhooks', descKey: 'settings.webhooksDesc', group: 'comms' },
  { key: 'backups',  icon: Database, labelKey: 'settings.backups', descKey: 'settings.backupsDesc', group: 'system' },
  { key: 'extensions', icon: Puzzle, labelKey: 'settings.extensions', descKey: 'settings.extensionsDesc', group: 'extensions' },
] as const;

const SETTINGS_GROUPS = [
  { key: 'overview', labelKey: 'settings.groupOverview' },
  { key: 'general',  labelKey: 'settings.groupGeneral' },
  { key: 'security', labelKey: 'settings.groupSecurity' },
  { key: 'engine',   labelKey: 'settings.groupEngine' },
  { key: 'comms',    labelKey: 'settings.groupComms' },
  { key: 'system',   labelKey: 'settings.groupSystem' },
  { key: 'extensions', labelKey: 'settings.groupExtensions' },
] as const;

// Défaut "Claude" (tweakcn tangerine) — sert de base d'édition et de fallback reset.
const DEFAULT_THEME: ThemeColors = {
  light: {
    background: '0 0% 100%', foreground: '0 0% 20%',
    card: '0 0% 100%', 'card-foreground': '0 0% 20%',
    popover: '0 0% 100%', 'popover-foreground': '0 0% 20%',
    primary: '13 73% 54%', 'primary-foreground': '0 0% 100%',
    secondary: '24 30% 95%', 'secondary-foreground': '13 40% 30%',
    muted: '30 20% 96%', 'muted-foreground': '0 0% 45%',
    accent: '24 60% 92%', 'accent-foreground': '13 50% 30%',
    destructive: '0 72% 51%', 'destructive-foreground': '0 0% 100%',
    border: '24 20% 90%', input: '24 20% 90%', ring: '13 73% 54%',
    sidebar: '24 30% 97%', 'sidebar-foreground': '0 0% 25%',
    'sidebar-primary': '13 73% 54%', 'sidebar-accent': '24 50% 90%', 'sidebar-border': '24 20% 88%',
  },
  dark: {
    background: '20 14% 8%', foreground: '0 0% 92%',
    card: '20 14% 11%', 'card-foreground': '0 0% 92%',
    popover: '20 14% 11%', 'popover-foreground': '0 0% 92%',
    primary: '13 80% 58%', 'primary-foreground': '0 0% 100%',
    secondary: '20 10% 18%', 'secondary-foreground': '0 0% 90%',
    muted: '20 10% 16%', 'muted-foreground': '0 0% 60%',
    accent: '20 12% 22%', 'accent-foreground': '0 0% 92%',
    destructive: '0 70% 45%', 'destructive-foreground': '0 0% 100%',
    border: '20 10% 20%', input: '20 10% 20%', ring: '13 80% 58%',
    sidebar: '20 14% 10%', 'sidebar-foreground': '0 0% 85%',
    'sidebar-primary': '13 80% 58%', 'sidebar-accent': '20 12% 20%', 'sidebar-border': '20 10% 18%',
  },
};

type TabKey = typeof TABS[number]['key'];

const CAPTCHA_PROVIDERS = ['none', 'hcaptcha', 'recaptcha', 'turnstile', 'cap'];
const REPORT_FREQUENCIES = [
  { value: 'daily',   labelKey: 'settings.freqDaily' },
  { value: 'weekly',  labelKey: 'settings.freqWeekly' },
  { value: 'monthly', labelKey: 'settings.freqMonthly' },
];

export default function Settings() {
  const t = useT();
  const { languages } = useI18n();
  const { refresh } = useSite();
  const confirmDialog = useConfirm();
  const [tab, setTab] = useState<TabKey>(() => {
    try {
      const k = new URLSearchParams(window.location.search).get('tab');
      if (k && TABS.some((x) => x.key === k)) return k as TabKey;
    } catch {
      /* ignore */
    }
    return 'general';
  });

  // La visite guidée ouvre l'onglet qu'elle est en train de présenter.
  useEffect(() => {
    const h = (e: Event) => {
      const k = (e as CustomEvent).detail as string;
      if (TABS.some((x) => x.key === k)) setTab(k as TabKey);
    };
    window.addEventListener('uhq-tour-settings-tab', h);
    return () => window.removeEventListener('uhq-tour-settings-tab', h);
  }, []);

  const { data, refetch } = useQuery({
    queryKey: ['settings'],
    queryFn: async () => (await api.get('/settings')).data.data as Record<string, any>,
  });
  const [form, setForm] = useState<Record<string, any>>({});

  // Backup queries and actions
  const { data: backupsList, refetch: refetchBackups } = useQuery({
    queryKey: ['backups'],
    queryFn: async () => (await api.get('/backup/list')).data.data as any[],
    enabled: tab === 'backups',
  });

  const [backupBusy, setBackupBusy] = useState(false);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [s3TestBusy, setS3TestBusy] = useState(false);
  const [manualBackupStorage, setManualBackupStorage] = useState<'local' | 's3'>('local');

  useEffect(() => { if (data) setForm(data); }, [data]);
  useEffect(() => {
    if (data?.backupStorageType === 's3' || data?.backupStorageType === 'local') {
      setManualBackupStorage(data.backupStorageType);
    }
  }, [data?.backupStorageType]);

  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));
  const preset = UPDATE_PRESETS.find((p) => p.id === form.updateWebhookPreset) ?? UPDATE_PRESETS[0];
  const applyUpdatePreset = (id: string) => {
    const p = UPDATE_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setForm((f) => ({
      ...f,
      updateWebhookPreset: id,
      updateWebhookMethod: p.method,
      updateWebhookAuthHeader: p.authHeader || 'Authorization',
      updateWebhookAuthScheme: p.authScheme,
      updateWebhookHeaders: p.headers ?? '',
      updateWebhookBody: p.body ?? '',
    }));
  };

  const SECRETS = [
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
  ];

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload: Record<string, any> = { ...form };
      delete payload.emailTemplates; // géré par /mail/templates (jamais réécrit par le formulaire général)
      for (const s of SECRETS)
        if (typeof payload[s] === 'string' && /^•+$/.test(payload[s])) delete payload[s];
      for (const b of [
        'registrationEnabled',
        'smtpSecure',
        'emailOnRegister',
        'emailOnLogin',
        'emailResetEnabled',
        'smtpReportsEnabled',
        'maintenanceModeEnabled',
        'statusPageEnabled',
        'customerAlertsEnabled',
        'usernameOptionsEnabled',
        'healthAlertsEnabled',
        'discordAlertsEnabled',
        'slackAlertsEnabled',
        'bloumechatAlertsEnabled',
        'backupDatabaseEnabled',
        'vpnLocalLists',
        'invitationsEnabled',
        'skipDeadProxies',
        'deadProxyPurgeManual',
        'checkerAutoStartEnabled',
        'checkerPrioritizeUnknownCountry',
        'scraperAutoStartEnabled',
        'require2faForAdmins',
        'trustCloudflareIps',
        'proxyAuthAutoBanEnabled',
      ])
        payload[b] = payload[b] === true || payload[b] === 'true';
      await api.put('/settings', payload);
      toast.success(t('settings.saved'));
      await Promise.all([refetch(), refresh()]);
    } catch (err) { toast.error(apiError(err)); }
  };

  const handleExportSettings = async () => {
    try {
      const res = await api.get('/backup/settings/export', { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'settings-export.json');
      document.body.appendChild(link);
      link.click();
      link.parentNode?.removeChild(link);
      toast.success(t('settings.exported'));
    } catch (err) { toast.error(apiError(err)); }
  };

  const handleImportSettings = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const settingsJson = event.target?.result as string;
        const res = await api.post('/backup/settings/import', { settingsJson });
        if (res.data?.status === 'success') { toast.success(t('settings.imported')); refetch(); }
        else toast.error(res.data?.message || t('common.error'));
      } catch (err) { toast.error(apiError(err)); }
    };
    reader.readAsText(file);
  };

  const handleRunBackup = async () => {
    setBackupBusy(true);
    try {
      const res = await api.post('/backup/run', { storageType: manualBackupStorage });
      if (res.data?.status !== 'success') { toast.error(res.data?.message || t('common.error')); return; }
      toast.info(t('settings.backupStarted'));
      // Le déclenchement répond immédiatement (voir triggerManualBackup côté
      // API) — on poll le statut réel, une base volumineuse pouvant prendre
      // bien plus longtemps qu'un aller-retour HTTP classique.
      for (let attempt = 0; attempt < 60; attempt++) {
        await new Promise((r) => setTimeout(r, 5000));
        const statusRes = await api.get('/backup/run-status');
        const run = statusRes.data?.data;
        if (!run?.running) {
          if (run?.success) { toast.success(t('settings.backupCreated')); refetchBackups(); }
          else toast.error(run?.error || t('common.error'));
          return;
        }
      }
      toast.info(t('settings.backupStillRunning'));
    } catch (err) { toast.error(apiError(err)); }
    finally { setBackupBusy(false); }
  };

  const handleTestS3 = async () => {
    setS3TestBusy(true);
    try {
      const res = await api.post('/backup/test-s3', {
        endpoint: form.backupS3Endpoint || undefined,
        region: form.backupS3Region || undefined,
        bucket: form.backupS3Bucket || '',
        accessKey: form.backupS3AccessKey || undefined,
        secretKey: form.backupS3SecretKey || undefined,
      });
      if (res.data?.ok) toast.success(res.data.message);
      else toast.error(res.data?.message || t('common.error'));
    } catch (err) { toast.error(apiError(err)); }
    finally { setS3TestBusy(false); }
  };

  const handleRestoreBackup = async (filename: string) => {
    const ok = await confirmDialog({ title: t('settings.backupRestore'), description: t('settings.confirmRestore').replace('{filename}', filename), destructive: true });
    if (!ok) return;
    setBackupBusy(true);
    try {
      const res = await api.post('/backup/restore', { filename });
      if (res.data?.status === 'success') {
        toast.success(t('settings.backupRestored'));
        await Promise.all([refetch(), refresh(), refetchBackups()]);
      } else toast.error(res.data?.message || t('common.error'));
    } catch (err) { toast.error(apiError(err)); }
    finally { setBackupBusy(false); }
  };

  const handleDeleteBackup = async (filename: string) => {
    const ok = await confirmDialog({ title: t('common.delete'), description: t('settings.confirmDeleteBackup').replace('{filename}', filename), destructive: true });
    if (!ok) return;
    try {
      const res = await api.delete(`/backup/${filename}`);
      if (res.data?.status === 'success') { toast.success(t('settings.backupDeleted')); refetchBackups(); }
      else toast.error(res.data?.message || t('common.error'));
    } catch (err) { toast.error(apiError(err)); }
  };

  const formatSize = (bytes: number) => {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  if (!data) return <p className="text-muted-foreground">{t('app.loading')}</p>;

  return (
    <form onSubmit={save} className="space-y-0">

      {/* ── Header ── */}
      <div className="mb-6">
        <h1 className="text-2xl font-bold">{t('settings.title')}</h1>
        <p className="text-sm text-muted-foreground mt-0.5">{t('settings.savedSubtitle')}</p>
      </div>

      {/* ── Corps : sidebar de navigation + panneau actif ── */}
      <div className="flex flex-col md:flex-row gap-6 items-start">

        {/* ── Sidebar (deuxième niveau de navigation, propre à Settings) ── */}
        <nav className="w-full md:w-64 shrink-0 md:sticky md:top-4 space-y-5 overflow-x-auto md:overflow-visible">
          {SETTINGS_GROUPS.map((group) => {
            const items = TABS.filter((tItem) => tItem.group === group.key);
            if (!items.length) return null;
            return (
              <div key={group.key} className="space-y-1">
                <p className="px-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                  {t(group.labelKey)}
                </p>
                <div className="flex md:flex-col gap-1">
                  {items.map(({ key, icon: Icon, labelKey, descKey }) => (
                    <button
                      key={key}
                      data-tour={`settings-tab:${key}`}
                      type="button"
                      onClick={() => setTab(key)}
                      className={cn(
                        'flex items-start gap-2.5 whitespace-nowrap md:whitespace-normal rounded-md px-2.5 py-2 text-left text-sm transition-colors',
                        tab === key
                          ? 'bg-primary/10 text-primary font-medium'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted/60',
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0 mt-0.5" />
                      <span className="min-w-0">
                        <span className="block leading-tight">{t(labelKey)}</span>
                        <span className="hidden md:block text-[11px] leading-snug text-muted-foreground/70 mt-0.5">
                          {t(descKey)}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>

        {/* ── Panneau actif ── */}
        <div className="flex-1 min-w-0 space-y-5">

        {/* ── Chapeau de section (icône + titre + description) ── */}
        {(() => {
          const active = TABS.find((tItem) => tItem.key === tab);
          if (!active) return null;
          const ActiveIcon = active.icon;
          return (
            <div className="flex items-start gap-3 pb-1">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <ActiveIcon className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-semibold leading-tight">{t(active.labelKey)}</h2>
                <p className="text-sm text-muted-foreground mt-0.5">{t(active.descKey)}</p>
              </div>
            </div>
          );
        })()}

        <BackupVerifyDialog filename={verifying} onClose={() => setVerifying(null)} />

        {/* ────── TABLEAU DE BORD (STATS) ────── */}
        {tab === 'dashboard' && <DbStatsCard />}

        {/* ────── GÉNÉRAL ────── */}
        {tab === 'general' && (
          <Groups scope="general">
            <F label={t('setup.siteName')} hint={t('settings.siteNameHint')}>
              <Input
                value={form.siteName ?? ''}
                onChange={(e) => set('siteName', e.target.value)}
                placeholder={t('setup.siteNamePlaceholder')}
              />
            </F>

            <F label={t('settings.siteDescription')} hint={t('settings.siteDescriptionHint')}>
              <Input value={form.siteDescription ?? ''} maxLength={300} onChange={(e) => set('siteDescription', e.target.value)} />
            </F>
            <F label={t('settings.panelUrl')} hint={t('settings.panelUrlHint')}>
              <Input
                value={form.panelUrl ?? ''}
                onChange={(e) => set('panelUrl', e.target.value)}
                placeholder="https://panel.example.com"
              />
            </F>

            <F label={t('settings.logoUrl')} hint={t('settings.logoUrlHint')}>
              <Input
                value={form.logoUrl ?? ''}
                onChange={(e) => set('logoUrl', e.target.value)}
                placeholder={t('settings.logoUrlPlaceholder')}
              />
            </F>

            <F label={t('settings.defaultLang')} hint={t('settings.defaultLangHint')}>
              <select
                value={form.defaultLang || 'fr'}
                onChange={(e) => set('defaultLang', e.target.value)}
                className="h-9 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.flag} {l.nativeName} ({l.name})
                  </option>
                ))}
              </select>
            </F>

            <Separator label={t('settings.accessMaintenance')} />

            <Row>
              <Toggle
                label={t('setup.enableRegistration')}
                hint={t('settings.enableRegistrationHint')}
                k="registrationEnabled" form={form} set={set}
              />
              <Toggle
                label={t('settings.invitationsEnabled')}
                hint={t('settings.invitationsEnabledHint')}
                k="invitationsEnabled" form={form} set={set}
              />
              <Toggle
                label={t('settings.maintenanceMode')}
                hint={t('settings.maintenanceModeHint')}
                k="maintenanceModeEnabled" form={form} set={set}
              />
            </Row>
            <Row>
              <Toggle
                label={t('settings.statusPage')}
                hint={t('settings.statusPageHint')}
                k="statusPageEnabled" form={form} set={set}
              />
            </Row>
            {form.statusPageEnabled && (
              <F label={t('settings.statusPageMessage')} hint={t('settings.statusPageMessageHint')}>
                <Input
                  value={form.statusPageMessage ?? ''}
                  maxLength={500}
                  onChange={(e) => set('statusPageMessage', e.target.value)}
                />
              </F>
            )}

            <Separator label={t('settings.autoUpdate')} />
            <p className="text-xs text-muted-foreground leading-relaxed">{t('settings.autoUpdateHint')}</p>
            <F label={t('settings.updatePreset')} hint={t(`update.preset.${preset.id}.hint`)}>
              <select
                value={preset.id}
                onChange={(e) => applyUpdatePreset(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                {UPDATE_PRESETS.map((p) => <option key={p.id} value={p.id}>{t(`update.preset.${p.id}.name`)}</option>)}
              </select>
            </F>
            <F label={t('settings.updateWebhookUrl')} hint={t('settings.updateWebhookUrlHint')}>
              <Input
                value={form.updateWebhookUrl ?? ''}
                onChange={(e) => set('updateWebhookUrl', e.target.value)}
                placeholder={preset.url}
              />
            </F>
            <Row>
              {preset.needsToken || form.updateWebhookToken ? (
                <F label={t('settings.updateWebhookToken')} hint={t('settings.updateWebhookTokenHint')}>
                  <SecretField k="updateWebhookToken" form={form} set={set} placeholder="TOKEN" />
                </F>
              ) : <div />}
              <F label={t('settings.updateWebhookMethod')}>
                <select
                  value={form.updateWebhookMethod || 'GET'}
                  onChange={(e) => set('updateWebhookMethod', e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                </select>
              </F>
            </Row>
            <details className="rounded-md border p-3 text-sm">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{t('settings.updateAdvanced')}</summary>
              <div className="mt-3 space-y-3">
                <Row>
                  <F label={t('settings.updateAuthHeader')} hint={t('settings.updateAuthHeaderHint')}>
                    <Input value={form.updateWebhookAuthHeader ?? ''} onChange={(e) => set('updateWebhookAuthHeader', e.target.value)} placeholder="Authorization" className="font-mono" />
                  </F>
                  <F label={t('settings.updateAuthScheme')} hint={t('settings.updateAuthSchemeHint')}>
                    <Input value={form.updateWebhookAuthScheme ?? ''} onChange={(e) => set('updateWebhookAuthScheme', e.target.value)} placeholder="Bearer" className="font-mono" />
                  </F>
                </Row>
                <F label={t('settings.updateHeaders')} hint={t('settings.updateHeadersHint')}>
                  <textarea rows={2} value={form.updateWebhookHeaders ?? ''} onChange={(e) => set('updateWebhookHeaders', e.target.value)} placeholder='{"Accept":"application/json"}' className="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs" />
                </F>
                <F label={t('settings.updateBody')} hint={t('settings.updateBodyHint')}>
                  <textarea rows={3} value={form.updateWebhookBody ?? ''} onChange={(e) => set('updateWebhookBody', e.target.value)} placeholder='{"signal":"restart"}' className="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs" />
                </F>
              </div>
            </details>

            <Separator label={t('settings.configImportExport')} />
            <ConfigImportExport />
          </Groups>
        )}

        {/* ────── SÉCURITÉ & RÉTENTION ────── */}
        {tab === 'security' && (
          <Groups scope="security">
            <Row>
              <Toggle
                label={t('settings.require2faForAdmins')}
                hint={t('settings.require2faForAdminsHint')}
                k="require2faForAdmins" form={form} set={set}
              />
              <Toggle
                label={t('settings.trustCloudflareIps')}
                hint={t('settings.trustCloudflareIpsHint')}
                k="trustCloudflareIps" form={form} set={set}
              />
            </Row>

            <Separator label={t('settings.proxyAuthProtection')} />
            <Row>
              <Toggle
                label={t('settings.proxyAuthAutoBanEnabled')}
                hint={t('settings.proxyAuthAutoBanEnabledHint')}
                k="proxyAuthAutoBanEnabled" form={form} set={set}
              />
            </Row>
            {(form.proxyAuthAutoBanEnabled === true || form.proxyAuthAutoBanEnabled === 'true') && (
              <Grid>
                <F label={t('settings.proxyAuthFailBanThreshold')} hint={t('settings.proxyAuthFailBanThresholdHint')}>
                  <Input value={form.proxyAuthFailBanThreshold ?? ''} onChange={(e) => set('proxyAuthFailBanThreshold', e.target.value)} placeholder="15" />
                </F>
                <F label={t('settings.proxyAuthFailBanWindowSec')} hint={t('settings.proxyAuthFailBanWindowSecHint')}>
                  <Input value={form.proxyAuthFailBanWindowSec ?? ''} onChange={(e) => set('proxyAuthFailBanWindowSec', e.target.value)} placeholder="60" />
                </F>
                <F label={t('settings.proxyAuthAutoBanDurationHours')} hint={t('settings.proxyAuthAutoBanDurationHoursHint')}>
                  <Input value={form.proxyAuthAutoBanDurationHours ?? ''} onChange={(e) => set('proxyAuthAutoBanDurationHours', e.target.value)} placeholder="24" />
                </F>
              </Grid>
            )}

            <Separator label={t('settings.vpnProtection')} />
            <Grid>
              <F label={t('settings.vpnBanDurationHours')} hint={t('settings.vpnBanDurationHoursHint')}>
                <Input value={form.vpnBanDurationHours ?? ''} onChange={(e) => set('vpnBanDurationHours', e.target.value)} placeholder="24" />
              </F>
              <F label={t('settings.vpnCheckProvider')} hint={t('settings.vpnCheckProviderHint')}>
                <select
                  value={form.vpnCheckProvider || 'proxycheck'}
                  onChange={(e) => set('vpnCheckProvider', e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                >
                  <option value="proxycheck">proxycheck.io</option>
                  <option value="vpndetection">VPNDetection</option>
                  <option value="ip2location">IP2Location.io</option>
                  <option value="local">{t('avpn.localOpt')}</option>
                </select>
              </F>
              {form.vpnCheckProvider === 'local' ? null : form.vpnCheckProvider === 'vpndetection' ? (
                <F label={t('settings.vpnDetectionApiKey')} hint={t('settings.vpnDetectionApiKeyHint')}>
                  <SecretField k="vpnDetectionApiKey" form={form} set={set} placeholder="VPNDetection (optionnel)" />
                </F>
              ) : form.vpnCheckProvider === 'ip2location' ? (
                <F label={t('settings.ip2locationApiKey')} hint={t('settings.ip2locationApiKeyHint')}>
                  <SecretField k="ip2locationApiKey" form={form} set={set} placeholder="IP2Location.io (optionnel)" />
                </F>
              ) : (
                <F label={t('settings.vpnCheckApiKey')} hint={t('settings.vpnCheckApiKeyHint')}>
                  <SecretField k="vpnCheckApiKey" form={form} set={set} placeholder="proxycheck.io (optionnel)" />
                </F>
              )}
            </Grid>

            <F label={t('avpn.title')} hint={t('avpn.typesHint')}>
              <div className="flex flex-wrap gap-4 pt-1">
                {(['vpn', 'proxy', 'tor', 'datacenter'] as const).map((ty) => {
                  const list = String(form.vpnBlockTypes ?? 'vpn,proxy,tor,datacenter').split(/[\s,;|]+/).filter(Boolean);
                  const on = list.includes(ty);
                  return (
                    <label key={ty} className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => {
                          const next = e.target.checked ? [...list, ty] : list.filter((x) => x !== ty);
                          set('vpnBlockTypes', (next.length ? next : list).join(','));
                        }}
                      />
                      {t(`avpn.type.${ty}`)}
                    </label>
                  );
                })}
              </div>
            </F>

            <Toggle label={t('avpn.localLists')} hint={t('avpn.localListsHint')} k="vpnLocalLists" form={form} set={set} />
            <Grid>
              <F label={t('avpn.cidrSources')} hint={t('avpn.cidrSourcesHint')}>
                <textarea value={form.vpnCidrSources ?? ''} onChange={(e) => set('vpnCidrSources', e.target.value)} rows={3} spellCheck={false} className="w-full rounded-md border border-input bg-background p-2 font-mono text-xs" placeholder="vpn|https://raw.githubusercontent.com/…" />
              </F>
              <F label={t('avpn.quotaLimits')} hint={t('avpn.quotaLimitsHint')}>
                <textarea value={form.vpnCheckQuota ?? ''} onChange={(e) => set('vpnCheckQuota', e.target.value)} rows={3} spellCheck={false} className="w-full rounded-md border border-input bg-background p-2 font-mono text-xs" placeholder='{"proxycheck":{"limit":1000,"period":"day"}}' />
              </F>
            </Grid>
            <AntiVpnStatus />

            <Separator label={t('settings.retention')} />
            <Grid>
              <F label={t('settings.notificationRetentionDays')} hint={t('settings.notificationRetentionDaysHint')}>
                <Input value={form.notificationRetentionDays ?? ''} onChange={(e) => set('notificationRetentionDays', e.target.value)} placeholder="30" />
              </F>
              <F label={t('settings.auditLogRetentionMonths')} hint={t('settings.auditLogRetentionMonthsHint')}>
                <Input value={form.auditLogRetentionMonths ?? ''} onChange={(e) => set('auditLogRetentionMonths', e.target.value)} placeholder="12" />
              </F>
              <F label={t('settings.poolHealthSnapshotRetentionDays')} hint={t('settings.poolHealthSnapshotRetentionDaysHint')}>
                <Input value={form.poolHealthSnapshotRetentionDays ?? ''} onChange={(e) => set('poolHealthSnapshotRetentionDays', e.target.value)} placeholder="7" />
              </F>
              <F label={t('settings.trafficSnapshotRetentionDays')} hint={t('settings.trafficSnapshotRetentionDaysHint')}>
                <Input value={form.trafficSnapshotRetentionDays ?? ''} onChange={(e) => set('trafficSnapshotRetentionDays', e.target.value)} placeholder="7" />
              </F>
            </Grid>
          </Groups>
        )}

        {/* ────── THÈME ────── */}
        {tab === 'theme' && <ThemeTab defaultTheme={DEFAULT_THEME} />}

        {/* ────── PROXY PUBLIC ────── */}
        {tab === 'proxy' && (
          <>
            <Grid>
              <F label={t('setup.proxyHost')} hint={t('settings.proxyHostHint')}>
                <Input value={form.publicProxyHost ?? ''} onChange={(e) => set('publicProxyHost', e.target.value)} placeholder="prx.uhq.monster" />
              </F>
              <F label={t('setup.proxyPort')} hint={t('settings.proxyPortHint')}>
                <Input value={form.publicProxyPort ?? ''} onChange={(e) => set('publicProxyPort', e.target.value)} placeholder="990" />
              </F>
              <F label={t('settings.proxyTimeout')} hint={t('settings.proxyTimeoutHint')}>
                <Input value={form.proxyTimeout ?? ''} onChange={(e) => set('proxyTimeout', e.target.value)} placeholder="3" />
              </F>
              <F label={t('settings.proxyRacingTimeout')} hint={t('settings.proxyRacingTimeoutHint')}>
                <Input value={form.proxyRacingTimeout ?? ''} onChange={(e) => set('proxyRacingTimeout', e.target.value)} placeholder="1.5" />
              </F>
              <F label={t('settings.connectionIdleTimeout')} hint={t('settings.connectionIdleTimeoutHint')}>
                <Input value={form.connectionIdleTimeout ?? ''} onChange={(e) => set('connectionIdleTimeout', e.target.value)} placeholder="600" />
              </F>
            </Grid>

            <Row>
              <Toggle label={t('settings.usernameOptions')} hint={t('settings.usernameOptionsHint')} k="usernameOptionsEnabled" form={form} set={set} />
            </Row>

            <ProxyOverridesSummary />
          </>
        )}

        {/* ────── SCRAPER & CHECKER ────── */}
        {tab === 'scraper' && (
          <Groups scope="scraper">
            <Grid>
              <F label={t('settings.scrapeInterval')} hint={t('settings.scrapeIntervalHint')}>
                <Input value={form.scrapeInterval ?? ''} onChange={(e) => set('scrapeInterval', e.target.value)} placeholder="3600" />
              </F>
              <F label={t('settings.proxyCheckInterval')} hint={t('settings.proxyCheckIntervalHint')}>
                <Input value={form.proxyCheckInterval ?? ''} onChange={(e) => set('proxyCheckInterval', e.target.value)} placeholder="900" />
              </F>
              <F label={t('settings.geoInterval')} hint={t('settings.geoIntervalHint')}>
                <Input value={form.geoResolveInterval ?? ''} onChange={(e) => set('geoResolveInterval', e.target.value)} placeholder="600" />
              </F>
              <F label={t('settings.concurrency')} hint={t('settings.concurrencyHint')}>
                <Input value={form.checkerConcurrency ?? ''} onChange={(e) => set('checkerConcurrency', e.target.value)} placeholder="500" />
              </F>
              <F label={t('settings.checkerTimeout')} hint={t('settings.checkerTimeoutHint')}>
                <Input value={form.checkerTimeout ?? ''} onChange={(e) => set('checkerTimeout', e.target.value)} placeholder="5" />
              </F>
              <F label={t('settings.scraperMinPoolSize')} hint={t('settings.scraperMinPoolSizeHint')}>
                <Input value={form.scraperMinPoolSize ?? ''} onChange={(e) => set('scraperMinPoolSize', e.target.value)} placeholder="5000" />
              </F>
            </Grid>

            <Separator label={t('settings.deadProxies')} />

            <Row>
              <Toggle
                label={t('settings.skipDeadProxies')}
                hint={t('settings.skipDeadProxiesHint')}
                k="skipDeadProxies" form={form} set={set}
              />
            </Row>
            {(form.skipDeadProxies === true || form.skipDeadProxies === 'true') && (
              <Grid>
                <F label={t('settings.deadProxyMaxRetries')} hint={t('settings.deadProxyMaxRetriesHint')}>
                  <Input value={form.deadProxyMaxRetries ?? ''} onChange={(e) => set('deadProxyMaxRetries', e.target.value)} placeholder="3" />
                </F>
              </Grid>
            )}

            <Grid>
              <F label={t('settings.deadProxyPurge')} hint={t('settings.deadProxyPurgeHint')}>
                <select value={form.deadProxyPurge || 'off'} onChange={(e) => set('deadProxyPurge', e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                  <option value="off">{t('settings.deadProxyPurgeOff')}</option>
                  <option value="archived">{t('settings.deadProxyPurgeArchived')}</option>
                  <option value="ko">{t('settings.deadProxyPurgeKo')}</option>
                </select>
              </F>
            </Grid>
            {(form.deadProxyPurge === 'archived' || form.deadProxyPurge === 'ko') && (
              <Row>
                <Toggle label={t('settings.deadProxyPurgeManual')} hint={t('settings.deadProxyPurgeManualHint')} k="deadProxyPurgeManual" form={form} set={set} />
              </Row>
            )}

            <Separator label={t('settings.checkerBehavior')} />

            <Row>
              <Toggle
                label={t('settings.checkerAutoStart')}
                hint={t('settings.checkerAutoStartHint')}
                k="checkerAutoStartEnabled" form={form} set={set}
              />
              <Toggle
                label={t('settings.checkerPrioritizeUnknown')}
                hint={t('settings.checkerPrioritizeUnknownHint')}
                k="checkerPrioritizeUnknownCountry" form={form} set={set}
              />
              <Toggle
                label={t('settings.scraperAutoStart')}
                hint={t('settings.scraperAutoStartHint')}
                k="scraperAutoStartEnabled" form={form} set={set}
              />
            </Row>

            <Separator label={t('settings.vpnTitle')} />
            <p className="text-sm text-muted-foreground">{t('settings.vpnIntro')}</p>
            <Grid>
              <F label={t('settings.vpnMaxTunnels')} hint={t('settings.vpnMaxTunnelsHint')}>
                <Input type="number" min={1} max={50000} value={form.vpnMaxTunnels ?? ''} onChange={(e) => set('vpnMaxTunnels', e.target.value)} placeholder="100" />
              </F>
              <F label={t('settings.vpnMaxStored')} hint={t('settings.vpnMaxStoredHint')}>
                <Input type="number" min={0} max={1000000} value={form.vpnMaxStored ?? ''} onChange={(e) => set('vpnMaxStored', e.target.value)} placeholder="50000" />
              </F>
              <F label={t('settings.vpnRotateMinutes')} hint={t('settings.vpnRotateMinutesHint')}>
                <Input type="number" min={0} max={1440} value={form.vpnRotateMinutes ?? ''} onChange={(e) => set('vpnRotateMinutes', e.target.value)} placeholder="10" />
              </F>
              <F label={t('settings.vpnRotatePercent')} hint={t('settings.vpnRotatePercentHint')}>
                <Input type="number" min={1} max={100} value={form.vpnRotatePercent ?? ''} onChange={(e) => set('vpnRotatePercent', e.target.value)} placeholder="34" />
              </F>
              <F label={t('settings.vpnShardSize')} hint={t('settings.vpnShardSizeHint')}>
                <Input type="number" min={1} max={500} value={form.vpnShardSize ?? ''} onChange={(e) => set('vpnShardSize', e.target.value)} placeholder="50" />
              </F>
            </Grid>

            <Separator label={t('settings.integrations')} />

            <CategoryFallbacks />

            <RetryRules />

            <F label={t('settings.scraperProxy')} hint={t('settings.scraperProxyHint')}>
              <SecretField k="scraperProxy" form={form} set={set} placeholder="http://user:pass@ip:port  ou  socks5://ip:port" />
            </F>

            <Grid>
              <F label={t('settings.geoProvider')} hint={t('settings.geoProviderHint')}>
                <select
                  value={form.geoProvider || 'ip-api'}
                  onChange={(e) => set('geoProvider', e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                >
                  <option value="ip-api">ip-api.com</option>
                  <option value="internetdata">InternetData</option>
                </select>
              </F>
              {form.geoProvider === 'internetdata' && (
                <F label={t('settings.internetdataApiKey')} hint={t('settings.internetdataApiKeyHint')}>
                  <SecretField k="internetdataApiKey" form={form} set={set} placeholder="InternetData" />
                </F>
              )}
            </Grid>

            <Grid>
              <F label={t('settings.groqApiKey')} hint={t('settings.groqApiKeyHint')}>
                <SecretField k="groqApiKey" form={form} set={set} placeholder="gsk_xxxxxxxxxxxxxxxxxxxx" />
              </F>
            </Grid>
          </Groups>
        )}

        {/* ────── SMTP & E-MAILS ────── */}
        {tab === 'smtp' && (
          <Groups scope="smtp">
            <Separator label={t('settings.smtpServer')} />
            <Grid>
              <F label={t('settings.smtpHost')} hint={t('settings.smtpHostHint')}>
                <Input value={form.smtpHost ?? ''} onChange={(e) => set('smtpHost', e.target.value)} placeholder="smtp.gmail.com" />
              </F>
              <F label={t('settings.smtpPort')} hint={t('settings.smtpPortHint')}>
                <Input value={form.smtpPort ?? ''} onChange={(e) => set('smtpPort', e.target.value)} placeholder="587" />
              </F>
              <F label={t('settings.smtpUser')} hint={t('settings.smtpUserHint')}>
                <Input value={form.smtpUser ?? ''} onChange={(e) => set('smtpUser', e.target.value)} placeholder="noreply@example.com" />
              </F>
              <F label={t('settings.smtpPass')} hint={t('settings.smtpPassHint')}>
                <SecretField k="smtpPass" form={form} set={set} placeholder="••••••••••••" />
              </F>
              <F label={t('settings.smtpFrom')} hint={t('settings.smtpFromHint')}>
                <Input value={form.smtpFrom ?? ''} onChange={(e) => set('smtpFrom', e.target.value)} placeholder="UHQ Panel OS <noreply@example.com>" />
              </F>
              <Row>
                <Toggle label={t('settings.smtpSecure')} hint={t('settings.smtpSecureHint')} k="smtpSecure" form={form} set={set} />
              </Row>
            </Grid>

            <Separator label={t('settings.notifications')} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Toggle label={t('settings.customerAlerts')} hint={t('settings.customerAlertsHint')} k="customerAlertsEnabled" form={form} set={set} />
              <Toggle label={t('settings.emailResetEnabled')} hint={t('settings.emailResetEnabledHint')} k="emailResetEnabled" form={form} set={set} />
            </div>

            <Separator label={t('mail.title')} />
            <p className="text-xs text-muted-foreground leading-relaxed">{t('mail.intro')}</p>
            <Grid>
              <F label={t('mail.headerText')} hint={t('mail.headerTextHint')}>
                <Input value={form.emailHeaderText ?? ''} maxLength={200} onChange={(e) => set('emailHeaderText', e.target.value)} placeholder={t('mail.headerTextPh')} />
              </F>
              <F label={t('mail.language')} hint={t('mail.languageHint')}>
                <select
                  value={form.emailLanguage || 'fr'}
                  onChange={(e) => set('emailLanguage', e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="fr">Français</option>
                  <option value="en">English</option>
                </select>
              </F>
              <F label={t('mail.footerText')} hint={t('mail.footerTextHint')} className="sm:col-span-2">
                <textarea
                  value={form.emailFooterText ?? ''}
                  maxLength={500}
                  rows={2}
                  onChange={(e) => set('emailFooterText', e.target.value)}
                  placeholder={t('mail.footerTextPh')}
                  className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
              </F>
            </Grid>
            <p className="text-[11px] text-muted-foreground">{t('mail.brandNote')}</p>
            <EmailTemplates defaultLang={form.emailLanguage === 'en' ? 'en' : 'fr'} />

            <Separator label={t('settings.autoReports')} />
            <Toggle label={t('settings.smtpReportsEnabled')} hint={t('settings.smtpReportsEnabledHint')} k="smtpReportsEnabled" form={form} set={set} />
            {(form.smtpReportsEnabled === true || form.smtpReportsEnabled === 'true') && (
              <Grid className="mt-3 pl-1">
                <F label={t('settings.smtpReportEmail')} hint={t('settings.smtpReportEmailHint')}>
                  <Input value={form.smtpReportEmail ?? ''} onChange={(e) => set('smtpReportEmail', e.target.value)} placeholder="admin@example.com" />
                </F>
                <F label={t('settings.smtpReportFrequency')} hint={t('settings.smtpReportFrequencyHint')}>
                  <select
                    value={form.smtpReportFrequency || 'daily'}
                    onChange={(e) => set('smtpReportFrequency', e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {REPORT_FREQUENCIES.map((f) => (
                      <option key={f.value} value={f.value}>{t(f.labelKey as any)}</option>
                    ))}
                  </select>
                </F>
              </Grid>
            )}

            <Separator label={t('settings.test')} />
            <SmtpTestCard />
          </Groups>
        )}

        {/* ────── CAPTCHA ────── */}
        {tab === 'captcha' && (
          <>
            <F label={t('settings.captchaProvider')} hint={t('settings.captchaHint')}>
              <div className="flex flex-wrap gap-2 mt-1">
                {CAPTCHA_PROVIDERS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => set('captchaProvider', p)}
                    className={cn(
                      'rounded-full border px-4 py-1.5 text-sm font-medium transition-colors',
                      (form.captchaProvider || 'none') === p
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'border-input bg-background hover:bg-muted text-foreground',
                    )}
                  >
                    {p === 'none' ? t('settings.captchaProviderNone') : p}
                  </button>
                ))}
              </div>
            </F>

            {form.captchaProvider && form.captchaProvider !== 'none' && (
              <>
                <Separator label={t('settings.keys')} />
                <Grid>
                  <F label={t('settings.captchaSiteKey')} hint={t('settings.captchaSiteKeyHint')}>
                    <Input value={form.captchaSiteKey ?? ''} onChange={(e) => set('captchaSiteKey', e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
                  </F>
                  <F label={t('settings.captchaSecretKey')} hint={t('settings.captchaSecretKeyHint')}>
                    <SecretField k="captchaSecretKey" form={form} set={set} placeholder="••••••••••••••••••••••••••" />
                  </F>
                  {form.captchaProvider === 'cap' && (
                    <F label={t('settings.captchaCapEndpoint')} hint={t('settings.captchaCapEndpointHint')} className="sm:col-span-2">
                      <Input value={form.captchaCapEndpoint ?? ''} onChange={(e) => set('captchaCapEndpoint', e.target.value)} placeholder="https://cap.trycap.dev" />
                    </F>
                  )}
                </Grid>
              </>
            )}
          </>
        )}

        {/* ────── WEBHOOKS ────── */}
        {tab === 'webhooks' && (
          <Groups scope="webhooks">
            <p className="text-sm text-muted-foreground">
              {t('settings.webhooksDesc')}
            </p>

            <Separator label={t('settings.healthAlerts')} />
            <Toggle
              label={t('settings.healthAlertsEnabled')}
              hint={t('settings.healthAlertsHint')}
              k="healthAlertsEnabled" form={form} set={set}
            />
            <F label={t('settings.heartbeatUrl')} hint={t('settings.heartbeatUrlHint')}>
              <Input
                value={form.heartbeatUrl ?? ''}
                onChange={(e) => set('heartbeatUrl', e.target.value)}
                placeholder="https://hc-ping.com/xxxxxxxx-xxxx-xxxx"
              />
            </F>

            <Separator label={t('settings.poolLowAlert')} />
            <Toggle
              label={t('settings.poolLowAlertEnabled')}
              hint={t('settings.poolLowAlertHint')}
              k="poolLowAlertEnabled" form={form} set={set}
            />
            {(form.poolLowAlertEnabled === true || form.poolLowAlertEnabled === 'true') && (
              <F label={t('settings.poolLowThreshold')} hint={t('settings.poolLowThresholdHint')}>
                <Input
                  type="number" min={1} max={99}
                  value={form.poolLowThresholdPct ?? ''}
                  onChange={(e) => set('poolLowThresholdPct', e.target.value)}
                  className="max-w-[120px]"
                />
              </F>
            )}

            <Separator label={t('settings.discordAlerts')} />
            <Toggle
              label={t('settings.enableDiscord')}
              hint={t('settings.enableDiscordHint')}
              k="discordAlertsEnabled" form={form} set={set}
            />
            {(form.discordAlertsEnabled === true || form.discordAlertsEnabled === 'true') && (
              <>
                <F label={t('settings.discordWebhook')} hint={t('settings.discordWebhookHint')}>
                  <SecretField k="discordWebhookUrl" form={form} set={set} placeholder="https://discord.com/api/webhooks/..." />
                </F>
                <WebhookTestButton target="discord" />
              </>
            )}

            <Separator label={t('settings.slackAlerts')} />
            <Toggle
              label={t('settings.enableSlack')}
              hint={t('settings.enableSlackHint')}
              k="slackAlertsEnabled" form={form} set={set}
            />
            {(form.slackAlertsEnabled === true || form.slackAlertsEnabled === 'true') && (
              <>
                <F label={t('settings.slackWebhook')} hint={t('settings.slackWebhookHint')}>
                  <SecretField k="slackWebhookUrl" form={form} set={set} placeholder="https://hooks.slack.com/services/..." />
                </F>
                <WebhookTestButton target="slack" />
              </>
            )}

            <Separator label={t('settings.bloumechatAlerts')} />
            <Toggle
              label={t('settings.enableBloumechat')}
              hint={t('settings.enableBloumechatHint')}
              k="bloumechatAlertsEnabled" form={form} set={set}
            />
            {(form.bloumechatAlertsEnabled === true || form.bloumechatAlertsEnabled === 'true') && (
              <>
                <F label={t('settings.bloumechatWebhook')} hint={t('settings.bloumechatWebhookHint')}>
                  <SecretField k="bloumechatWebhookUrl" form={form} set={set} placeholder="https://bloumechat.com/api/v2/webhooks/.../..." />
                </F>
                <WebhookTestButton target="bloumechat" />
              </>
            )}
            <F label={t('settings.outWebhook')} hint={t('settings.outWebhookHint')}>
              <SecretField k="outgoingWebhookUrl" form={form} set={set} placeholder="https://exemple.fr/hooks/uhq" />
            </F>
            <F label={t('settings.outWebhookSecret')} hint={t('settings.outWebhookSecretHint')}>
              <SecretField k="outgoingWebhookSecret" form={form} set={set} placeholder="" />
            </F>
          </Groups>
        )}

        {/* ────── BACKUPS ────── */}
        {tab === 'backups' && (
          <>
            {/* Import / Export Settings */}
            <div className="rounded-xl border bg-muted/10 p-5 space-y-4">
              <h3 className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">
                {t('settings.configParams')}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t('settings.configParamsHint')}
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button type="button" variant="outline" size="sm" onClick={handleExportSettings} className="gap-1.5">
                  <Download className="h-3.5 w-3.5" />
                  {t('settings.backupSettingsExport')}
                </Button>
                <label className="inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent/80 transition-colors cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  <span>{t('settings.backupSettingsImport')}</span>
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleImportSettings}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* Database Backups Scheduler */}
            <div className="rounded-xl border bg-muted/10 p-5 space-y-4">
              <h3 className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">
                {t('settings.backups')}
              </h3>
              
              <Toggle
                label={t('settings.backupEnabled')}
                hint={t('settings.backupEnabledHint')}
                k="backupDatabaseEnabled" form={form} set={set}
              />
              <BackupAutoStatus />

              {(form.backupDatabaseEnabled === true || form.backupDatabaseEnabled === 'true') && (
                <Grid className="pt-2">
                  <F label={t('settings.backupCron')} hint={t('settings.backupCronHint')}>
                    <Input
                      value={form.backupIntervalCron ?? ''}
                      onChange={(e) => set('backupIntervalCron', e.target.value)}
                      placeholder="0 0 * * *"
                    />
                  </F>

                  <F label={t('settings.backupStorage')} hint={t('settings.backupStorageHint')}>
                    <select
                      value={form.backupStorageType || 'local'}
                      onChange={(e) => set('backupStorageType', e.target.value)}
                      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <option value="local">{t('settings.backupStorageLocal')}</option>
                      <option value="s3">{t('settings.backupStorageS3')}</option>
                    </select>
                  </F>
                </Grid>
              )}

              {/* Local config options */}
              {(form.backupDatabaseEnabled === true || form.backupDatabaseEnabled === 'true') && (form.backupStorageType || 'local') === 'local' && (
                <F label={t('settings.backupLocalPath')} hint={t('settings.backupLocalPathHint')}>
                  <Input
                    value={form.backupLocalPath ?? ''}
                    onChange={(e) => set('backupLocalPath', e.target.value)}
                    placeholder="./data/backups"
                  />
                </F>
              )}

              {/* S3 config options */}
              {(form.backupDatabaseEnabled === true || form.backupDatabaseEnabled === 'true') && (form.backupStorageType || 'local') === 's3' && (
                <div className="border-t pt-4 space-y-4">
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase">{t('settings.s3Config')}</h4>
                  <Grid>
                    <F label={t('settings.backupS3Endpoint')} hint={t('settings.backupS3EndpointHint')}>
                      <Input
                        value={form.backupS3Endpoint ?? ''}
                        onChange={(e) => set('backupS3Endpoint', e.target.value)}
                        placeholder="https://s3.eu-west-3.amazonaws.com"
                      />
                    </F>
                    <F label={t('settings.backupS3Region')} hint={t('settings.backupS3RegionHint')}>
                      <Input
                        value={form.backupS3Region ?? ''}
                        onChange={(e) => set('backupS3Region', e.target.value)}
                        placeholder="us-east-1"
                      />
                    </F>
                    <F label={t('settings.backupS3Bucket')} hint={t('settings.backupS3BucketHint')}>
                      <Input
                        value={form.backupS3Bucket ?? ''}
                        onChange={(e) => set('backupS3Bucket', e.target.value)}
                        placeholder="my-uhq-backups"
                      />
                    </F>
                    <F label={t('settings.backupS3AccessKey')} hint={t('settings.backupS3AccessKeyHint')}>
                      <Input
                        value={form.backupS3AccessKey ?? ''}
                        onChange={(e) => set('backupS3AccessKey', e.target.value)}
                        placeholder="AKIAIOSFODNN7EXAMPLE"
                      />
                    </F>
                    <F label={t('settings.backupS3SecretKey')} hint={t('settings.backupS3SecretKeyHint')}>
                      <SecretField k="backupS3SecretKey" form={form} set={set} placeholder="••••••••••••••••" />
                    </F>
                  </Grid>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleTestS3}
                    disabled={s3TestBusy || !form.backupS3Bucket}
                    className="gap-1.5"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', s3TestBusy && 'animate-spin')} />
                    {t('settings.backupS3Test')}
                  </Button>
                </div>
              )}
            </div>

            {/* Manual Run actions and Backups list */}
            <div className="rounded-xl border bg-muted/10 p-5 space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="text-sm font-semibold tracking-wide uppercase text-muted-foreground">
                  {t('settings.backupListTitle')}
                </h3>
                <div className="flex items-center gap-2">
                  <select
                    value={manualBackupStorage}
                    onChange={(e) => setManualBackupStorage(e.target.value as 'local' | 's3')}
                    title={t('settings.backupNowStorageHint')}
                    className="h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <option value="local">{t('settings.backupStorageLocal')}</option>
                    <option value="s3">{t('settings.backupStorageS3')}</option>
                  </select>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleRunBackup}
                    disabled={backupBusy}
                    className="gap-1.5"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', backupBusy && 'animate-spin')} />
                    {t('settings.backupNow')}
                  </Button>
                </div>
              </div>

              {/* List table */}
              <div className="overflow-hidden rounded-lg border bg-card">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b bg-muted/40 font-medium text-muted-foreground">
                      <th className="p-3">{t('settings.backupFile')}</th>
                      <th className="p-3">{t('settings.backupSize')}</th>
                      <th className="p-3">{t('settings.backupLocation')}</th>
                      <th className="p-3">{t('settings.backupDate')}</th>
                      <th className="p-3 text-right">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!backupsList || backupsList.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-4 text-center text-muted-foreground">
                          {t('settings.backupNone')}
                        </td>
                      </tr>
                    ) : (
                      backupsList.map((b: any) => (
                        <tr key={b.filename} className="border-b hover:bg-muted/10 transition-colors">
                          <td className="p-3 font-mono text-[11px] truncate max-w-[200px]" title={b.filename}>
                            {b.filename}
                          </td>
                          <td className="p-3 text-muted-foreground">
                            {formatSize(b.size)}
                          </td>
                          <td className="p-3">
                            <span className={cn(
                              'inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase',
                              b.storage === 's3' ? 'bg-blue-500/10 text-blue-500' : 'bg-green-500/10 text-green-500'
                            )}>
                              {b.storage}
                            </span>
                          </td>
                          <td className="p-3 text-muted-foreground">
                            {new Date(b.updatedAt).toLocaleString()}
                          </td>
                          <td className="p-3 text-right space-x-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={backupBusy}
                              onClick={() => handleRestoreBackup(b.filename)}
                            >
                              {t('settings.backupRestore')}
                            </Button>
                            <Button type="button" variant="outline" size="sm" onClick={() => setVerifying(b.filename)}>
                              {t('verify.btn')}
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              onClick={() => handleDeleteBackup(b.filename)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* ────── CLÉ API ────── */}
        {tab === 'apikey' && (
          <>
            <p className="text-sm text-muted-foreground">
              Utilisée pour l'API legacy <code className="text-xs bg-muted px-1 py-0.5 rounded">/api/v1</code> via
              l'en-tête <code className="text-xs bg-muted px-1 py-0.5 rounded">X-API-Key</code> ou en mot de passe Basic auth.
            </p>
            <ApiKeyCard />
          </>
        )}

        {/* ────── EXTENSIONS (réglages par addon embarqué) ────── */}
        {tab === 'extensions' && <ExtensionsTab />}

        {/* ── Save bottom (dans la colonne de contenu, pas sous la sidebar) ── */}
        {tab !== 'extensions' && (
          <div className="flex justify-end pt-4">
            <Button type="submit">{t('common.save')}</Button>
          </div>
        )}

        </div>
      </div>

    </form>
  );
}

// ── Layout helpers ───────────────────────────────────────────────────────────

function Grid({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('grid gap-4 sm:grid-cols-2', className)}>{children}</div>;
}

function Row({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('flex flex-col gap-3', className)}>{children}</div>;
}

/** Section repliable : seul l'en-tête est visible, un clic affiche les champs à modifier (état mémorisé). */
function Collapse({ id, title, icon: Icon, hint, children, defaultOpen = false }: { id: string; title: React.ReactNode; icon?: React.ElementType; hint?: React.ReactNode; children: React.ReactNode; defaultOpen?: boolean }) {
  const key = `uhq_settings_open:${id}`;
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? defaultOpen : v === '1';
    } catch {
      return defaultOpen;
    }
  });
  const toggle = () =>
    setOpen((v) => {
      try { localStorage.setItem(key, v ? '0' : '1'); } catch { /* stockage indisponible */ }
      return !v;
    });
  return (
    <div className="rounded-xl border bg-card">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors hover:bg-muted/40">
        {Icon && <Icon className="h-4 w-4 shrink-0 text-primary" />}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{title}</span>
          {hint && !open && <span className="block truncate text-xs text-muted-foreground">{hint}</span>}
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="space-y-5 border-t px-4 py-4">{children}</div>}
    </div>
  );
}

/** Découpe le contenu d'un onglet sur ses <Separator> : chaque séparateur devient une section repliable. */
function Groups({ scope, children }: { scope: string; children: React.ReactNode }) {
  const out: React.ReactNode[] = [];
  let head: React.ReactNode[] = [];
  let cur: { label: string; items: React.ReactNode[] } | null = null;
  const flush = () => {
    if (cur) {
      out.push(<Collapse key={`${scope}:${cur.label}`} id={`${scope}:${cur.label}`} title={cur.label}>{cur.items}</Collapse>);
      cur = null;
    }
  };
  const walk = (nodes: React.ReactNode) => {
    React.Children.toArray(nodes).forEach((n) => {
      if (React.isValidElement(n) && n.type === React.Fragment) return walk((n.props as any).children);
      if (React.isValidElement(n) && n.type === Separator) {
        flush();
        cur = { label: String((n.props as any).label), items: [] };
      } else if (cur) cur.items.push(n);
      else head.push(n);
    });
  };
  walk(children);
  flush();
  return (
    <>
      {head}
      {out}
    </>
  );
}

function Separator({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 pt-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground whitespace-nowrap">{label}</span>
      <hr className="flex-1 border-border" />
    </div>
  );
}

// ── Tableau de bord stats (taille BDD + compteurs de lignes) ─────────────────

function DbStatsCard() {
  const t = useT();
  const { data, isLoading, refetch, isRefetching } = useQuery({
    queryKey: ['monitoring', 'db-stats'],
    queryFn: async () => (await api.get('/monitoring/db-stats')).data.data as {
      size_bytes: number | null;
      size_mb: number | null;
      rows: Record<string, number>;
    },
  });

  const rowLabels: Record<string, string> = {
    backend_proxies: 'Proxies (pool)',
    user_proxies: 'Comptes proxy',
    proxy_usage: "Lignes d'usage (trafic)",
    audit_logs: "Journaux d'audit",
    scraper_sources: 'Sources scraper',
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Base de données</h3>
          <p className="text-xs text-muted-foreground">Taille sur disque et volumétrie des principales tables.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => refetch()} disabled={isRefetching}>
          <RefreshCw className={cn('h-3.5 w-3.5 mr-1.5', isRefetching && 'animate-spin')} />
          Actualiser
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-lg border border-border p-4">
          <div className="text-xs text-muted-foreground">Taille de la base</div>
          <div className="text-2xl font-bold mt-1">
            {isLoading ? '…' : data?.size_mb != null ? `${data.size_mb} MB` : 'N/A'}
          </div>
        </div>
        {data && Object.entries(rowLabels).map(([key, label]) => (
          <div key={key} className="rounded-lg border border-border p-4">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="text-2xl font-bold mt-1">{(data.rows?.[key] ?? 0).toLocaleString()}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Import / export config complète (settings non-secrets + sources scraper) ─

function ConfigImportExport() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);

  const exportConfig = async () => {
    setBusy(true);
    try {
      const { data } = await api.get('/settings/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `uhq-panel-config-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Configuration exportée.');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setSummary(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const payload = parsed.data ?? parsed; // accepte le format export brut ou { data: {...} }
      const { data } = await api.post('/settings/import', payload);
      setSummary(`${data.importedSettings} setting(s) et ${data.importedSources} source(s) scraper importés.`);
      toast.success('Configuration importée. Rechargez la page pour voir les changements.');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground max-w-xl">
        Exportez les settings (hors secrets : mots de passe SMTP, clés API/webhooks non inclus) et les sources
        scraper pour les réimporter sur une autre instance UHQ Panel OS.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" onClick={exportConfig} disabled={busy}>
          <Download className="h-4 w-4 mr-2" /> Exporter la config
        </Button>
        <label className="inline-flex">
          <Button type="button" variant="outline" disabled={busy} asChild>
            <span className="cursor-pointer">
              <Upload className="h-4 w-4 mr-2" /> Importer une config
            </span>
          </Button>
          <input type="file" accept="application/json,.json" className="hidden" onChange={onFile} />
        </label>
      </div>
      {summary && <p className="text-xs text-muted-foreground">{summary}</p>}
    </div>
  );
}

// ── Onglet Thème (color pickers façon tweakcn) ──────────────────────────────

const VAR_GROUPS: { label: string; vars: ThemeVar[] }[] = [
  { label: 'Principal', vars: ['primary', 'primary-foreground', 'ring'] },
  { label: 'Fond & texte', vars: ['background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground'] },
  { label: 'Secondaire & accent', vars: ['secondary', 'secondary-foreground', 'accent', 'accent-foreground', 'muted', 'muted-foreground'] },
  { label: 'États & bordures', vars: ['destructive', 'destructive-foreground', 'border', 'input'] },
  { label: 'Barre latérale', vars: ['sidebar', 'sidebar-foreground', 'sidebar-primary', 'sidebar-accent', 'sidebar-border'] },
];

const TWEAKCN_GALLERY = [
  'amber-minimal', 'bubblegum', 'caffeine', 'cyberpunk', 'doom-64', 'mono',
  'nature', 'ocean-breeze', 'supabase', 'twitter', 'vercel', 'violet-bloom',
];

function ThemeTab({ defaultTheme }: { defaultTheme: ThemeColors }) {
  const t = useT();
  const themeCtx = useTheme();
  const [mode, setMode] = useState<'light' | 'dark'>('light');
  const [draft, setDraft] = useState<ThemeColors>(themeCtx.customColors ?? defaultTheme);
  const [busy, setBusy] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importBusy, setImportBusy] = useState<string | null>(null);

  const importFromUrl = async (url: string) => {
    setImportBusy(url);
    try {
      const { data } = await api.post('/settings/theme/import-url', { url });
      const next: ThemeColors = {
        light: { ...defaultTheme.light, ...data.data.light },
        dark: { ...defaultTheme.dark, ...data.data.dark },
      };
      setDraft(next);
      themeCtx.preview(next);
      toast.success(`Thème "${data.data.name || 'importé'}" chargé en aperçu — cliquez Enregistrer pour l'appliquer.`);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setImportBusy(null);
    }
  };

  const importFromGallery = (slug: string) => importFromUrl(`https://tweakcn.com/r/themes/${slug}.json`);

  useEffect(() => {
    if (themeCtx.customColors) setDraft(themeCtx.customColors);
  }, [themeCtx.customColors]);

  const setVar = (key: ThemeVar, hex: string) => {
    const next: ThemeColors = { ...draft, [mode]: { ...draft[mode], [key]: hexToHslTriplet(hex) } };
    setDraft(next);
    themeCtx.preview(next); // aperçu live immédiat
  };

  const save = async () => {
    setBusy(true);
    try {
      await themeCtx.save(draft);
      toast.success(t('settings.themeSaved') !== 'settings.themeSaved' ? t('settings.themeSaved') : 'Thème enregistré.');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    setBusy(true);
    try {
      await themeCtx.reset();
      setDraft(defaultTheme);
      toast.success(t('settings.themeReset') !== 'settings.themeReset' ? t('settings.themeReset') : 'Thème réinitialisé (défaut Claude).');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <p className="text-sm text-muted-foreground max-w-xl">
          Personnalisez les couleurs du panel (compatible export{' '}
          <a href="https://tweakcn.com" target="_blank" rel="noreferrer" className="underline text-primary">tweakcn.com</a>).
          Chaque champ correspond à une variable CSS shadcn. Le thème par défaut ("Claude") reste la base si vous réinitialisez.
        </p>
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex rounded-md border overflow-hidden">
            <button
              type="button"
              onClick={() => setMode('light')}
              className={cn('px-3 py-1.5 text-sm', mode === 'light' ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted')}
            >
              Clair
            </button>
            <button
              type="button"
              onClick={() => setMode('dark')}
              className={cn('px-3 py-1.5 text-sm', mode === 'dark' ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted')}
            >
              Sombre
            </button>
          </div>
          <Button type="button" variant="outline" onClick={reset} disabled={busy}>
            <RotateCcw className="h-4 w-4 mr-2" />
            Réinitialiser
          </Button>
          <Button type="button" onClick={save} disabled={busy}>
            {t('common.save')}
          </Button>
        </div>
      </div>

      {/* Import tweakcn.com : galerie de presets + URL libre */}
      <div className="space-y-3 rounded-lg border p-4 bg-muted/20">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <p className="text-sm font-medium">Importer un thème tweakcn.com</p>
          <div className="flex items-center gap-2">
            <Input
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              placeholder="https://tweakcn.com/r/themes/mon-theme.json"
              className="w-72 h-8 text-xs"
            />
            <Button
              type="button" size="sm" variant="outline"
              disabled={!importUrl || !!importBusy}
              onClick={() => importFromUrl(importUrl)}
            >
              {importBusy === importUrl ? '...' : 'Importer'}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {TWEAKCN_GALLERY.map((slug) => (
            <button
              key={slug}
              type="button"
              disabled={!!importBusy}
              onClick={() => importFromGallery(slug)}
              className={cn(
                'px-2.5 py-1 rounded-full text-xs border transition-colors capitalize',
                importBusy === `https://tweakcn.com/r/themes/${slug}.json`
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'border-border hover:border-primary hover:text-primary',
              )}
            >
              {slug.replace(/-/g, ' ')}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Cliquer applique un aperçu immédiat (non sauvegardé) — ajustez si besoin puis cliquez Enregistrer.
          Galerie non-exhaustive : collez l'URL de n'importe quel thème depuis{' '}
          <a href="https://tweakcn.com/themes" target="_blank" rel="noreferrer" className="underline text-primary">tweakcn.com/themes</a>.
        </p>
      </div>

      {VAR_GROUPS.map((group) => (
        <div key={group.label} className="space-y-2">
          <Separator label={group.label} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {group.vars.map((v) => {
              const hsl = draft[mode][v] ?? defaultTheme[mode][v] ?? '0 0% 100%';
              return (
                <div key={v} className="flex items-center gap-2 rounded-md border px-2.5 py-1.5">
                  <input
                    type="color"
                    value={hslTripletToHex(hsl)}
                    onChange={(e) => setVar(v, e.target.value)}
                    className="h-7 w-7 shrink-0 rounded border cursor-pointer bg-transparent"
                  />
                  <span className="text-xs font-mono truncate">{v}</span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Récapitulatif des pools/comptes ayant un port et/ou domaine dédié — pour
 * que publicProxyHost/Port (valeurs par défaut) ne masquent pas l'existence
 * de ces surcharges configurées ailleurs (Proxy Pools, Sous-utilisateurs).
 */
function ProxyOverridesSummary() {
  const t = useT();
  const { data: pools } = useQuery({
    queryKey: ['proxy-pools'],
    queryFn: async () => (await api.get('/proxy-pools')).data.data as { id: string; name: string; port: number | null; domain: string | null }[],
  });
  const { data: subUsers } = useQuery({
    queryKey: ['subusers'],
    queryFn: async () => (await api.get('/subusers')).data.data as { id: string; username: string; label: string; port: number | null; domain: string | null }[],
  });

  const poolOverrides = (pools ?? []).filter((p) => p.port != null || p.domain);
  const userOverrides = (subUsers ?? []).filter((u) => u.port != null || u.domain);

  if (!poolOverrides.length && !userOverrides.length) return null;

  return (
    <>
      <Separator label={t('settings.proxyOverrides')} />
      <p className="text-xs text-muted-foreground">{t('settings.proxyOverridesHint')}</p>
      <div className="space-y-2">
        {poolOverrides.map((p) => (
          <OverrideRow key={`pool-${p.id}`} kind={t('pools.title')} label={p.name} domain={p.domain} port={p.port} />
        ))}
        {userOverrides.map((u) => (
          <OverrideRow key={`sub-${u.id}`} kind={t('nav.subusers')} label={`${u.label} (${u.username})`} domain={u.domain} port={u.port} />
        ))}
      </div>
    </>
  );
}

function OverrideRow({
  kind, label, domain, port,
}: {
  kind: string; label: string; domain: string | null; port: number | null;
}) {
  return (
    <div className="flex items-center justify-between rounded-lg border bg-muted/20 px-4 py-2.5 gap-4">
      <p className="min-w-0 truncate text-sm">
        <span className="text-muted-foreground">{kind} · </span>
        <span className="font-medium">{label}</span>
      </p>
      <p className="font-mono text-xs text-muted-foreground whitespace-nowrap">
        {domain || '—'}{port ? `:${port}` : ''}
      </p>
    </div>
  );
}

// ── Field helpers ─────────────────────────────────────────────────────────────

function F({
  label, hint, className, children,
}: {
  label: string; hint?: string; className?: string; children: React.ReactNode;
}) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground leading-snug">{hint}</p>}
    </div>
  );
}

function Toggle({
  label, hint, k, form, set,
}: {
  label: string; hint?: string; k: string;
  form: Record<string, any>; set: (k: string, v: any) => void;
}) {
  return (
    <div className="flex items-center justify-between rounded-lg border bg-muted/20 px-4 py-3 gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted-foreground mt-0.5 leading-snug">{hint}</p>}
      </div>
      <Switch
        checked={form[k] === true || form[k] === 'true'}
        onCheckedChange={(v) => set(k, v)}
      />
    </div>
  );
}

// ── SMTP test ────────────────────────────────────────────────────────────────

function SmtpTestCard() {
  const t = useT();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const test = async () => {
    if (!email) return;
    setBusy(true);
    try {
      const { data } = await api.post('/settings/smtp/test', { email });
      if (data.status === 'success') toast.success(t('settings.smtpTestSent'));
      else toast.error(t('settings.smtpTestFailed'));
    } catch { toast.error(t('settings.smtpTestFailed')); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-wrap items-end gap-3">
      <F label={t('settings.smtpTest')} className="flex-1 min-w-[200px]">
        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('settings.smtpTestEmailPlaceholder')} />
      </F>
      <Button type="button" variant="outline" size="sm" className="mb-[1px]" onClick={test} disabled={busy || !email}>
        <Send className="h-3.5 w-3.5 mr-1.5" />{t('settings.smtpTest')}
      </Button>
    </div>
  );
}

// ── Webhook test ───────────────────────────────────────────────────────────────

function WebhookTestButton({ target }: { target: 'discord' | 'slack' | 'bloumechat' }) {
  const t = useT();
  const [busy, setBusy] = useState(false);

  const test = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/settings/webhook/test', { target });
      if (data.status === 'success') toast.success(t('settings.webhookTestSent'));
      else toast.error(data.message || t('settings.webhookTestFailed'));
    } catch { toast.error(t('settings.webhookTestFailed')); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="outline" size="sm" onClick={test} disabled={busy}>
        <Send className="h-3.5 w-3.5 mr-1.5" />{t('settings.testWebhook')}
      </Button>
    </div>
  );
}

// ── Secret field (masqué, révélable par confirmation du mot de passe) ───────

function SecretField({
  k, form, set, placeholder,
}: {
  k: string; form: Record<string, any>; set: (k: string, v: any) => void; placeholder?: string;
}) {
  const t = useT();
  const [revealed, setRevealed] = useState(false);
  const [prompting, setPrompting] = useState(false);
  const [pwd, setPwd] = useState('');
  const [busy, setBusy] = useState(false);

  const value = form[k] ?? '';
  const isMasked = /^•+$/.test(value);

  const toggle = () => {
    if (revealed) { setRevealed(false); return; }
    if (isMasked) { setPwd(''); setPrompting(true); return; }
    setRevealed(true);
  };

  const confirmReveal = async () => {
    if (!pwd || busy) return;
    setBusy(true);
    try {
      const { data } = await api.post('/settings/reveal', { key: k, password: pwd });
      set(k, data.value ?? '');
      setRevealed(true);
      setPrompting(false);
      setPwd('');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="relative">
        <Input
          type={revealed ? 'text' : 'password'}
          value={value}
          onChange={(e) => { set(k, e.target.value); setRevealed(true); }}
          placeholder={placeholder}
          className="pr-9"
        />
        <button
          type="button"
          onClick={toggle}
          tabIndex={-1}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      </div>
      {prompting && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 p-2">
          <Input
            type="password"
            autoFocus
            value={pwd}
            onChange={(e) => setPwd(e.target.value)}
            placeholder={t('settings.confirmPasswordPlaceholder')}
            className="h-8 max-w-[220px] text-xs"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirmReveal(); } }}
          />
          <Button type="button" size="sm" disabled={busy || !pwd} onClick={confirmReveal}>
            {t('common.confirm')}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { setPrompting(false); setPwd(''); }}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </div>
  );
}

// ── API key ──────────────────────────────────────────────────────────────────

function ApiKeyCard() {
  const t = useT();
  const confirmDialog = useConfirm();
  const [key, setKey]   = useState('');
  const [shown, setShown] = useState(false);
  const [busy, setBusy]   = useState(false);

  const reveal = async () => {
    if (!key) { const { data } = await api.get('/settings/api-key'); setKey(data.apiKey); }
    setShown((s) => !s);
  };
  const regenerate = async () => {
    const ok = await confirmDialog({
      title: t('common.regenerate'),
      description: t('settings.confirmRegenerateApiKey'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const { data } = await api.post('/settings/api-key/regenerate');
      setKey(data.apiKey);
      setShown(true);
      toast.success(t('settings.saved'));
    } catch (err) { toast.error(apiError(err)); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 mt-2">
      <Input readOnly value={shown ? key : key ? '••••••••••••••••' : t('settings.clickReveal')} className="max-w-sm font-mono text-xs" />
      <Button type="button" variant="outline" size="sm" onClick={reveal}>
        {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        <span className="ml-1.5">{shown ? t('common.hide') : t('common.show')}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!key}
        onClick={() => { navigator.clipboard.writeText(key); toast.success(t('common.copy')); }}
      >
        <Copy className="h-3.5 w-3.5" /><span className="ml-1.5">{t('common.copy')}</span>
      </Button>
      <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={regenerate}>
        <RefreshCw className="h-3.5 w-3.5" /><span className="ml-1.5">{t('common.regenerate')}</span>
      </Button>
    </div>
  );
}

// ── Extensions (réglages par addon embarqué) ─────────────────────────────────
// Regroupe, par addon, des réglages qui vivaient auparavant dans la page
// admin de l'addon lui-même (ex. passerelles de paiement Orders) — cohérent
// avec le reste du panel (Général/Sécurité/…), et permet le même mécanisme
// de secret masqué + révélation par mot de passe que SecretField.

function ExtensionsTab() {
  const t = useT();
  const { data: addons } = useQuery({
    queryKey: ['addons-all'],
    queryFn: async () => (await api.get('/addons/all')).data.data as any[],
  });

  // `a.id` est un UUID Prisma généré, jamais le slug de l'addon (cf.
  // Addon.id dans schema.prisma) — un addon officiel embarqué se reconnaît
  // par son baseUrl relatif `/addon-proxy/<slug>` (cf. BundledAddonsService).
  const ordersActive = (addons ?? []).some((a) => a.baseUrl === '/addon-proxy/orders' && a.enabled);
  const resellerActive = (addons ?? []).some((a) => a.baseUrl === '/addon-proxy/reseller' && a.enabled);
  const securityActive = (addons ?? []).some((a) => a.baseUrl === '/addon-proxy/security' && a.enabled);
  const nodesActive = (addons ?? []).some((a) => a.baseUrl === '/addon-proxy/nodes' && a.enabled);
  const anyExtension = ordersActive || resellerActive || securityActive || nodesActive; // futurs addons : ajouter leur condition ici.

  return (
    <div className="space-y-5">
      {!anyExtension && (
        <p className="text-sm text-muted-foreground">{t('settings.extensionsEmpty')}</p>
      )}
      {ordersActive && (
        <Collapse id="ext:orders" icon={ShoppingCart} title={t('settings.extOrdersTitle')} hint={t('settings.extOrdersHint')}>
          <Collapse id="ext:orders:pay" icon={ShoppingCart} title={t('settings.extPayTitle')}>
            <OrdersPaymentSettingsCard />
          </Collapse>
          <Collapse id="ext:orders:inv" icon={FileText} title={t('settings.extInvTitle')}>
            <OrdersInvoiceSettingsCard />
          </Collapse>
        </Collapse>
      )}
      {resellerActive && (
        <Collapse id="ext:reseller" icon={ShoppingCart} title={t('settings.extResellerTitle')}>
          <ResellerSettingsCard />
        </Collapse>
      )}
      {securityActive && (
        <Collapse id="ext:security" icon={ShieldCheck} title={t('settings.extSecTitle')}>
          <SecuritySettingsCard />
        </Collapse>
      )}
      {nodesActive && (
        <Collapse id="ext:nodes" icon={Server} title={t('settings.extNodesTitle')}>
          <NodesSettingsCard />
        </Collapse>
      )}
    </div>
  );
}

// ── Nodes (addon Nodes : serveurs IPv4 / IPv6 transformés en proxies) ──

interface NodesSettings {
  publicUrl: string; addonUrl: string; defaultPort: number; ipv6Count: number; rotationLines: boolean; restrictToPanel: boolean;
  extraAllowedIps: string; autoUpdate: boolean; offlineAfterSec: number; v6FallbackV4: boolean; sharedCategory?: string; agentVersion?: string;
  autoPublicUrl?: string; autoAddonUrl?: string; agentBase?: string | null;
}

function NodesSettingsCard() {
  const t = useT();
  const [s, setS] = useState<NodesSettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    addonApi.get('/nodes/api/settings').then(({ data }) => setS(data)).catch((e) => toast.error(apiError(e)));
  }, []);
  if (!s) return <p className="text-sm text-muted-foreground">{t('app.loading')}</p>;
  const set = <K extends keyof NodesSettings>(k: K, v: NodesSettings[K]) => setS({ ...s, [k]: v });
  const sw = (k: 'rotationLines' | 'restrictToPanel' | 'autoUpdate' | 'v6FallbackV4', label: string, hint?: string) => (
    <div className="flex items-start justify-between gap-4">
      <div><Label className="text-sm">{label}</Label>{hint && <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>}</div>
      <Switch checked={!!s[k]} onCheckedChange={(v) => set(k, v)} />
    </div>
  );
  const save = async () => {
    setSaving(true);
    try {
      const { agentVersion: _v, autoPublicUrl: _a, autoAddonUrl: _b, agentBase: _c, ...body } = s;
      const { data } = await addonApi.put('/nodes/api/settings', body);
      setS(data);
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t('settings.extNodesHint')}</p>
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <div className="text-sm">
          <Label className="text-sm">{t('settings.extNodesDetected')}</Label>
          <p className="font-mono text-xs mt-1 break-all">{s.agentBase || t('settings.extNodesNotDetected')}</p>
          <p className="text-xs text-muted-foreground mt-1">{t('settings.extNodesDetectedHint')}</p>
        </div>
        <F label={t('settings.extNodesPublicUrl')} hint={t('settings.extNodesPublicUrlHint')}>
          <Input value={s.publicUrl} onChange={(e) => set('publicUrl', e.target.value)} placeholder={s.autoPublicUrl || 'https://panel.exemple.fr'} />
        </F>
        <F label={t('settings.extNodesAddonUrl')} hint={t('settings.extNodesAddonUrlHint')}>
          <Input value={s.addonUrl} onChange={(e) => set('addonUrl', e.target.value)} placeholder={s.autoAddonUrl || 'https://nodes.exemple.fr'} />
        </F>
      </div>
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <div className="flex flex-wrap gap-4">
          <F label={t('settings.extNodesPort')}><Input type="number" min={1024} max={65535} className="w-32" value={s.defaultPort} onChange={(e) => set('defaultPort', Number(e.target.value) || 0)} /></F>
          <F label={t('settings.extNodesIpv6Count')}><Input type="number" min={0} max={50000} className="w-32" value={s.ipv6Count} onChange={(e) => set('ipv6Count', Math.max(0, Math.min(50000, Number(e.target.value) || 0)))} /></F>
          <F label={t('settings.extNodesOffline')}><Input type="number" min={15} max={600} className="w-32" value={s.offlineAfterSec} onChange={(e) => set('offlineAfterSec', Number(e.target.value) || 30)} /></F>
        </div>
        <F label={t('settings.extNodesShared')} hint={t('settings.extNodesSharedHint')}>
          <Input value={s.sharedCategory ?? ''} onChange={(e) => set('sharedCategory', e.target.value)} placeholder="Nodes IPv6" className="max-w-xs" />
        </F>
        {sw('rotationLines', t('settings.extNodesRotation'), t('settings.extNodesRotationHint'))}
        {sw('v6FallbackV4', t('settings.extNodesFallback'), t('settings.extNodesFallbackHint'))}
        {sw('autoUpdate', t('settings.extNodesAutoUpdate'), t('settings.extNodesAutoUpdateHint'))}
      </div>
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        {sw('restrictToPanel', t('settings.extNodesRestrict'), t('settings.extNodesRestrictHint'))}
        <F label={t('settings.extNodesExtraIps')} hint={t('settings.extNodesExtraIpsHint')}>
          <textarea className="w-full min-h-[70px] rounded-md border border-input bg-background px-3 py-2 font-mono text-xs" value={s.extraAllowedIps} onChange={(e) => set('extraAllowedIps', e.target.value)} />
        </F>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{t('settings.extNodesAgent').replace('{v}', s.agentVersion ?? '—')}</span>
        <Button type="button" onClick={save} disabled={saving}>{t('common.save')}</Button>
      </div>
    </div>
  );
}

// ── Sécurité (addon Security : empreinte d'appareil avec l'instance BloumeID de l'admin, clés obligatoires) ──

interface SecuritySettings {
  mode: 'monitor' | 'enforce'; protectLogin: boolean; protectRegister: boolean; protectForgot: boolean; requireToken: boolean; failOpen: boolean;
  exemptAdmins: boolean; blockThreshold: number; flagThreshold: number; blockBots: boolean; blockTampering: boolean; blockVpn: boolean;
  maxAccountsPerDevice: number; maxSignupsPerDeviceDay: number; showBadge: boolean; retentionDays: number;
  bloumeidEndpoint: string; bloumeidPublicKey: string; bloumeidSecretKey: string;
}

function SecuritySettingsCard() {
  const t = useT();
  const [s, setS] = useState<SecuritySettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    addonApi.get('/security/api/settings').then(({ data }) => setS(data)).catch((e) => toast.error(apiError(e)));
  }, []);
  if (!s) return <p className="text-sm text-muted-foreground">{t('app.loading')}</p>;
  const set = <K extends keyof SecuritySettings>(k: K, v: SecuritySettings[K]) => setS({ ...s, [k]: v });
  const sw = (k: keyof SecuritySettings, label: string, hint?: string) => (
    <div className="flex items-start justify-between gap-4">
      <div><Label className="text-sm">{label}</Label>{hint && <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>}</div>
      <Switch checked={!!s[k]} onCheckedChange={(v) => set(k, v as never)} />
    </div>
  );
  const num = (k: keyof SecuritySettings, label: string, hint?: string, max = 1000) => (
    <F label={label} hint={hint}><Input type="number" min={0} max={max} value={s[k] as number} onChange={(e) => set(k, Math.max(0, Math.min(max, Number(e.target.value) || 0)) as never)} className="w-32" /></F>
  );
  const save = async () => {
    setSaving(true);
    try { const { data } = await addonApi.put('/security/api/settings', s); setS(data); toast.success(t('settings.saved')); }
    catch (e) { toast.error(apiError(e)); }
    finally { setSaving(false); }
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t('settings.extSecHint')}</p>
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <Label className="text-sm font-medium">{t('settings.extSecBloumeidServer')}</Label>
        <p className="text-xs text-muted-foreground">{t('settings.extSecBloumeidServerHint')}</p>
        <a href="https://github.com/BloumeSAS/BloumeID" target="_blank" rel="noreferrer" className="inline-block text-sm font-medium text-primary underline">github.com/BloumeSAS/BloumeID</a>
        <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
          <li>{t('settings.extSecStep1')}</li>
          <li>{t('settings.extSecStep2').replace('{domain}', window.location.hostname)}</li>
          <li>{t('settings.extSecStep3')}</li>
        </ol>
        <F label={t('settings.extSecBloumeidEndpoint')}><Input value={s.bloumeidEndpoint} onChange={(e) => set('bloumeidEndpoint', e.target.value)} placeholder="https://id.votre-domaine.fr" /></F>
        <F label={t('settings.extSecPublicKey')}><Input value={s.bloumeidPublicKey} onChange={(e) => set('bloumeidPublicKey', e.target.value)} placeholder="bid_pub_…" /></F>
        <F label={t('settings.extSecSecretKey')}><AddonSecretField slug="security" k="bloumeidSecretKey" value={s.bloumeidSecretKey} set={(v) => set('bloumeidSecretKey', v)} placeholder="bid_sec_…" /></F>
        {!(s.bloumeidEndpoint && s.bloumeidPublicKey && s.bloumeidSecretKey) && <p className="text-xs font-medium text-amber-600 dark:text-amber-400">{t('settings.extSecRequired')}</p>}
      </div>
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <Label className="text-sm font-medium">{t('settings.extSecProtection')}</Label>
        <F label={t('settings.extSecMode')} hint={t('settings.extSecModeHint')}>
          <select className="h-9 rounded-md border border-input bg-background px-3 text-sm" value={s.mode} onChange={(e) => set('mode', e.target.value as SecuritySettings['mode'])}>
            <option value="enforce">{t('settings.extSecModeEnforce')}</option>
            <option value="monitor">{t('settings.extSecModeMonitor')}</option>
          </select>
        </F>
        {sw('protectLogin', t('settings.extSecLogin'))}
        {sw('protectRegister', t('settings.extSecRegister'))}
        {sw('protectForgot', t('settings.extSecForgot'))}
        {sw('requireToken', t('settings.extSecRequireToken'), t('settings.extSecRequireTokenHint'))}
        {sw('exemptAdmins', t('settings.extSecExemptAdmins'), t('settings.extSecExemptAdminsHint'))}
        {sw('failOpen', t('settings.extSecFailOpen'), t('settings.extSecFailOpenHint'))}
        {sw('showBadge', t('settings.extSecBadge'))}
      </div>
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <Label className="text-sm font-medium">{t('settings.extSecRules')}</Label>
        <div className="flex flex-wrap gap-4">
          {num('blockThreshold', t('settings.extSecBlockThreshold'), t('settings.extSecThresholdHint'), 100)}
          {num('flagThreshold', t('settings.extSecFlagThreshold'), undefined, 100)}
          {num('maxAccountsPerDevice', t('settings.extSecMaxAccounts'), t('settings.extSecZeroOff'))}
          {num('maxSignupsPerDeviceDay', t('settings.extSecMaxSignups'), t('settings.extSecZeroOff'))}
          {num('retentionDays', t('settings.extSecRetention'), undefined, 365)}
        </div>
        {sw('blockBots', t('settings.extSecBlockBots'))}
        {sw('blockTampering', t('settings.extSecBlockTampering'), t('settings.extSecBlockTamperingHint'))}
        {sw('blockVpn', t('settings.extSecBlockVpn'), t('settings.extSecBlockVpnHint'))}
      </div>
      <div className="flex justify-end"><Button type="button" onClick={save} disabled={saving}>{t('common.save')}</Button></div>
    </div>
  );
}

interface ResellerStatus {
  configured: boolean;
  keyHint: string | null;
}

/** Clé API revendeur UHQ.Monster (addon Reseller) : vérifiée par l'addon avant d'être enregistrée, jamais ré-affichée. */
function ResellerSettingsCard() {
  const t = useT();
  const [status, setStatus] = useState<ResellerStatus | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () =>
    addonApi.get('/reseller/api/reseller/status')
      .then(({ data }) => setStatus(data))
      .catch((e) => toast.error(apiError(e)));
  useEffect(() => { void load(); }, []);

  const save = async () => {
    setBusy(true);
    try {
      const { data } = await addonApi.put('/reseller/api/reseller/settings', { apiKey: key.trim() });
      setKey('');
      setStatus({ configured: data.configured, keyHint: data.keyHint });
      toast.success(t('settings.extResellerSaved').replace('{balance}', String(data.account?.balance ?? '?')));
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(t('settings.extResellerRemoveConfirm'))) return;
    setBusy(true);
    try {
      const { data } = await addonApi.delete('/reseller/api/reseller/settings');
      setStatus({ configured: data.configured, keyHint: data.keyHint });
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <p className="text-sm text-muted-foreground">{t('app.loading')}</p>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t('settings.extResellerHint')}</p>
      {status.configured && (
        <p className="text-sm">
          {t('settings.extResellerCurrent')} <span className="font-mono">{status.keyHint}</span>
        </p>
      )}
      <F label={status.configured ? t('settings.extResellerReplace') : t('settings.extResellerKey')}>
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="••••••••"
          className="font-mono"
        />
      </F>
      <div className="flex flex-wrap justify-end gap-2">
        {status.configured && (
          <Button type="button" variant="outline" onClick={remove} disabled={busy}>{t('settings.extResellerRemove')}</Button>
        )}
        <Button type="button" onClick={save} disabled={busy || key.trim().length < 10}>{t('settings.extResellerSave')}</Button>
      </div>
    </div>
  );
}

interface OrdersPaymentSettings {
  stripeEnabled: boolean;
  stripeSecretKey: string;
  stripePublishableKey: string;
  stripeWebhookSecret: string;
  nowpaymentsEnabled: boolean;
  nowpaymentsApiKey: string;
  nowpaymentsIpnSecret: string;
  paypalEnabled: boolean;
  paypalEmail: string;
  paypalTimeoutHours: number;
}

const EMPTY_ORDERS_PAYMENT_SETTINGS: OrdersPaymentSettings = {
  stripeEnabled: false, stripeSecretKey: '', stripePublishableKey: '', stripeWebhookSecret: '',
  nowpaymentsEnabled: false, nowpaymentsApiKey: '', nowpaymentsIpnSecret: '',
  paypalEnabled: false, paypalEmail: '', paypalTimeoutHours: 24,
};

function OrdersPaymentSettingsCard() {
  const t = useT();
  const [settings, setSettings] = useState<OrdersPaymentSettings>(EMPTY_ORDERS_PAYMENT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    addonApi.get('/orders/api/payments/settings')
      .then(({ data }) => { setSettings(data); setLoaded(true); })
      .catch((e) => toast.error(apiError(e)));
  }, []);

  const set = (k: keyof OrdersPaymentSettings, v: string | boolean | number) => setSettings((s) => ({ ...s, [k]: v }));

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await addonApi.post('/orders/api/payments/settings', settings);
      setSettings(data);
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSaving(false);
    }
  };

  if (!loaded) return <p className="text-sm text-muted-foreground">{t('app.loading')}</p>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t('settings.extOrdersHint')}</p>

      {/* Stripe */}
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">{t('settings.extPayWithCard')} (Stripe)</Label>
          <Switch checked={settings.stripeEnabled} onCheckedChange={(v) => set('stripeEnabled', v)} />
        </div>
        <F label={t('settings.extStripePublishable')}>
          <Input value={settings.stripePublishableKey} onChange={(e) => set('stripePublishableKey', e.target.value)} placeholder="pk_live_…" />
        </F>
        <F label={t('settings.extStripeSecret')}>
          <AddonSecretField slug="orders" k="stripeSecretKey" value={settings.stripeSecretKey} set={(v) => set('stripeSecretKey', v)} placeholder="sk_live_…" />
        </F>
        <F label={t('settings.extStripeWebhookSecret')}>
          <AddonSecretField slug="orders" k="stripeWebhookSecret" value={settings.stripeWebhookSecret} set={(v) => set('stripeWebhookSecret', v)} placeholder="whsec_…" />
          <AddonWebhookUrlHint slug="orders" path="api/payments/stripe/webhook" label={t('settings.extStripeWebhookHint')} />
        </F>
      </div>

      {/* NOWPayments */}
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">{t('settings.extPayWithCrypto')} (NOWPayments)</Label>
          <Switch checked={settings.nowpaymentsEnabled} onCheckedChange={(v) => set('nowpaymentsEnabled', v)} />
        </div>
        <F label={t('settings.extNowpaymentsKey')}>
          <AddonSecretField slug="orders" k="nowpaymentsApiKey" value={settings.nowpaymentsApiKey} set={(v) => set('nowpaymentsApiKey', v)} />
        </F>
        <F label={t('settings.extNowpaymentsIpn')}>
          <AddonSecretField slug="orders" k="nowpaymentsIpnSecret" value={settings.nowpaymentsIpnSecret} set={(v) => set('nowpaymentsIpnSecret', v)} />
          <AddonWebhookUrlHint slug="orders" path="api/payments/nowpayments/webhook" label={t('settings.extNowpaymentsIpnHint')} />
        </F>
      </div>

      {/* PayPal Amis & Famille */}
      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">{t('settings.extPaypalTitle')}</Label>
          <Switch checked={settings.paypalEnabled} onCheckedChange={(v) => set('paypalEnabled', v)} />
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.extPaypalHint')}</p>
        <F label={t('settings.extPaypalEmail')}>
          <Input type="email" value={settings.paypalEmail} onChange={(e) => set('paypalEmail', e.target.value)} placeholder="paiements@votre-domaine.fr" autoComplete="off" />
        </F>
        <F label={t('settings.extPaypalTimeout')}>
          <Input type="number" min={1} max={168} value={settings.paypalTimeoutHours} onChange={(e) => set('paypalTimeoutHours', Math.max(1, Math.min(168, Number(e.target.value) || 24)))} className="w-32" />
          <p className="text-xs text-muted-foreground mt-1">{t('settings.extPaypalTimeoutHint')}</p>
        </F>
        <AddonWebhookUrlHint slug="orders" path="api/payments/paypal/ipn" label={t('settings.extPaypalIpnHint')} />
        <p className="text-xs text-muted-foreground">{t('settings.extPaypalIpnHelp')}</p>
      </div>

      <div className="flex justify-end">
        <Button type="button" onClick={save} disabled={saving}>{t('common.save')}</Button>
      </div>
    </div>
  );
}

// ── Facturation PDF (addon Orders) ──────────────────────────────────────────

interface InvoiceSettings {
  enabled: boolean; company_name: string; legal_form: string; address: string; registration_id: string; vat_number: string;
  email: string; phone: string; website: string; logo_data_url: string; accent_color: string; invoice_title: string;
  number_prefix: string; number_include_year: boolean; number_padding: number; next_number: number;
  vat_rate: number; prices_include_vat: boolean; vat_exemption_note: string; payment_terms: string; footer_text: string;
}

const TEXTAREA_CLASS = 'flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Reçus et factures PDF des clients ayant payé : identité de l'entreprise, TVA, numérotation, logo. */
function OrdersInvoiceSettingsCard() {
  const t = useT();
  const { lang } = useI18n();
  const [s, setS] = useState<InvoiceSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    addonApi.get('/orders/api/invoice/settings')
      .then(({ data }) => setS(data))
      .catch((e) => toast.error(apiError(e)));
  }, []);

  if (!s) return <p className="text-sm text-muted-foreground">{t('app.loading')}</p>;
  const set = <K extends keyof InvoiceSettings>(k: K, v: InvoiceSettings[K]) => setS((x) => (x ? { ...x, [k]: v } : x));
  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : fallback);

  const onLogo = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) { toast.error(t('settings.extInvLogoType')); return; }
    if (file.size > 280_000) { toast.error(t('settings.extInvLogoSize')); return; }
    const r = new FileReader();
    r.onload = () => set('logo_data_url', String(r.result ?? ''));
    r.readAsDataURL(file);
  };

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await addonApi.post('/orders/api/invoice/settings', s);
      setS(data);
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSaving(false);
    }
  };

  const preview = async (kind: 'invoice' | 'receipt') => {
    setPreviewing(true);
    try {
      // Aperçu des réglages ENREGISTRÉS : on enregistre d'abord pour que l'aperçu reflète le formulaire.
      await addonApi.post('/orders/api/invoice/settings', s);
      const res = await addonApi.get(`/orders/api/invoice/preview?kind=${kind}&lang=${lang === 'fr' ? 'fr' : 'en'}`, { responseType: 'blob' });
      const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setPreviewing(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t('settings.extInvHint')}</p>

      <div className="flex items-center justify-between rounded-md border bg-muted/20 p-3">
        <Label className="text-sm font-medium">{t('settings.extInvEnable')}</Label>
        <Switch checked={s.enabled} onCheckedChange={(v) => set('enabled', v)} />
      </div>

      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <h4 className="text-sm font-medium">{t('settings.extInvCompany')}</h4>
        <div className="grid gap-3 sm:grid-cols-2">
          <F label={t('settings.extInvName')}><Input value={s.company_name} maxLength={120} onChange={(e) => set('company_name', e.target.value)} /></F>
          <F label={t('settings.extInvLegal')}><Input value={s.legal_form} maxLength={80} onChange={(e) => set('legal_form', e.target.value)} placeholder="SAS au capital de 1 000 €" /></F>
          <F label={t('settings.extInvReg')}><Input value={s.registration_id} maxLength={80} onChange={(e) => set('registration_id', e.target.value)} placeholder="SIRET 123 456 789 00012" /></F>
          <F label={t('settings.extInvVatNo')}><Input value={s.vat_number} maxLength={40} onChange={(e) => set('vat_number', e.target.value)} placeholder="FR12345678901" /></F>
          <F label={t('settings.extInvEmail')}><Input value={s.email} maxLength={120} onChange={(e) => set('email', e.target.value)} /></F>
          <F label={t('settings.extInvPhone')}><Input value={s.phone} maxLength={40} onChange={(e) => set('phone', e.target.value)} /></F>
          <F label={t('settings.extInvWebsite')}><Input value={s.website} maxLength={120} onChange={(e) => set('website', e.target.value)} /></F>
        </div>
        <F label={t('settings.extInvAddress')}><textarea className={TEXTAREA_CLASS} rows={3} maxLength={400} value={s.address} onChange={(e) => set('address', e.target.value)} /></F>
      </div>

      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <h4 className="text-sm font-medium">{t('settings.extInvLook')}</h4>
        <div className="grid gap-3 sm:grid-cols-2">
          <F label={t('settings.extInvTitleField')}><Input value={s.invoice_title} maxLength={60} onChange={(e) => set('invoice_title', e.target.value)} placeholder="FACTURE" /></F>
          <F label={t('settings.extInvColor')}>
            <div className="flex items-center gap-2">
              <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(s.accent_color) ? s.accent_color : '#e5532d'} onChange={(e) => set('accent_color', e.target.value)} className="h-9 w-12 cursor-pointer rounded border bg-transparent p-1" aria-label={t('settings.extInvColor')} />
              <Input value={s.accent_color} maxLength={7} onChange={(e) => set('accent_color', e.target.value)} className="font-mono w-28" />
            </div>
          </F>
        </div>
        <F label={t('settings.extInvLogo')}>
          <div className="flex flex-wrap items-center gap-3">
            {s.logo_data_url ? <img src={s.logo_data_url} alt="" className="h-12 max-w-[160px] rounded border bg-white object-contain p-1" /> : <span className="text-xs text-muted-foreground">{t('settings.extInvNoLogo')}</span>}
            <input type="file" accept="image/png,image/jpeg" onChange={(e) => { onLogo(e.target.files?.[0]); e.target.value = ''; }} className="text-xs" />
            {s.logo_data_url && <Button type="button" variant="outline" size="sm" onClick={() => set('logo_data_url', '')}>{t('settings.extInvRemoveLogo')}</Button>}
          </div>
          <p className="text-xs text-muted-foreground mt-1">{t('settings.extInvLogoHint')}</p>
        </F>
        <F label={t('settings.extInvFooter')}><textarea className={TEXTAREA_CLASS} rows={2} maxLength={300} value={s.footer_text} onChange={(e) => set('footer_text', e.target.value)} /></F>
        <F label={t('settings.extInvTerms')}><Input value={s.payment_terms} maxLength={200} onChange={(e) => set('payment_terms', e.target.value)} /></F>
      </div>

      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <h4 className="text-sm font-medium">{t('settings.extInvNumbering')}</h4>
        <div className="grid gap-3 sm:grid-cols-4">
          <F label={t('settings.extInvPrefix')}><Input value={s.number_prefix} maxLength={12} onChange={(e) => set('number_prefix', e.target.value)} /></F>
          <F label={t('settings.extInvPadding')}><Input type="number" min={1} max={10} value={s.number_padding} onChange={(e) => set('number_padding', num(e.target.value, 5))} /></F>
          <F label={t('settings.extInvNext')}><Input type="number" min={1} value={s.next_number} onChange={(e) => set('next_number', num(e.target.value, 1))} /></F>
          <div className="flex items-end justify-between gap-2 pb-2">
            <Label className="text-sm">{t('settings.extInvYear')}</Label>
            <Switch checked={s.number_include_year} onCheckedChange={(v) => set('number_include_year', v)} />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.extInvNextHint')}</p>
      </div>

      <div className="rounded-md border bg-muted/20 p-3 space-y-3">
        <h4 className="text-sm font-medium">{t('settings.extInvVat')}</h4>
        <div className="grid gap-3 sm:grid-cols-2">
          <F label={t('settings.extInvVatRate')}>
            <Input type="number" min={0} max={100} step="0.1" value={s.vat_rate} onChange={(e) => set('vat_rate', num(e.target.value, 0))} className="w-32" />
            <p className="text-xs text-muted-foreground mt-1">{t('settings.extInvVatRateHint')}</p>
          </F>
          <div className="flex items-center justify-between gap-2">
            <Label className="text-sm">{t('settings.extInvIncl')}</Label>
            <Switch checked={s.prices_include_vat} onCheckedChange={(v) => set('prices_include_vat', v)} />
          </div>
        </div>
        <F label={t('settings.extInvExempt')}><Input value={s.vat_exemption_note} maxLength={200} onChange={(e) => set('vat_exemption_note', e.target.value)} /></F>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => void preview('receipt')} disabled={previewing || saving}>{t('settings.extInvPreviewReceipt')}</Button>
        <Button type="button" variant="outline" onClick={() => void preview('invoice')} disabled={previewing || saving}>{t('settings.extInvPreviewInvoice')}</Button>
        <Button type="button" onClick={save} disabled={saving}>{t('common.save')}</Button>
      </div>
    </div>
  );
}

/** URL de webhook réelle, calculée depuis l'origine du panel — copiable en un clic. */
function AddonWebhookUrlHint({ slug, path, label }: { slug: string; path: string; label: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/addon-proxy/${slug}/${path}`;
  const copy = () => {
    navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  };
  return (
    <p className="text-xs text-muted-foreground mt-1">
      {label}{' '}
      <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{url}</code>{' '}
      <button type="button" onClick={copy} className="underline underline-offset-2 hover:text-foreground">
        {copied ? t('common.copied') : t('common.copy')}
      </button>
    </p>
  );
}

/**
 * Comme SecretField (panel), mais la valeur est stockée par l'addon lui-même :
 * la révélation passe par POST /addons/bundled/:slug/payments/reveal (panel),
 * qui vérifie le mot de passe puis relaie server-to-server vers l'addon.
 */
function AddonSecretField({
  slug, k, value, set, placeholder,
}: {
  slug: string; k: string; value: string; set: (v: string) => void; placeholder?: string;
}) {
  const t = useT();
  const [revealed, setRevealed] = useState(false);
  const [prompting, setPrompting] = useState(false);
  const [pwd, setPwd] = useState('');
  const [busy, setBusy] = useState(false);

  const isMasked = /^•+$/.test(value);

  const toggle = () => {
    if (revealed) { setRevealed(false); return; }
    if (isMasked) { setPwd(''); setPrompting(true); return; }
    setRevealed(true);
  };

  const confirmReveal = async () => {
    if (!pwd || busy) return;
    setBusy(true);
    try {
      const { data } = await api.post(`/addons/bundled/${slug}/payments/reveal`, { key: k, password: pwd });
      set(data.value ?? '');
      setRevealed(true);
      setPrompting(false);
      setPwd('');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="relative">
        <Input
          type={revealed ? 'text' : 'password'}
          value={value}
          onChange={(e) => { set(e.target.value); setRevealed(true); }}
          placeholder={placeholder}
          className="pr-9"
          autoComplete="off"
        />
        <button
          type="button"
          onClick={toggle}
          tabIndex={-1}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      </div>
      {prompting && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 p-2">
          <Input
            type="password"
            autoFocus
            value={pwd}
            onChange={(e) => setPwd(e.target.value)}
            placeholder={t('settings.confirmPasswordPlaceholder')}
            className="h-8 max-w-[220px] text-xs"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirmReveal(); } }}
          />
          <Button type="button" size="sm" disabled={busy || !pwd} onClick={confirmReveal}>
            {t('common.confirm')}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { setPrompting(false); setPwd(''); }}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </div>
  );
}
