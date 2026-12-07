import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiError } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { toast } from '@/lib/toast';
import { Button, Input, Switch } from '@/components/ui';

interface Rule {
  id: string;
  name: string | null;
  pool: string | null;
  username: string | null;
  statuses: string;
  retries: number;
  banMinutes: number;
  switchCountry: string | null;
  enabled: boolean;
}
interface Pool { id: string; name: string }

/** Paramètres → Scraper : règles de retry (HTTP en clair seulement — en HTTPS le statut n'est pas visible). */
export function RetryRules() {
  const t = useT();
  const qc = useQueryClient();
  const { data: rules = [] } = useQuery({
    queryKey: ['retry-rules'],
    queryFn: async () => ((await api.get('/retry-rules')).data.data ?? []) as Rule[],
  });
  const { data: pools = [] } = useQuery({
    queryKey: ['proxy-pools'],
    queryFn: async () => ((await api.get('/proxy-pools')).data.data ?? []) as Pool[],
  });
  const [scope, setScope] = useState<'pool' | 'username'>('pool');
  const [target, setTarget] = useState('');
  const [statuses, setStatuses] = useState('403,429,5xx');
  const [retries, setRetries] = useState(2);
  const [ban, setBan] = useState(0);
  const [country, setCountry] = useState('');
  const [testStatus, setTestStatus] = useState('429');
  const [testMsg, setTestMsg] = useState('');

  const refresh = () => void qc.invalidateQueries({ queryKey: ['retry-rules'] });
  const create = useMutation({
    mutationFn: async () =>
      api.post('/retry-rules', {
        [scope]: target.trim(),
        statuses,
        retries,
        banMinutes: ban,
        ...(country.trim() ? { switchCountry: country.trim().toUpperCase() } : {}),
      }),
    onSuccess: () => { toast.success(t('retry.saved')); setTarget(''); refresh(); },
    onError: (e) => toast.error(apiError(e)),
  });
  const patch = useMutation({
    mutationFn: async (v: { id: string; enabled: boolean }) => api.patch(`/retry-rules/${v.id}`, { enabled: v.enabled }),
    onSuccess: refresh,
    onError: (e) => toast.error(apiError(e)),
  });
  const del = useMutation({
    mutationFn: async (id: string) => api.delete(`/retry-rules/${id}`),
    onSuccess: refresh,
    onError: (e) => toast.error(apiError(e)),
  });
  const test = useMutation({
    mutationFn: async () =>
      (await api.post('/retry-rules/test', { status: Number(testStatus), ...(target.trim() ? { [scope]: target.trim() } : {}) })).data.data,
    onSuccess: (d: { matched: boolean }) => setTestMsg(d.matched ? t('retry.testYes') : t('retry.testNo')),
    onError: (e) => toast.error(apiError(e)),
  });

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div>
        <p className="text-sm font-semibold">{t('retry.title')}</p>
        <p className="text-xs text-muted-foreground">{t('retry.hint')}</p>
        <p className="mt-1 text-xs text-amber-600">{t('retry.limit')}</p>
      </div>
      {rules.length > 0 && (
        <ul className="space-y-2">
          {rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
              <span className="font-medium">{r.username ? `${t('retry.account')} ${r.username}` : `${t('retry.category')} ${r.pool}`}</span>
              <code className="text-xs">{r.statuses}</code>
              <span className="text-xs text-muted-foreground">
                ×{r.retries}{r.banMinutes ? ` · ban ${r.banMinutes} min` : ''}{r.switchCountry ? ` · ${r.switchCountry}` : ''}
              </span>
              <span className="ml-auto flex items-center gap-2">
                <Switch checked={r.enabled} onCheckedChange={(v) => patch.mutate({ id: r.id, enabled: v })} />
                <Button type="button" size="sm" variant="outline" onClick={() => del.mutate(r.id)}>{t('common.delete')}</Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-3">
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={scope} onChange={(e) => { setScope(e.target.value as 'pool' | 'username'); setTarget(''); }}>
          <option value="pool">{t('retry.category')}</option>
          <option value="username">{t('retry.account')}</option>
        </select>
        {scope === 'pool' ? (
          <select className="h-9 rounded-md border bg-background px-2 text-sm sm:col-span-2" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">—</option>
            {pools.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
          </select>
        ) : (
          <Input className="sm:col-span-2" value={target} onChange={(e) => setTarget(e.target.value)} placeholder={t('retry.accountPh')} />
        )}
        <Input value={statuses} onChange={(e) => setStatuses(e.target.value)} placeholder="403,429,5xx" className="font-mono text-xs" />
        <Input type="number" min={1} max={5} value={retries} onChange={(e) => setRetries(Number(e.target.value))} title={t('retry.retries')} />
        <Input type="number" min={0} max={1440} value={ban} onChange={(e) => setBan(Number(e.target.value))} title={t('retry.ban')} />
        <Input value={country} maxLength={2} onChange={(e) => setCountry(e.target.value)} placeholder={t('retry.country')} />
        <Button type="button" size="sm" disabled={!target.trim() || create.isPending} onClick={() => create.mutate()}>{t('retry.add')}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{t('retry.test')}</span>
        <Input className="w-20" value={testStatus} onChange={(e) => setTestStatus(e.target.value)} />
        <Button type="button" size="sm" variant="outline" onClick={() => test.mutate()}>{t('retry.testBtn')}</Button>
        {testMsg && <span>{testMsg}</span>}
      </div>
    </div>
  );
}
