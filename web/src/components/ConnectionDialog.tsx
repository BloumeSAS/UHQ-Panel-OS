import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, apiError } from '@/lib/api';
import { Check, Copy, Dices } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/dialog';
import { Button, Input, Label } from '@/components/ui';
import { cn } from '@/lib/utils';

export interface ConnectionInfo {
  host: string;
  port: string | number;
  username: string;
  password: string;
  label?: string;
  /** ID du compte (espace client) : active « Tester ma connexion » et les dernières requêtes. */
  proxyId?: string;
  /** Filtre pays du compte (codes séparés par des virgules) : sert d'indication pour l'option « pays ». */
  countryFilter?: string | null;
  /** Durée de session du compte en secondes : plafond de l'option « durée ». */
  stickyTtl?: number | null;
}

const randomSession = () => Math.random().toString(36).slice(2, 10);

/**
 * Générateur de lignes de connexion : un compte → toutes les formes dont un client a besoin (texte brut, URL, curl,
 * Python, Node, Playwright, Puppeteer, navigateur), prêtes à copier. Le moteur parle le protocole proxy HTTP
 * (HTTPS via CONNECT) ; l'option « session » ajoute `-session-<id>` à l'identifiant (IP conservée), sans elle
 * chaque connexion peut obtenir une IP différente (rotation).
 */
export function ConnectionDialog({ info, onClose }: { info: ConnectionInfo | null; onClose: () => void }) {
  const t = useT();
  const [session, setSession] = useState('');
  const [country, setCountry] = useState('');
  const [ttl, setTtl] = useState('');
  const [copied, setCopied] = useState<string | null>(null);

  const snippets = useMemo(() => {
    if (!info) return [];
    const H = String(info.host);
    const P = String(info.port);
    // Options facultatives : la syntaxe classique (sans options) reste celle par défaut.
    const cc = /^[A-Za-z]{2}$/.test(country.trim()) ? country.trim().toLowerCase() : '';
    const tt = /^\d{1,6}$/.test(ttl.trim()) && Number(ttl) > 0 ? ttl.trim() : '';
    const U = info.username + (cc ? `-country-${cc}` : '') + (session.trim() ? `-session-${session.trim()}` : '') + (tt && session.trim() ? `-ttl-${tt}` : '');
    const W = info.password;
    const enc = encodeURIComponent;
    const url = `http://${enc(U)}:${enc(W)}@${H}:${P}`;
    const q = (s: string) => JSON.stringify(s);
    return [
      { id: 'raw', label: 'host:port:user:pass', lang: '', code: `${H}:${P}:${U}:${W}` },
      { id: 'at', label: 'user:pass@host:port', lang: '', code: `${U}:${W}@${H}:${P}` },
      { id: 'url', label: 'URL (http://…)', lang: '', code: url },
      { id: 'curl', label: 'curl', lang: 'bash', code: `curl -x "http://${H}:${P}" --proxy-user ${q(`${U}:${W}`)} https://api.ipify.org` },
      {
        id: 'py',
        label: 'Python (requests)',
        lang: 'python',
        code: `import requests\n\nproxy = ${q(url)}\nr = requests.get("https://api.ipify.org", proxies={"http": proxy, "https": proxy}, timeout=30)\nprint(r.text)`,
      },
      {
        id: 'node',
        label: 'Node.js (undici)',
        lang: 'js',
        code: `import { ProxyAgent, fetch } from 'undici';\n\nconst dispatcher = new ProxyAgent({\n  uri: ${q(`http://${H}:${P}`)},\n  token: 'Basic ' + Buffer.from(${q(`${U}:${W}`)}).toString('base64'),\n});\nconst res = await fetch('https://api.ipify.org', { dispatcher });\nconsole.log(await res.text());`,
      },
      {
        id: 'pw',
        label: 'Playwright',
        lang: 'js',
        code: `import { chromium } from 'playwright';\n\nconst browser = await chromium.launch({\n  proxy: { server: ${q(`http://${H}:${P}`)}, username: ${q(U)}, password: ${q(W)} },\n});\nconst page = await browser.newPage();\nawait page.goto('https://api.ipify.org');\nconsole.log(await page.textContent('body'));\nawait browser.close();`,
      },
      {
        id: 'pp',
        label: 'Puppeteer',
        lang: 'js',
        code: `import puppeteer from 'puppeteer';\n\nconst browser = await puppeteer.launch({ args: [${q(`--proxy-server=http://${H}:${P}`)}] });\nconst page = await browser.newPage();\nawait page.authenticate({ username: ${q(U)}, password: ${q(W)} });\nawait page.goto('https://api.ipify.org');\nconsole.log(await page.evaluate(() => document.body.innerText));\nawait browser.close();`,
      },
      {
        id: 'browser',
        label: t('conn.browser'),
        lang: '',
        code: `${t('conn.browserSteps')}\n\n${t('conn.browserType')} : HTTP\n${t('conn.browserHost')} : ${H}\n${t('conn.browserPort')} : ${P}\n${t('conn.browserUser')} : ${U}\n${t('conn.browserPass')} : ${W}`,
      },
    ];
  }, [info, session, country, ttl, t]);

  const copy = async (id: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = code;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  };

  return (
    <Dialog open={!!info} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-3xl max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t('conn.title')}
            {info?.label ? ` — ${info.label}` : ''}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <p className="text-muted-foreground">{t('conn.intro')}</p>

          <div className="rounded-lg border p-3">
            <Label className="text-xs">{t('conn.session')}</Label>
            <div className="mt-1 flex gap-2">
              <Input
                value={session}
                onChange={(e) => setSession(e.target.value.replace(/[^A-Za-z0-9_]/g, '').slice(0, 24))}
                placeholder={t('conn.sessionPlaceholder')}
                className="max-w-xs"
              />
              <Button type="button" variant="outline" size="icon" onClick={() => setSession(randomSession())} title={t('conn.randomSession')}>
                <Dices className="h-4 w-4" />
              </Button>
              {session && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setSession('')}>
                  {t('conn.noSession')}
                </Button>
              )}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">{session ? t('conn.sessionOn') : t('conn.sessionOff')}</p>
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-medium">{t('conn.advanced')}</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">{t('conn.country')}</Label>
                  <Input
                    value={country}
                    onChange={(e) => setCountry(e.target.value.replace(/[^A-Za-z]/g, '').slice(0, 2))}
                    placeholder="FR"
                    className="mt-1 max-w-[6rem] uppercase"
                  />
                  <p className="mt-1 text-xs text-muted-foreground">
                    {info?.countryFilter ? t('conn.countryLimited').replace('{list}', info.countryFilter) : t('conn.countryHint')}
                  </p>
                </div>
                <div>
                  <Label className="text-xs">{t('conn.ttl')}</Label>
                  <Input
                    value={ttl}
                    onChange={(e) => setTtl(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                    placeholder={info?.stickyTtl ? String(info.stickyTtl) : '600'}
                    disabled={!session.trim()}
                    className="mt-1 max-w-[8rem]"
                  />
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('conn.ttlHint').replace('{max}', String(info?.stickyTtl ?? 1800))}
                  </p>
                </div>
              </div>
            </details>
          </div>

          <div className="space-y-3">
            {snippets.map((sn) => (
              <div key={sn.id} className="rounded-lg border">
                <div className="flex items-center justify-between border-b px-3 py-1.5">
                  <span className="text-xs font-medium">{sn.label}</span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => copy(sn.id, sn.code)} className="h-7 gap-1.5 text-xs">
                    {copied === sn.id ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied === sn.id ? t('common.copied') : t('common.copy')}
                  </Button>
                </div>
                <pre className={cn('overflow-x-auto whitespace-pre-wrap break-all p-3 font-mono text-xs')}>{sn.code}</pre>
              </div>
            ))}
          </div>

          {info?.proxyId && <MyTest id={info.proxyId} />}

          <p className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">{t('conn.note')}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface TestResult { ok: boolean; latencyMs: number | null; ip: string | null; country: string | null; reason: string | null }
interface Req { ts: number; host: string; method: string; durationMs: number; bytesIn: number; bytesOut: number }

/** Test de connexion + dernières requêtes du compte : uniquement des données destinées au client (jamais d'amont). */
function MyTest({ id }: { id: string }) {
  const t = useT();
  const [res, setRes] = useState<TestResult | null>(null);
  const test = useMutation({
    mutationFn: async () => (await api.post(`/me/proxies/${id}/test`)).data.data as TestResult,
    onSuccess: setRes,
    onError: (e) => setRes({ ok: false, latencyMs: null, ip: null, country: null, reason: apiError(e) }),
  });
  const { data: reqs = [], refetch } = useQuery({
    queryKey: ['me-requests', id],
    queryFn: async () => ((await api.get(`/me/proxies/${id}/requests`)).data.data.events ?? []) as Req[],
  });
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" disabled={test.isPending} onClick={() => { setRes(null); test.mutate(); void refetch(); }}>
          {t('conn.test')}
        </Button>
        {res && (res.ok
          ? <span className="text-emerald-600">{t('conn.testOk')} {res.ip}{res.country ? ` (${res.country})` : ''} · {res.latencyMs} ms</span>
          : <span className="text-destructive">{t('conn.testKo')} {res.reason}</span>)}
      </div>
      <p className="text-xs font-medium">{t('conn.recent')}</p>
      {reqs.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('conn.recentNone')}</p>
      ) : (
        <ul className="max-h-40 space-y-1 overflow-y-auto font-mono text-xs">
          {reqs.slice(0, 20).map((r, i) => (
            <li key={i} className="flex justify-between gap-2">
              <span className="truncate">{new Date(r.ts).toLocaleTimeString()} {r.method} {r.host}</span>
              <span className="shrink-0 text-muted-foreground">{r.durationMs} ms · {Math.round((r.bytesIn + r.bytesOut) / 1024)} Ko</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
