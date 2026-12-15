import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, RefreshCw } from 'lucide-react';
import { api, apiError } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { Button, Input } from '@/components/ui';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

interface Quota { usedDay: number; usedMonth: number; limit: number | null; period: 'day' | 'month' | null; used: number | null; remaining: number | null; exhausted: boolean; lastError?: string }
interface Status {
  provider: string;
  providers: { id: string; types: string[]; planNote: string; keySet: boolean | null; quota: Quota }[];
  local: {
    enabled: boolean; ranges: number;
    lists: { type: string; url: string; entries: number; updatedAt: number | null; error: string | null }[];
    geolite: { configured: boolean; loaded: boolean; updatedAt: number | null; error: string | null };
  };
}
interface Verdict {
  blocked: boolean; types: string[];
  layers: {
    asn: { org: string | null; types: string[] };
    local: { enabled: boolean; types: string[]; org?: string };
    api: { provider: string; used: boolean; skipped?: string; vpn: boolean | null; types: string[] } | null;
  };
}

const LABEL: Record<string, string> = { proxycheck: 'proxycheck.io', vpndetection: 'VPNDetection', ip2location: 'IP2Location.io', local: 'Local' };
const fmt = (ts: number | null, never: string) => (ts ? new Date(ts).toLocaleString() : never);

/** État de l'anti-VPN : quota de chaque service, base locale gratuite, test d'une adresse. */
export function AntiVpnStatus() {
  const t = useT();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<Status>({
    queryKey: ['anti-vpn-status'],
    queryFn: async () => (await api.get('/anti-vpn/status')).data,
    refetchInterval: 30_000,
  });
  const [busy, setBusy] = useState(false);
  const [ip, setIp] = useState('');
  const [verdict, setVerdict] = useState<Verdict | null>(null);

  const refresh = async () => {
    setBusy(true);
    try {
      await api.post('/anti-vpn/refresh');
      toast.success(t('avpn.refreshed'));
      await qc.invalidateQueries({ queryKey: ['anti-vpn-status'] });
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setBusy(true);
    setVerdict(null);
    try {
      setVerdict((await api.post('/anti-vpn/test', { ip: ip.trim() })).data);
      void qc.invalidateQueries({ queryKey: ['anti-vpn-status'] });
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  if (isLoading || !data) return <div className="text-xs text-muted-foreground"><Loader2 className="inline h-3 w-3 animate-spin" /></div>;
  const typeName = (x: string) => t(`avpn.type.${x}`);

  return (
    <div className="space-y-3 rounded-xl border bg-muted/10 p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{t('avpn.status')}</h4>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={refresh}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          <span className="ml-1.5">{t('avpn.refresh')}</span>
        </Button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr className="text-left">
              <th className="py-1 pr-3 font-medium">{t('avpn.service')}</th>
              <th className="py-1 pr-3 font-medium">{t('avpn.detects')}</th>
              <th className="py-1 font-medium">{t('avpn.quota')}</th>
            </tr>
          </thead>
          <tbody>
            {data.providers.map((p) => (
              <tr key={p.id} className={cn('border-t align-top', data.provider === p.id && 'bg-primary/5')}>
                <td className="py-1.5 pr-3">
                  <b>{LABEL[p.id]}</b>
                  {data.provider === p.id && <span className="ml-1 rounded bg-primary px-1 text-[10px] text-primary-foreground">●</span>}
                  <div className="text-[11px] text-muted-foreground">{p.keySet == null ? '' : p.keySet ? t('avpn.keySet') : t('avpn.keyNone')}</div>
                </td>
                <td className="py-1.5 pr-3">
                  {p.types.map(typeName).join(', ')}
                  <div className="text-[11px] text-muted-foreground">{t(`avpn.plan.${p.planNote}`)}</div>
                </td>
                <td className="py-1.5">
                  {p.id === 'local' ? (
                    <span className="text-muted-foreground">{t('avpn.noQuota')}</span>
                  ) : (
                    <>
                      {p.quota.limit != null && p.quota.period ? (
                        <>
                          <div className={cn(p.quota.exhausted && 'font-semibold text-destructive')}>
                            {t('avpn.used').replace('{u}', String(p.quota.used ?? 0)).replace('{l}', String(p.quota.limit)).replace('{p}', t(`avpn.${p.quota.period}`))}
                          </div>
                          <div className="mt-1 h-1.5 w-32 overflow-hidden rounded bg-muted">
                            <div className={cn('h-full', p.quota.exhausted ? 'bg-destructive' : 'bg-primary')} style={{ width: `${Math.min(100, ((p.quota.used ?? 0) / p.quota.limit) * 100)}%` }} />
                          </div>
                          {p.quota.exhausted && <div className="text-[11px] text-destructive">{t('avpn.exhausted')}</div>}
                        </>
                      ) : (
                        <div className="text-muted-foreground">{t('avpn.noQuota')}</div>
                      )}
                      <div className="text-[11px] text-muted-foreground">{t('avpn.usedOnly').replace('{d}', String(p.quota.usedDay)).replace('{m}', String(p.quota.usedMonth))}</div>
                      {p.quota.lastError && <div className="text-[11px] text-amber-600">{t('avpn.lastError')} : {p.quota.lastError}</div>}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1 text-[11px] text-muted-foreground">{t('avpn.counted')}</p>
      </div>

      <div className="space-y-1 text-xs">
        <div className="font-medium">{t('avpn.localStatus')} — {data.local.enabled ? t('avpn.ranges').replace('{n}', String(data.local.ranges)) : t('avpn.inactive')}</div>
        {data.local.lists.map((l) => (
          <div key={l.url} className="flex flex-wrap gap-x-2 text-muted-foreground">
            <span className="font-mono">{typeName(l.type)}</span>
            <span>{t('avpn.ranges').replace('{n}', String(l.entries))}</span>
            <span>{t('avpn.updated').replace('{d}', fmt(l.updatedAt, t('avpn.never')))}</span>
            {l.error && <span className="text-amber-600">{l.error}</span>}
          </div>
        ))}
        <div className="text-muted-foreground">
          {t('avpn.geolite')} : {data.local.geolite.loaded ? `${t('avpn.geoliteOk')} · ${t('avpn.updated').replace('{d}', fmt(data.local.geolite.updatedAt, t('avpn.never')))}` : data.local.geolite.configured ? (data.local.geolite.error ?? '…') : t('avpn.geoliteNone')}
          {data.local.geolite.loaded && data.local.geolite.error && <span className="ml-2 text-amber-600">{data.local.geolite.error}</span>}
        </div>
      </div>

      <div className="space-y-2 border-t pt-3">
        <div className="text-xs font-medium">{t('avpn.test')}</div>
        <div className="flex gap-2">
          <Input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="1.2.3.4" className="max-w-xs font-mono text-xs" />
          <Button type="button" size="sm" disabled={busy || !ip.trim()} onClick={test}>{t('avpn.testBtn')}</Button>
        </div>
        {verdict && (
          <div className="space-y-0.5 text-xs">
            <div className={cn('font-semibold', verdict.blocked ? 'text-destructive' : 'text-emerald-600')}>
              {verdict.blocked ? t('avpn.testBlocked') : t('avpn.testClean')}{verdict.types.length > 0 && ` — ${verdict.types.map(typeName).join(', ')}`}
            </div>
            <div className="text-muted-foreground">{t('avpn.layerAsn')} : {verdict.layers.asn.org ? `${verdict.layers.asn.org} (${verdict.layers.asn.types.map(typeName).join(', ')})` : '—'}</div>
            <div className="text-muted-foreground">{t('avpn.layerLocal')} : {verdict.layers.local.enabled ? (verdict.layers.local.types.map(typeName).join(', ') || '—') : t('avpn.inactive')}{verdict.layers.local.org ? ` · ${verdict.layers.local.org}` : ''}</div>
            <div className="text-muted-foreground">
              {t('avpn.layerApi')} : {verdict.layers.api
                ? (verdict.layers.api.skipped && !verdict.layers.api.types.length ? t('avpn.testSkipped').replace('{r}', verdict.layers.api.skipped) : (verdict.layers.api.types.map(typeName).join(', ') || '—')) + ` (${LABEL[verdict.layers.api.provider]})`
                : '—'}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
