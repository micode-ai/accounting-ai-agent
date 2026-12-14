import { WFirmaError } from '../wfirma/errors';
import type { WFirmaCacheService } from '../wfirma-cache.service';

export type KpirNoneCache = Pick<WFirmaCacheService, 'getCachedData' | 'cacheData'>;

const key = (year: number) => `kpir_none_${year}`;

/** True when wFirma already answered that this company keeps no KPiR for the year (full accounting). */
export async function knownNoKpir(cache: KpirNoneCache | undefined, userId: string, year: number): Promise<boolean> {
  return !!cache && (await cache.getCachedData<{ none: boolean }>(userId, 'financial', key(year)))?.none === true;
}

/**
 * Runs a KPiR read. wFirma answers a company on full accounting (no KPiR) with an API error: that is
 * "no data", not an outage, and it is remembered so the next answer costs no counted wFirma call.
 * Network and limit errors still throw.
 */
export async function readKpir<T>(
  cache: KpirNoneCache | undefined, userId: string, year: number, empty: T, read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (e) {
    if (!(e instanceof WFirmaError) || e.code !== 'WFIRMA_API_ERROR') throw e;
    await cache?.cacheData(userId, 'financial', key(year), { none: true });
    return empty;
  }
}
