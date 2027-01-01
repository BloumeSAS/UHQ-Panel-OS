import { useState, useEffect } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload, Trash2, Search, Activity, Database, Network, ShieldCheck, Copy, Check, RefreshCw, RotateCcw, AlertTriangle, Ban, Download, ChevronLeft, ChevronRight, Gauge, UserCheck, Radar, Server, ShoppingBag } from 'lucide-react';
import { CountryFlag } from '@/components/CountryFlag';
import { useConfirm } from '@/components/ConfirmDialog';
import { AddonPageBar } from '@/components/AddonPageBar';
import { ResellerProxyDialog, PoolProxyRef } from '@/components/ResellerProxyDialog';
import { useAuth } from '@/lib/auth';
import { VpnDialog } from '@/components/VpnDialog';
import { ProxyFileDrop, FileScan } from '@/components/ProxyFileDrop';
import { api, apiError } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { toast } from '@/lib/toast';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  Label,
  Switch,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@/components/ui';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/dialog';

interface Proxy {
  id: string;
  ip: string;
  port: number;
  protocol: string;
  country: string | null;
  provider: string | null;
  is_working: boolean;
  is_blacklisted: boolean;
  fail_count: number;
  latency: number | null;
  url?: string;
  pool?: string | null;
  country_format: string | null;
  /** Addon Nodes : IP de sortie (la ligne se connecte à la node, qui sort par cette IP). */
  egress?: string | null;
}

type StatusFilter = 'all' | 'working' | 'dead' | 'permanent';
type Source = '' | 'manual' | 'scraped' | 'vpn';
type Count = { total: number; working: number };
type Summary = { sources: Record<'manual' | 'scraped' | 'vpn', Count>; pools: Record<string, Record<'all' | 'manual' | 'scraped' | 'vpn', Count>> };
const SOURCE_TABS = [
  { key: '' as Source, icon: Database, label: 'pool.tabAll', hint: 'pool.tabAllHint' },
  { key: 'manual' as Source, icon: UserCheck, label: 'pool.tabManual', hint: 'pool.tabManualHint' },
  { key: 'scraped' as Source, icon: Radar, label: 'pool.tabScraped', hint: 'pool.tabScrapedHint' },
  { key: 'vpn' as Source, icon: ShieldCheck, label: 'pool.tabVpn', hint: 'pool.tabVpnHint' },
];

export default function Pool() {
  const t = useT();
  const qc = useQueryClient();
  // Les identifiants fournisseurs sont réservés aux administrateurs : l'API les masque au support.
  const isAdmin = useAuth().user?.role === 'ADMIN';
  const confirmDialog = useConfirm();
  const [country, setCountry] = useState('');
  const [protocol, setProtocol] = useState('');
  const [poolFilter, setPoolFilter] = useState('');
  const [source, setSource] = useState<Source>('');
  const { data: summary } = useQuery({
    queryKey: ['pool-summary'],
    queryFn: async () => (await api.get('/monitoring/proxies/summary')).data as Summary,
    refetchInterval: 30000,
  });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [cleaning, setCleaning] = useState(false);
  const [revivedAll, setRevivedAll] = useState(false);
  // Addon UHQ.Monster Reseller actif ? → bouton « Go / mot de passe » sur les proxies importés à la main.
  const { data: addonsAll } = useQuery({
    queryKey: ['addons-all'],
    queryFn: async () => (await api.get('/addons/all')).data.data as any[],
    staleTime: 60_000,
  });
  const resellerActive = (addonsAll ?? []).some((a) => a.baseUrl === '/addon-proxy/reseller' && a.enabled);
  const [resellerFor, setResellerFor] = useState<PoolProxyRef | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const { data: settings } = useQuery({
    queryKey: ['settings-dead'],
    queryFn: async () => (await api.get('/settings')).data.data as Record<string, any>,
  });
  const { data: pools } = useQuery({
    queryKey: ['proxy-pools'],
    queryFn: async () => (await api.get('/proxy-pools')).data.data as { id: string; name: string; color: string | null }[],
  });
  const maxRetries = parseInt(settings?.deadProxyMaxRetries ?? '3', 10) || 3;
  const skipDead = settings?.skipDeadProxies === true || settings?.skipDeadProxies === 'true';

  const PAGE_SIZE = 100;
  const [page, setPage] = useState(0);

  // Réinitialise la page quand un filtre change
  useEffect(() => { setPage(0); setSelectedIds(new Set()); }, [country, protocol, poolFilter, statusFilter, source]);

  const workingParam =
    statusFilter === 'working' ? 'true' :
    statusFilter === 'dead' || statusFilter === 'permanent' ? 'false' : '';

  const key = ['pool-proxies', country, protocol, poolFilter, workingParam, source, page];
  const { data: proxyResponse, isFetching } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), page: String(page) });
      if (country) params.set('country', country);
      if (protocol) params.set('protocol', protocol);
      if (poolFilter) params.set('pool', poolFilter);
      if (workingParam) params.set('working', workingParam);
      if (source) params.set('source', source);
      const res = await api.get(`/monitoring/proxies?${params}`);
      return res.data as { status: string; total: number; pages: number; page: number; count: number; data: Proxy[] };
    },
    refetchInterval: 30000,
  });

  const data = proxyResponse?.data;
  const totalCount = proxyResponse?.total ?? 0;
  const totalPages = proxyResponse?.pages ?? 1;

  const { data: liveRaw, isFetching: isFetchingLive } = useQuery({
    queryKey: ['monitoring-live-pool'],
    queryFn: async () => (await api.get('/monitoring/live')).data.live as any,
    refetchInterval: 10000,
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['pool-proxies'] });
    qc.invalidateQueries({ queryKey: ['pool-summary'] });
    qc.invalidateQueries({ queryKey: ['monitoring-live-pool'] });
  };

  const del = async (id: string) => {
    await api.delete(`/monitoring/proxies/${id}`);
    invalidate();
  };

  const revive = async (id: string) => {
    await api.patch(`/monitoring/proxies/${id}/revive`);
    invalidate();
  };

  const blacklist = async (id: string, value: boolean) => {
    await api.patch(`/monitoring/proxies/${id}/blacklist`, { blacklisted: value });
    invalidate();
  };

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [applyingFormat, setApplyingFormat] = useState(false);
  const toggleSelected = (id: string) => {
    setSelectedIds((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const applyCountryFormat = async (countryFormat: string | null) => {
    if (selectedIds.size === 0) return;
    setApplyingFormat(true);
    try {
      const { data: res } = await api.patch('/monitoring/proxies/country-format', {
        ids: Array.from(selectedIds),
        countryFormat,
      });
      if (res.status === 'error') {
        toast.error(res.message);
        return;
      }
      toast.success(t('pool.countryFormatApplied').replace('{n}', String(res.updated ?? selectedIds.size)));
      setSelectedIds(new Set());
      invalidate();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setApplyingFormat(false);
    }
  };

  const [testingIds, setTestingIds] = useState<Set<string>>(new Set());
  const testProxy = async (id: string) => {
    setTestingIds((s) => new Set(s).add(id));
    try {
      await api.post(`/checker/proxies/${id}/check`);
      invalidate();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setTestingIds((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }
  };

  const [exporting, setExporting] = useState(false);
  const exportProxies = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams({ format: 'standard' });
      if (source) params.set('source', source);
      if (poolFilter) params.set('pool', poolFilter);
      if (country) params.set('country', country);
      if (protocol) params.set('protocol', protocol);
      if (statusFilter === 'working') params.set('working', 'true');
      else if (statusFilter === 'dead' || statusFilter === 'permanent') params.set('working', 'false');
      const { data: res } = await api.get(`/monitoring/proxies/export?${params}`);
      const blob = new Blob([res.text ?? ''], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'proxies.txt';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setExporting(false);
    }
  };

  const clearDead = async () => {
    const ok = await confirmDialog({
      title: t('common.delete'),
      description: t('pool.clearDeadConfirm') || 'Voulez-vous supprimer tous les proxies non fonctionnels (KO) ?',
      destructive: true,
    });
    if (!ok) return;
    setCleaning(true);
    try {
      await api.delete('/monitoring/proxies?working=false');
      invalidate();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setCleaning(false);
    }
  };

  const reviveAllDead = async () => {
    const ok = await confirmDialog({
      title: t('pool.reviveDead') || 'Réinitialiser',
      description: t('pool.reviveDeadConfirm') || 'Réinitialiser tous les proxies morts (failCount → 0, isWorking → true) ?',
    });
    if (!ok) return;
    setRevivedAll(true);
    try {
      await api.post('/monitoring/proxies/revive-dead');
      invalidate();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setRevivedAll(false);
    }
  };

  const getCredentials = (proxyUrl?: string) => {
    if (!proxyUrl) return '';
    try {
      const u = new URL(proxyUrl);
      if (u.username === '***') return '••••••';
      return u.username ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}` : '';
    } catch { return ''; }
  };

  const formatAsStandard = (p: Proxy) => {
    if (p.url) {
      try {
        const u = new URL(p.url);
        const creds = u.username && u.username !== '***' ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}` : '';
        return creds ? `${u.hostname}:${u.port}:${creds}` : `${u.hostname}:${u.port}`;
      } catch { return `${p.ip}:${p.port}`; }
    }
    return `${p.ip}:${p.port}`;
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const isPermanentDead = (p: Proxy) => !p.is_working && !p.is_blacklisted && p.fail_count >= maxRetries;

  // pool, working/dead et pool sont filtrés côté serveur.
  // Ici : recherche texte + distinction permanent (sous-filtre client des résultats dead).
  const filteredData = data?.filter((p) => {
    if (statusFilter === 'permanent' && !isPermanentDead(p)) return false;
    if (!search) return true;
    const s = search.toLowerCase();
    const creds = getCredentials(p.url).toLowerCase();
    return (
      p.ip.toLowerCase().includes(s) ||
      (p.egress || '').toLowerCase().includes(s) ||
      p.port.toString().includes(s) ||
      (p.country || '').toLowerCase().includes(s) ||
      (p.provider || '').toLowerCase().includes(s) ||
      creds.includes(s)
    );
  });

  const totalPool = liveRaw?.pool?.total ?? 0;
  const workingPool = liveRaw?.pool?.working ?? 0;
  const bannedPool = liveRaw?.pool?.banned ?? 0;
  const activeThreads = liveRaw?.active_threads ?? 0;
  const activeSessions = liveRaw?.active_sessions ?? 0;
  const workingPercent = totalPool ? Math.round((workingPool / totalPool) * 100) : 0;

  const permanentDeadCount = data?.filter(isPermanentDead).length ?? 0;
  // Compte global des morts depuis liveRaw (indépendant de la page courante)
  const deadCount = Math.max(0, totalPool - workingPool);

  return (
    <div className="space-y-6">
      {/* Overview Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="relative overflow-hidden border border-border bg-background/50 backdrop-blur-md">
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Total Pool</p>
                <h3 className="text-2xl font-bold font-mono tracking-tight">{totalPool}</h3>
              </div>
              <div className="rounded-full bg-primary/10 p-2.5 text-primary">
                <Database className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 text-xs text-muted-foreground">
              Total des proxies enregistrés en base.
            </div>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border border-border bg-background/50 backdrop-blur-md">
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Actifs / En ligne</p>
                <h3 className="text-2xl font-bold font-mono tracking-tight text-emerald-500">
                  {workingPool} <span className="text-sm font-normal text-muted-foreground">({workingPercent}%)</span>
                </h3>
              </div>
              <div className="rounded-full bg-emerald-500/10 p-2.5 text-emerald-500">
                <Activity className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className={`h-2 w-2 rounded-full ${workingPercent > 70 ? 'bg-emerald-500' : 'bg-amber-500 animate-ping'}`} />
              Statut du pool global
            </div>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border border-border bg-background/50 backdrop-blur-md">
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Moteur Live</p>
                <h3 className="text-2xl font-bold font-mono tracking-tight text-blue-500">
                  {activeThreads} <span className="text-sm font-normal text-muted-foreground">/ {activeSessions}</span>
                </h3>
              </div>
              <div className="rounded-full bg-blue-500/10 p-2.5 text-blue-500">
                <Network className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 text-xs text-muted-foreground">
              Fils d'exécution / Sessions actives.
            </div>
          </CardContent>
        </Card>

        <Card className="relative overflow-hidden border border-border bg-background/50 backdrop-blur-md">
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  {t('pool.dead')}
                </p>
                <h3 className="text-2xl font-bold font-mono tracking-tight text-destructive">
                  {deadCount}
                  {permanentDeadCount > 0 && (
                    <span className="ml-1.5 text-sm font-normal text-amber-500">({permanentDeadCount} {t('pool.permanent')})</span>
                  )}
                </h3>
              </div>
              <div className="rounded-full bg-destructive/10 p-2.5 text-destructive">
                <AlertTriangle className="h-5 w-5" />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <button
                disabled={cleaning || deadCount === 0}
                onClick={clearDead}
                className="font-medium text-destructive hover:underline disabled:opacity-50 disabled:no-underline"
              >
                {t('pool.deleteDead')}
              </button>
              {deadCount > 0 && (
                <button
                  disabled={revivedAll}
                  onClick={reviveAllDead}
                  className="font-medium text-emerald-500 hover:underline disabled:opacity-50 disabled:no-underline"
                >
                  {t('pool.reviveAll')}
                </button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Header and Controls */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between bg-card/40 p-4 rounded-xl border border-border/80">
        <div className="space-y-1">
          <h1 className="text-xl font-bold tracking-tight">{t('nav.pool')}</h1>
          <p className="text-xs text-muted-foreground">Visualisez et gérez l'ensemble des proxys du pool en temps réel.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => qc.invalidateQueries()} className="h-9 gap-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching || isFetchingLive ? 'animate-spin' : ''}`} />
            Actualiser
          </Button>
          {isAdmin && (
            <Button variant="outline" size="sm" onClick={exportProxies} disabled={exporting} className="h-9 gap-1.5">
              <Download className="h-3.5 w-3.5" />
              {t('pool.export')}
            </Button>
          )}
        </div>
      </div>

      {/* Origine des proxies */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" role="tablist">
        {SOURCE_TABS.map((tab) => {
          const all = summary ? Object.values(summary.sources) : [];
          const count = tab.key ? summary?.sources[tab.key] : { total: all.reduce((n, x) => n + x.total, 0), working: all.reduce((n, x) => n + x.working, 0) };
          return (
            <button
              key={tab.key || 'all'}
              type="button"
              role="tab"
              aria-selected={source === tab.key}
              onClick={() => setSource(tab.key)}
              className={`rounded-xl border p-4 text-left transition-colors ${source === tab.key ? 'border-primary bg-primary/10' : 'border-border/80 bg-card/40 hover:bg-muted/40'}`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-semibold">
                  <tab.icon className={`h-4 w-4 ${source === tab.key ? 'text-primary' : 'text-muted-foreground'}`} />
                  {t(tab.label)}
                </span>
                <span className="font-mono text-sm">
                  <span className="text-emerald-500">{count?.working ?? 0}</span>
                  <span className="text-muted-foreground"> / {count?.total ?? 0}</span>
                </span>
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">{t(tab.hint)}</span>
            </button>
          );
        })}
      </div>

      {/* Catégories */}
      {!!pools?.length && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">{t('pool.categories')}</span>
          {[{ id: '', name: '', color: null as string | null }, ...pools].map((p) => {
            const n = p.name ? summary?.pools[p.name]?.[source || 'all'].total ?? 0 : null;
            return (
              <button
                key={p.id || 'all'}
                type="button"
                aria-pressed={poolFilter === p.name}
                onClick={() => setPoolFilter(p.name)}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors ${poolFilter === p.name ? 'border-primary bg-primary/10 font-semibold' : 'border-border hover:bg-muted/50'}`}
              >
                {p.name && <span className="h-2 w-2 rounded-full" style={{ background: p.color || 'currentColor' }} />}
                {p.name || t('pool.allCategories')}
                {n !== null && <span className="font-mono text-muted-foreground">{n}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* Actions propres à l'origine choisie */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-border p-3">
        {(source === '' || source === 'manual') && <ImportDialog onDone={invalidate} />}
        {(source === '' || source === 'vpn') && <VpnDialog onDone={invalidate} />}
        {(source === '' || source === 'scraped') && (
          <Button variant="outline" className="h-9 gap-1.5" asChild>
            <Link to="/settings?tab=scraper">
              <Radar className="h-4 w-4" /> {t('pool.scraperSettings')}
            </Link>
          </Button>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-64 sm:flex-initial">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground/70" />
            <Input
              className="pl-9 h-9"
              placeholder={t('gsearch.button')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Input
            className="max-w-[120px] h-9 text-xs"
            placeholder={t('pool.countryPlaceholder')}
            value={country}
            onChange={(e) => setCountry(e.target.value)}
          />
          <select
            value={protocol}
            onChange={(e) => setProtocol(e.target.value)}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-ring"
          >
            <option value="">{t('logs.all')}</option>
            <option value="http">http</option>
            <option value="socks4">socks4</option>
            <option value="socks5">socks5</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-ring"
          >
            <option value="all">{t('pool.statusAll')}</option>
            <option value="working">{t('pool.statusWorking')}</option>
            <option value="dead">{t('pool.statusDead')}</option>
            {skipDead && <option value="permanent">{t('pool.statusPermanent')}</option>}
          </select>
        </div>
        <div className="text-xs text-muted-foreground font-mono">
          {filteredData?.length ?? 0} affichés — {totalCount} total
        </div>
      </div>

      {selectedIds.size > 0 && (
        <BulkCountryFormatBar
          count={selectedIds.size}
          busy={applyingFormat}
          onApply={applyCountryFormat}
          onCancel={() => setSelectedIds(new Set())}
        />
      )}

      {/* Main Table */}
      <Card className="border border-border/80 bg-background/30 backdrop-blur-sm">
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH className="w-8">
                    <input
                      type="checkbox"
                      checked={!!filteredData?.length && selectedIds.size === filteredData.length}
                      onChange={(e) => setSelectedIds(e.target.checked ? new Set(filteredData?.map((p) => p.id)) : new Set())}
                    />
                  </TH>
                  <TH className="w-10"></TH>
                  <TH>Hôte (Host/IP)</TH>
                  <TH>Port</TH>
                  <TH>User:Pass</TH>
                  <TH>{t('scraper.protocol')}</TH>
                  <TH>{t('reports.country')}</TH>
                  <TH>{t('reports.provider')}</TH>
                  <TH>{t('reports.status')}</TH>
                  <TH>{t('pool.failCount')}</TH>
                  <TH>{t('reports.latency')}</TH>
                  <TH className="text-right w-20">{t('common.actions')}</TH>
                </TR>
              </THead>
              <TBody>
                {filteredData && filteredData.length === 0 && !search && (
                  <TR>
                    <TD colSpan={12}>
                      <EmptyState icon={Server} title={t('empty.pool.t')} body={t('empty.pool.b')} helpQuery="pool" />
                    </TD>
                  </TR>
                )}
                {filteredData?.map((p) => {
                  const creds = getCredentials(p.url);
                  const proxyStr = formatAsStandard(p);
                  const permDead = isPermanentDead(p);
                  return (
                    <TR key={p.id} className={`hover:bg-muted/30 transition-colors ${permDead ? 'opacity-60' : ''}`}>
                      <TD>
                        <input type="checkbox" checked={selectedIds.has(p.id)} onChange={() => toggleSelected(p.id)} />
                      </TD>
                      <TD>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 rounded-md hover:bg-muted"
                          title="Copier host:port:user:pass"
                          onClick={() => copyToClipboard(proxyStr, `${p.id}-std`)}
                        >
                          {copiedId === `${p.id}-std` ? (
                            <Check className="h-3 w-3 text-emerald-500" />
                          ) : (
                            <Copy className="h-3 w-3 text-muted-foreground/75" />
                          )}
                        </Button>
                      </TD>
                      <TD className="font-mono text-xs font-medium">
                        {p.egress ? (
                          <div className="flex flex-col" title={t('pool.nodeEgress')}>
                            <span>{p.egress}</span>
                            <span className="text-[10px] font-normal text-muted-foreground">{t('pool.nodeVia').replace('{host}', p.ip)}</span>
                          </div>
                        ) : (
                          p.ip
                        )}
                      </TD>
                      <TD className="font-mono text-xs">{p.port}</TD>
                      <TD>
                        {creds ? (
                          <Badge variant="outline" className="font-mono text-[10px] bg-background/50 hover:bg-background border-dashed">
                            {creds}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground/50">—</span>
                        )}
                      </TD>
                      <TD>
                        <Badge variant="secondary" className="uppercase font-semibold text-[10px] py-0.5">
                          {p.protocol}
                        </Badge>
                      </TD>
                      <TD className="text-sm">
                        {p.country_format ? (
                          <Badge
                            variant="outline"
                            className="font-mono text-[10px] bg-primary/5 text-primary border-primary/20"
                            title={`${t('pool.countrySelectable')}: ${p.country_format}`}
                          >
                            {p.country_format}
                          </Badge>
                        ) : (
                          <>
                            {p.country && p.country !== 'Unknown' && (
                              <CountryFlag code={p.country} className="mr-1.5" />
                            )}
                            <span className="font-mono text-xs font-semibold">{p.country || '—'}</span>
                          </>
                        )}
                      </TD>
                      <TD className="text-xs">
                        {p.provider === 'Node' ? (
                          <Badge variant="outline" className="gap-1 bg-sky-500/5 text-sky-600 border-sky-500/20 dark:text-sky-400">
                            <Server className="h-3 w-3" /> Node
                          </Badge>
                        ) : p.provider === 'Manual' ? (
                          <Badge variant="outline" className="gap-1 bg-primary/5 text-primary border-primary/20">
                            <UserCheck className="h-3 w-3" /> {t('pool.sourceManual')}
                          </Badge>
                        ) : p.provider ? (
                          <Badge variant="outline" className="gap-1 bg-blue-500/5 text-blue-600 border-blue-500/20 dark:text-blue-400">
                            <Radar className="h-3 w-3" /> {p.provider}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TD>
                      <TD>
                        {p.is_blacklisted ? (
                          <Badge variant="destructive" className="text-[10px] px-2 py-0.5 rounded-full">BAN</Badge>
                        ) : permDead ? (
                          <Badge className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/20">
                            {t('pool.statusPermanent')}
                          </Badge>
                        ) : (
                          <Badge
                            variant={p.is_working ? 'default' : 'destructive'}
                            className={`text-[10px] px-2 py-0.5 rounded-full ${p.is_working ? 'bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/15 border-emerald-500/20' : ''}`}
                          >
                            {p.is_working ? 'OK' : 'KO'}
                          </Badge>
                        )}
                      </TD>
                      <TD className="font-mono text-xs">
                        {p.fail_count > 0 ? (
                          <span className={p.fail_count >= maxRetries ? 'text-amber-500 font-semibold' : 'text-muted-foreground'}>
                            {p.fail_count}/{maxRetries}
                          </span>
                        ) : (
                          <span className="text-muted-foreground/40">0</span>
                        )}
                      </TD>
                      <TD className="font-mono text-xs font-semibold">
                        {p.latency ? (
                          <span className={p.latency < 500 ? 'text-emerald-500' : p.latency < 1500 ? 'text-amber-500' : 'text-rose-500'}>
                            {Math.round(p.latency)} ms
                          </span>
                        ) : (
                          <span className="text-muted-foreground/55">—</span>
                        )}
                      </TD>
                      <TD className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => testProxy(p.id)}
                            disabled={testingIds.has(p.id)}
                            title={t('pool.testNow')}
                            className="h-7 w-7 rounded-md hover:bg-blue-500/10 text-muted-foreground hover:text-blue-500 transition-colors disabled:opacity-50"
                          >
                            <Gauge className={`h-3.5 w-3.5 ${testingIds.has(p.id) ? 'animate-pulse' : ''}`} />
                          </Button>
                          {!p.is_working && !p.is_blacklisted && (
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => revive(p.id)}
                              title={t('pool.revive')}
                              className="h-7 w-7 rounded-md hover:bg-emerald-500/10 text-muted-foreground hover:text-emerald-500 transition-colors"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          {isAdmin && resellerActive && p.provider === 'Manual' && (
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => setResellerFor({ id: p.id, ip: p.ip, port: p.port, url: p.url, pool: p.pool })}
                              title={t('resPool.button')}
                              className="h-7 w-7 rounded-md hover:bg-primary/10 text-muted-foreground hover:text-primary transition-colors"
                            >
                              <ShoppingBag className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => blacklist(p.id, !p.is_blacklisted)}
                            title={t(p.is_blacklisted ? 'pool.unblacklist' : 'pool.blacklist')}
                            className={`h-7 w-7 rounded-md transition-colors hover:bg-amber-500/10 hover:text-amber-500 ${p.is_blacklisted ? 'text-amber-500' : 'text-muted-foreground'}`}
                          >
                            <Ban className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => del(p.id)}
                            className="h-7 w-7 rounded-md hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </TD>
                    </TR>
                  );
                })}
                {!filteredData?.length && (
                  <TR>
                    <TD colSpan={12} className="py-12 text-center text-muted-foreground">
                      {t('common.none')}
                    </TD>
                  </TR>
                )}
              </TBody>
            </Table>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t px-4 py-3">
              <Button
                variant="outline"
                size="sm"
                disabled={page === 0 || isFetching}
                onClick={() => setPage((p) => p - 1)}
                className="h-8 gap-1"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> Précédent
              </Button>
              <span className="text-xs text-muted-foreground">
                Page <span className="font-semibold">{page + 1}</span> / {totalPages}
                <span className="ml-2 text-muted-foreground/60">({totalCount} proxies)</span>
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages - 1 || isFetching}
                onClick={() => setPage((p) => p + 1)}
                className="h-8 gap-1"
              >
                Suivant <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Widgets injectés par les addons connectés (ex. achat rapide UHQ.Monster Reseller) */}
      <AddonPageBar />

      {resellerFor && (
        <ResellerProxyDialog proxy={resellerFor} onClose={() => setResellerFor(null)} onChanged={() => qc.invalidateQueries()} />
      )}
    </div>
  );
}

const COUNTRY_FORMAT_EXAMPLES = [
  { format: '{user}__country__{country}', desc: 'Défaut du fallback résidentiel — double underscore, pays en minuscule' },
  { format: '{user}-country-{country}', desc: 'Tiret au lieu de underscore' },
  { format: 'dc-{country}', desc: "Ignore le username d'origine, reconstruit entièrement (ex. \"dc-any\" → \"dc-us\")" },
  { format: '{user}-{COUNTRY}', desc: 'Pays en MAJUSCULE, simple suffixe (ex. "rotating" → "rotating-FR")' },
];

/** Barre flottante : applique/retire un gabarit "pays sélectionnable" sur la sélection courante de proxies. */
function BulkCountryFormatBar({
  count, busy, onApply, onCancel,
}: {
  count: number;
  busy: boolean;
  onApply: (format: string | null) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [format, setFormat] = useState('');

  return (
    <div className="sticky top-2 z-10 rounded-lg border border-primary/30 bg-primary/5 backdrop-blur-sm p-3 space-y-2 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{t('pool.bulkFormatSelected').replace('{n}', String(count))}</p>
        <Button variant="ghost" size="sm" onClick={onCancel} className="h-7 text-xs">{t('common.cancel')}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={format}
          onChange={(e) => setFormat(e.target.value)}
          placeholder="{user}-country-{country}"
          className="font-mono text-xs h-8 max-w-xs"
        />
        <Button size="sm" className="h-8" disabled={busy || !format} onClick={() => onApply(format)}>
          {t('pool.bulkFormatApply')}
        </Button>
        <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => onApply(null)}>
          {t('pool.bulkFormatRemove')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {COUNTRY_FORMAT_EXAMPLES.map((ex) => (
          <button
            key={ex.format}
            type="button"
            title={ex.desc}
            onClick={() => setFormat(ex.format)}
            className="rounded-full border border-dashed px-2 py-0.5 text-[11px] font-mono hover:bg-muted transition-colors"
          >
            {ex.format}
          </button>
        ))}
      </div>
    </div>
  );
}

function ImportDialog({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [protocol, setProtocol] = useState('');
  const [pool, setPool] = useState('');
  const [countrySelectable, setCountrySelectable] = useState(false);
  const [countryFormat, setCountryFormat] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState<FileScan | null>(null);
  const [testAfter, setTestAfter] = useState(true);

  const { data: pools } = useQuery({
    queryKey: ['proxy-pools'],
    queryFn: async () => (await api.get('/proxy-pools')).data.data as { id: string; name: string; color: string | null }[],
    enabled: open,
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult('');
    try {
      // Gros fichiers : envoi par paquets de 20 000 lignes (limite de taille des requêtes).
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      let imported = 0;
      let message = '';
      for (let i = 0; i < lines.length; i += 20000) {
        if (lines.length > 20000) setResult(`${Math.min(i + 20000, lines.length).toLocaleString()} / ${lines.length.toLocaleString()}…`);
        const { data: part } = await api.post('/monitoring/proxies/import', {
          text: lines.slice(i, i + 20000).join('\n'),
          protocol: protocol || undefined,
          pool: pool || undefined,
          countryFormat: countrySelectable && countryFormat ? countryFormat : undefined,
        });
        imported += Number(part.imported) || 0;
        message = part.message;
      }
      const data = { imported, message: lines.length > 20000 ? `${imported} proxies importés` : message };
      setResult(data.message);
      setText('');
      setScan(null);
      // Vérification automatique : un cycle du checker teste les proxies importés (vivant, latence, pays réel).
      if (testAfter && data.imported > 0) void api.post('/checker/run').catch(() => {});
      setTimeout(() => { setOpen(false); setResult(''); }, 1500);
      onDone();
    } catch (err) {
      setResult(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="gap-1.5 h-9">
          <Upload className="h-4 w-4" /> {t('pool.import')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[500px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('pool.import')}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4 pt-2">
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">
              Formats supportés : <code>ip:port</code>, <code>host:port</code>, <code>host:port:user:pass</code>, <code>user:pass@host:port</code> (un par ligne).
            </p>
          </div>
          <ProxyFileDrop existing={text} onLoaded={(txt, sc) => { setText(txt); setScan(sc); }} />
          {scan && (
            <p className="text-xs rounded-md bg-primary/5 border border-primary/20 px-2.5 py-1.5">
              {t('pool.files.summary')
                .replace('{files}', String(scan.files))
                .replace('{valid}', String(scan.valid))
                .replace('{dup}', String(scan.duplicates))
                .replace('{invalid}', String(scan.invalid))}
              {scan.skipped > 0 && ` ${t('pool.files.skipped').replace('{n}', String(scan.skipped))}`}
            </p>
          )}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={8}
            required
            placeholder={'proxy.example.com:8080\n185.220.101.4:8080:monuser:monpass\nsocks5://user:pass@12.34.56.78:1080'}
            className="w-full rounded-md border border-input bg-background/50 px-3 py-2 font-mono text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus:border-primary/50 transition-colors"
          />
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">{t('pool.forceProtocol')}</Label>
            <select
              value={protocol}
              onChange={(e) => setProtocol(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-ring"
            >
              <option value="">— Détection auto (ou HTTP par défaut)</option>
              <option value="http">http</option>
              <option value="socks4">socks4</option>
              <option value="socks5">socks5</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">{t('pools.assign')}</Label>
            <select
              value={pool}
              onChange={(e) => setPool(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-ring"
            >
              <option value="">{t('pools.noPool')}</option>
              {pools?.map((p) => (
                <option key={p.id} value={p.name}>{p.name}</option>
              ))}
            </select>
          </div>

          <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{t('pool.countrySelectable')}</p>
                <p className="text-xs text-muted-foreground mt-0.5 leading-snug">{t('pool.countrySelectableHint')}</p>
              </div>
              <Switch checked={countrySelectable} onCheckedChange={setCountrySelectable} />
            </div>
            {countrySelectable && (
              <div className="space-y-2 pt-1">
                <Input
                  value={countryFormat}
                  onChange={(e) => setCountryFormat(e.target.value)}
                  placeholder="{user}-country-{country}"
                  className="font-mono text-xs"
                />
                <p className="text-xs rounded-md bg-primary/5 border border-primary/20 px-2.5 py-1.5 text-muted-foreground">
                  {t('pool.countryFormatPerBatchHint')}
                </p>
                <div className="space-y-1 rounded-md border border-dashed p-2">
                  <p className="text-[11px] font-semibold text-muted-foreground">{t('pool.countryFormatExamples')}</p>
                  {COUNTRY_FORMAT_EXAMPLES.map((ex) => (
                    <button
                      key={ex.format}
                      type="button"
                      onClick={() => setCountryFormat(ex.format)}
                      className="block w-full text-left rounded px-1.5 py-1 hover:bg-muted transition-colors"
                    >
                      <code className="text-[11px] font-mono text-primary">{ex.format}</code>
                      <span className="text-[11px] text-muted-foreground"> — {ex.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-3">
            <p className="text-sm">{t('pool.files.testAfter')}</p>
            <Switch checked={testAfter} onCheckedChange={setTestAfter} />
          </div>
          {result && (
            <div className={`p-2.5 rounded-md text-xs font-semibold ${result.toLowerCase().includes('erreur') ? 'bg-destructive/10 text-destructive' : 'bg-emerald-500/10 text-emerald-500'}`}>
              {result}
            </div>
          )}
          <DialogFooter className="pt-2 border-t border-border">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={busy}>
              Annuler
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {t('pool.import')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
