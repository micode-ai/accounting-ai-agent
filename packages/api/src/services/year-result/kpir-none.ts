import { WFirmaError } from '../wfirma/errors';
import type { WFirmaCacheService } from '../wfirma-cache.service';
import { logger } from '../../utils/logger';

export type KpirNoneCache = Pick<WFirmaCacheService, 'getCachedData' | 'cacheData'>;

/** Per wFirma company and year: a user who reconnects another company is asked again. */
const key = (companyId: string, year: number) => `kpir_none_${companyId}_${year}`;

/** True when wFirma already answered that this company keeps no KPiR for the year (full accounting). */
export async function knownNoKpir(
  cache: KpirNoneCache | undefined, userId: string, companyId: string | null, year: number,
): Promise<boolean> {
  if (!cache || !companyId) return false;
  return (await cache.getCachedData<{ none: boolean }>(userId, 'financial', key(companyId, year)))?.none === true;
}

/**
 * Runs a KPiR read. wFirma answers a company on full accounting (no KPiR) with an ERROR in the response
 * body (WFIRMA_API_ERROR, status 500 = "the body said ERROR"): that is "no data", not an outage, and it is
 * remembered (6 h, the financial cache TTL) so the next answer costs no counted wFirma call.
 * HTTP errors (404, 429, 402...), network and limit errors still throw: an outage is never remembered.
 */
export async function readKpir<T>(
  cache: KpirNoneCache | undefined, userId: string, companyId: string | null, year: number, empty: T, read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (e) {
    if (!(e instanceof WFirmaError) || e.code !== 'WFIRMA_API_ERROR' || e.statusCode !== 500) throw e;
    // wFirma's message is not personal data; it shows what "no KPiR" looks like in practice.
    logger.info('wFirma has no KPiR for this company and year', { userId, year, wfirmaMessage: e.message });
    if (cache && companyId) await cache.cacheData(userId, 'financial', key(companyId, year), { none: true });
    return empty;
  }
}
