/**
 * En-têtes transmis à un addon embarqué. L'adresse du visiteur est celle que le PANEL a établie : les valeurs envoyées par le
 * navigateur sont remplacées, sinon les limites par adresse des addons étaient contournables ou retournables contre un tiers.
 */
export function forwardedHeaders<T extends Record<string, unknown>>(headers: T, clientIp: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...headers };
  delete out['x-real-ip'];
  delete out['cf-connecting-ip'];
  delete out['true-client-ip'];
  delete out['forwarded'];
  out['x-forwarded-for'] = clientIp;
  return out;
}
