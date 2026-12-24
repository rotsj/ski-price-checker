import { googleSearchSource } from './google-search.js';
import { createNordicStoreDiscoverySource, NORDIC_STORE_CONFIGS } from './nordic-stores.js';
import { prisjaktDiscoverySource } from './prisjakt.js';
import type { DiscoverySource } from './types.js';

// Four-hour slots match the cron schedule. Rotate the catalogue to keep the
// per-product browser budget bounded, including at least one EU shop each run.
export function scheduledSources(apiKey?: string, now = Date.now()): DiscoverySource[] {
  const slot = Math.floor(now / (4 * 60 * 60 * 1000));
  const sources = [prisjaktDiscoverySource];
  if (apiKey?.trim()) sources.push(googleSearchSource(apiKey.trim(), slot % 2 === 1));

  for (const [region, count] of [['SE', 4], ['EU', 1], ['NO', 1]] as const) {
    const stores = NORDIC_STORE_CONFIGS.filter((store) => store.country === region);
    for (let i = 0; i < Math.min(stores.length, count); i++) {
      sources.push(createNordicStoreDiscoverySource(stores[(slot * count + i) % stores.length]));
    }
  }
  return sources;
}

// Use the merchant name only to choose from known stores. Never construct a
// destination host from free text or visit the opaque affiliate URL.
export function merchantSources(names: string[], scheduled: DiscoverySource[]): DiscoverySource[] {
  const key = (name: string) => name.toLowerCase().replace(/(?:\.se|\.com|\.eu|\.no| webbshop)$/, '').replace(/[^a-z0-9]/g, '');
  const wanted = new Set(names.map(key));
  return NORDIC_STORE_CONFIGS
    .filter((store) => wanted.has(key(store.name)) && !scheduled.some((s) => s.name === store.name))
    .slice(0, 2)
    .map(createNordicStoreDiscoverySource);
}
