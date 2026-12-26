import { useEffect, useState, type ComponentType } from 'react';
import { Puzzle } from 'lucide-react';

type Icon = ComponentType<{ className?: string }>;

let loaded: Record<string, unknown> | null = null;
let loading: Promise<void> | null = null;
const load = () =>
  (loading ??= import('@/lib/all-icons').then(
    (m) => {
      loaded = m.icons as Record<string, unknown>;
    },
    () => {
      loading = null; // réseau coupé : nouvel essai au prochain affichage
    },
  ));

/** Icône choisie par un addon (nom Lucide dans son manifest). La bibliothèque complète n'est téléchargée que si une telle icône s'affiche. */
export function DynamicIcon({ name, className }: { name?: string; className?: string }) {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!name || loaded) return;
    let alive = true;
    void load().then(() => alive && refresh((n) => n + 1));
    return () => {
      alive = false;
    };
  }, [name]);
  // Un nom de manifest commence par une majuscule : écarte « icons », « createLucideIcon »…
  const Found = name && loaded && /^[A-Z]/.test(name) ? (loaded[name] as Icon | undefined) : undefined;
  const Shown: Icon = Found ?? Puzzle;
  return <Shown className={className} />;
}

const byName = new Map<string, Icon>();
/** Même icône, sous forme de composant stable (menus). */
export function iconByName(name: string): Icon {
  let C = byName.get(name);
  if (!C) byName.set(name, (C = ({ className }) => <DynamicIcon name={name} className={className} />));
  return C;
}
