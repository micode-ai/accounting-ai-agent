import { logger } from '../../utils/logger';
import type { RedisLike } from '../../lib/redis';
import type { PlayAltBillingService } from './play-alt-billing.service';

export const REPORT_INTERVAL_MS = 10 * 60 * 1000;
/** Shorter than the interval, so a crashed holder never blocks more than one tick. */
const TICK_LOCK_TTL_MS = 9 * 60 * 1000;
const TICK_LOCK_KEY = 'play-alt:job:tick';

/** Every 10 minutes: report to Google the external transactions the webhooks could not report right away. */
export class PlayAltBillingJob {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly service: Pick<PlayAltBillingService, 'reportPending'>,
    private readonly redis: Pick<RedisLike, 'setNxPx'>
  ) {}

  start(): void {
    const run = (): void => {
      this.tick().catch((err) => logger.error('[PlayAltBilling] Report job tick failed', { error: (err as Error)?.message }));
    };
    run();
    this.timer = setInterval(run, REPORT_INTERVAL_MS);
    logger.info('[PlayAltBilling] Report job started');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // One API instance at a time. Not released on purpose: the TTL (< interval) spaces ticks.
      if (!(await this.redis.setNxPx(TICK_LOCK_KEY, '1', TICK_LOCK_TTL_MS))) return;
      await this.service.reportPending();
    } finally {
      this.running = false;
    }
  }
}
