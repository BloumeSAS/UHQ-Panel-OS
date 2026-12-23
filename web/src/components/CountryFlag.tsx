import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/dialog';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/**
 * Drapeaux emoji (indicateurs régionaux Unicode) ne rendent PAS sur Windows —
 * Chrome/Edge/Firefox y affichent le code pays en texte brut faute de police
 * système avec ces glyphes (contrairement à macOS/Android/iOS). On utilise donc
 * de petites images (flagcdn.com) qui rendent pareil sur toutes les plateformes.
 */
export function flagImageUrl(countryCode: string, width: 20 | 24 | 40 = 20): string | null {
  const code = countryCode.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(code)) return null;
  return `https://flagcdn.com/w${width}/${code}.png`;
}

export function CountryFlag({ code, className }: { code: string; className?: string }) {
  const url = flagImageUrl(code);
  if (!url) return <span className={className}>🌐</span>;
  return (
    <img
      src={url}
      alt={code.trim().toUpperCase()}
      title={code.trim().toUpperCase()}
      loading="lazy"
      className={cn('inline-block h-3.5 w-5 rounded-sm object-cover align-middle', className)}
      onError={(e) => {
        (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
      }}
    />
  );
}

/**
 * Filtre de pays d'un compte : 3 drapeaux au plus, puis une 4e case qui mélange les autres (drapeaux empilés + « +N »).
 * Jusqu'à 4 pays, tout est affiché. Un clic ouvre la liste complète.
 */
export function CountryFlags({ value, empty = '—' }: { value: string | null | undefined; empty?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const codes = (value ?? '').split(',').map((c) => c.trim()).filter(Boolean);
  if (codes.length === 0) return <span className="text-muted-foreground">{empty}</span>;

  const shown = codes.length <= 4 ? codes : codes.slice(0, 3);
  const others = codes.slice(shown.length);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1 whitespace-nowrap transition-opacity hover:opacity-75" title={codes.join(', ').toUpperCase()}>
        {shown.map((c, i) => <CountryFlag key={`${c}-${i}`} code={c} />)}
        {others.length > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-1.5 py-0.5">
            <span className="flex -space-x-2.5">
              {others.slice(0, 3).map((c, i) => <CountryFlag key={`${c}-${i}`} code={c} className="h-3 w-4 ring-1 ring-background" />)}
            </span>
            <span className="text-xs font-medium text-muted-foreground">+{others.length}</span>
          </span>
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('sub.countries')} ({codes.length})</DialogTitle>
          </DialogHeader>
          <div className="grid max-h-[60vh] grid-cols-4 gap-2 overflow-y-auto py-2 sm:grid-cols-6">
            {codes.map((c, i) => (
              <div key={`${c}-${i}`} className="flex flex-col items-center gap-1 rounded-md border border-border p-2 text-xs">
                <CountryFlag code={c} className="h-5 w-7" />
                <span className="font-mono uppercase">{c}</span>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
