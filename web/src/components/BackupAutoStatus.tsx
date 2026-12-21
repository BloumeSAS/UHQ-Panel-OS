import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

interface AutoStatus {
  enabled: boolean; cron: string; nextRun: string | null; running: boolean;
  last: { at: number; ok: boolean; error?: string; failedAt?: number; baseline?: boolean } | null;
}

/** État de la sauvegarde AUTOMATIQUE : prochaine exécution, dernière réussite, dernier échec (persisté côté serveur). */
export function BackupAutoStatus() {
  const t = useT();
  const { data } = useQuery<AutoStatus>({
    queryKey: ['backup-auto-status'],
    queryFn: async () => (await api.get('/backup/auto-status')).data.data,
    refetchInterval: 30_000,
  });
  if (!data) return null;
  const fmt = (v: string | number) => new Date(v).toLocaleString();
  const lastOk = data.last?.at && !data.last.baseline ? fmt(data.last.at) : t('backup.auto.never');
  const failed = data.last && !data.last.ok && data.last.error;
  return (
    <div className="rounded-lg border bg-muted/20 px-4 py-3 text-xs space-y-0.5">
      <div className="font-medium">{t('backup.auto.title')}{data.running ? ` — ${t('backup.auto.running')}` : !data.enabled ? ` — ${t('backup.auto.off')}` : ''}</div>
      {data.enabled && data.nextRun && <div className="text-muted-foreground">{t('backup.auto.next').replace('{d}', fmt(data.nextRun))}</div>}
      <div className="text-muted-foreground">{t('backup.auto.last').replace('{d}', lastOk)}</div>
      {failed && <div className={cn('text-destructive')}>{t('backup.auto.failed').replace('{e}', data.last!.error!)}</div>}
      <div className="text-muted-foreground">{t('backup.auto.catchup')}</div>
    </div>
  );
}
