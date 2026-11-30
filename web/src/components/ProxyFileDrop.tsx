import { useRef, useState } from 'react';
import { FileText, FolderOpen } from 'lucide-react';
import { useT } from '@/lib/i18n';

/** Résumé de l'analyse des fichiers déposés. */
export interface FileScan {
  files: number;
  skipped: number;
  valid: number;
  duplicates: number;
  invalid: number;
}

const MAX_FILE = 20 * 1024 * 1024; // 20 Mo par fichier
const MAX_TOTAL = 100 * 1024 * 1024;
const TEXT_EXT = /\.(txt|csv|tsv|list|lst|log|json|conf|cfg|ini|md|dat|proxies|proxy)$/i;

/** Même logique (simplifiée) que `parseProxyLine` côté API : sert à compter et dédoublonner AVANT l'envoi. */
function looksLikeProxy(raw: string): boolean {
  let s = raw.trim();
  if (!s || s.startsWith('#')) return false;
  s = s.replace(/^(https?|socks[45]?h?|socks):\/\//i, '');
  const at = s.lastIndexOf('@');
  const candidates = at === -1 ? [s] : [s.slice(at + 1), s.slice(0, at)];
  return candidates.some((c) => {
    const p = c.split(':');
    if (p.length < 2 || !/^\d{1,5}$/.test(p[1])) return false;
    const port = Number(p[1]);
    const host = p[0];
    return port >= 1 && port <= 65535 && /^[a-z0-9.-]+$/i.test(host) && host.includes('.');
  });
}

/** Extrait les proxies d'un contenu texte quelconque (une ligne, CSV, JSON, séparateurs variés). */
export function extractProxies(text: string): { valid: string[]; invalid: number } {
  const valid: string[] = [];
  let invalid = 0;
  for (const line of text.split(/\r?\n/)) {
    const l = line.trim();
    if (!l || l.startsWith('#') || l.startsWith('//')) continue;
    if (looksLikeProxy(l)) {
      valid.push(l);
      continue;
    }
    // Ligne composée (CSV, JSON, tableau) : on cherche les morceaux qui ressemblent à un proxy.
    const parts = l.split(/[\s,;|"'`[\]{}()<>]+/).filter(Boolean);
    const found = parts.filter(looksLikeProxy);
    if (found.length) valid.push(...found);
    else invalid += 1;
  }
  return { valid, invalid };
}

/** Lit des fichiers ou un dossier entier, extrait et dédoublonne les proxies, puis les renvoie au formulaire d'import. */
export function ProxyFileDrop({ existing, onLoaded }: { existing: string; onLoaded: (text: string, scan: FileScan) => void }) {
  const t = useT();
  const filesRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);

  const handle = async (list: File[]) => {
    if (!list.length) return;
    setBusy(true);
    try {
      let total = 0;
      let skipped = 0;
      let invalid = 0;
      let read = 0;
      const all: string[] = [];
      for (const f of list) {
        const textLike = TEXT_EXT.test(f.name) || f.type.startsWith('text/') || f.type === 'application/json' || !/\.[a-z0-9]{1,5}$/i.test(f.name);
        if (!textLike || f.size > MAX_FILE || total + f.size > MAX_TOTAL) {
          skipped += 1;
          continue;
        }
        total += f.size;
        const txt = await f.text();
        // Fichier binaire déguisé : ignoré.
        if (txt.includes('\u0000')) {
          skipped += 1;
          continue;
        }
        const r = extractProxies(txt);
        all.push(...r.valid);
        invalid += r.invalid;
        read += 1;
      }
      const seen = new Set(existing.split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean));
      const out: string[] = [];
      let duplicates = 0;
      for (const p of all) {
        const k = p.toLowerCase();
        if (seen.has(k)) duplicates += 1;
        else {
          seen.add(k);
          out.push(p);
        }
      }
      const merged = [existing.trim(), out.join('\n')].filter(Boolean).join('\n');
      onLoaded(merged, { files: read, skipped, valid: out.length, duplicates, invalid });
    } finally {
      setBusy(false);
    }
  };

  const fromInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    void handle(Array.from(e.target.files ?? []));
    e.target.value = '';
  };

  /** Glisser-déposer : fichiers ET dossiers (parcours récursif). */
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const items = Array.from(e.dataTransfer.items ?? []);
    const entries = items.map((i) => (i as any).webkitGetAsEntry?.()).filter(Boolean);
    if (!entries.length) return void handle(Array.from(e.dataTransfer.files));
    const files: File[] = [];
    const walk = async (entry: any, depth = 0): Promise<void> => {
      if (depth > 10 || files.length > 5000) return;
      if (entry.isFile) {
        files.push(await new Promise<File>((res, rej) => entry.file(res, rej)));
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch: any[] = [];
        do {
          batch = await new Promise<any[]>((res, rej) => reader.readEntries(res, rej));
          for (const c of batch) await walk(c, depth + 1);
        } while (batch.length);
      }
    };
    for (const en of entries) await walk(en);
    void handle(files);
  };

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={onDrop}
      className={`rounded-lg border-2 border-dashed p-3 text-center transition-colors ${drag ? 'border-primary bg-primary/5' : 'border-border'}`}
    >
      <p className="text-xs text-muted-foreground">{busy ? t('pool.files.reading') : t('pool.files.drop')}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <button type="button" disabled={busy} onClick={() => filesRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs hover:bg-muted">
          <FileText className="h-3.5 w-3.5" /> {t('pool.files.pickFiles')}
        </button>
        <button type="button" disabled={busy} onClick={() => dirRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs hover:bg-muted">
          <FolderOpen className="h-3.5 w-3.5" /> {t('pool.files.pickFolder')}
        </button>
      </div>
      <input ref={filesRef} type="file" multiple hidden onChange={fromInput} />
      <input ref={dirRef} type="file" multiple hidden onChange={fromInput} {...({ webkitdirectory: '', directory: '' } as any)} />
    </div>
  );
}
