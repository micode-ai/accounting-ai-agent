import { PushNotificationService } from '../push-notification.service';

jest.mock('../../../lib/prisma', () => ({ prisma: {}, default: {} }));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const VAPID_ENV = {
  VAPID_PUBLIC_KEY: 'pub-key',
  VAPID_PRIVATE_KEY: 'priv-key',
  VAPID_SUBJECT: 'mailto:test@example.com',
} as unknown as Record<string, string | undefined>;

const makeDb = (subs: any[] = []) => ({
  pushSubscription: {
    upsert: jest.fn().mockResolvedValue({}),
    deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    findMany: jest.fn().mockResolvedValue(subs),
    update: jest.fn().mockResolvedValue({}),
  },
});

const makeSender = () => ({
  setVapidDetails: jest.fn(),
  sendNotification: jest.fn().mockResolvedValue({ statusCode: 201 }),
});

const sub = (id: string) => ({
  id,
  userId: 'u1',
  endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
  p256dh: `p-${id}`,
  auth: `a-${id}`,
});

const build = (env: Record<string, string | undefined>, db: any, sender: any) =>
  new PushNotificationService({ env, sender: sender as any, prisma: db as any });

describe('PushNotificationService', () => {
  const payload = { title: 'T', body: 'B' };

  it('is disabled and does not send when VAPID env is missing', async () => {
    const db = makeDb([sub('1')]);
    const sender = makeSender();
    const svc = build({} as Record<string, string | undefined>, db, sender);
    expect(svc.isEnabled()).toBe(false);
    expect(svc.getPublicKey()).toBeNull();
    await expect(svc.sendToUser('u1', payload)).resolves.toEqual({ sent: 0, removed: 0 });
    expect(sender.sendNotification).not.toHaveBeenCalled();
    expect(sender.setVapidDetails).not.toHaveBeenCalled();
  });

  it('sends to every subscription of the user', async () => {
    const db = makeDb([sub('1'), sub('2')]);
    const sender = makeSender();
    const svc = build(VAPID_ENV, db, sender);
    expect(svc.isEnabled()).toBe(true);
    expect(svc.getPublicKey()).toBe('pub-key');
    expect(sender.setVapidDetails).toHaveBeenCalledWith('mailto:test@example.com', 'pub-key', 'priv-key');
    const res = await svc.sendToUser('u1', payload);
    expect(res).toEqual({ sent: 2, removed: 0 });
    expect(sender.sendNotification).toHaveBeenCalledTimes(2);
    expect(sender.sendNotification).toHaveBeenCalledWith(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: { p256dh: 'p-1', auth: 'a-1' } },
      JSON.stringify(payload),
      { TTL: 24 * 3600 }
    );
  });

  it('deletes subscription on 404 and 410 and keeps going', async () => {
    const db = makeDb([sub('1'), sub('2'), sub('3')]);
    const sender = makeSender();
    sender.sendNotification
      .mockRejectedValueOnce({ statusCode: 404 })
      .mockRejectedValueOnce({ statusCode: 410 })
      .mockResolvedValueOnce({ statusCode: 201 });
    const res = await build(VAPID_ENV, db, sender).sendToUser('u1', payload);
    expect(res).toEqual({ sent: 1, removed: 2 });
    expect(db.pushSubscription.deleteMany).toHaveBeenCalledTimes(2);
    expect(db.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: '1' } });
    expect(db.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: '2' } });
  });

  it('logs but keeps subscription on 500', async () => {
    const db = makeDb([sub('1')]);
    const sender = makeSender();
    sender.sendNotification.mockRejectedValueOnce({ statusCode: 500 });
    const res = await build(VAPID_ENV, db, sender).sendToUser('u1', payload);
    expect(res).toEqual({ sent: 0, removed: 0 });
    expect(db.pushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('updates lastUsedAt on success', async () => {
    const db = makeDb([sub('1')]);
    await build(VAPID_ENV, db, makeSender()).sendToUser('u1', payload);
    expect(db.pushSubscription.update).toHaveBeenCalledWith({
      where: { id: '1' },
      data: { lastUsedAt: expect.any(Date) },
    });
  });

  it('subscribe upserts by endpoint and reassigns userId', async () => {
    const db = makeDb();
    await build(VAPID_ENV, db, makeSender()).subscribe('u2', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/x',
      keys: { p256dh: 'p', auth: 'a' },
      userAgent: 'UA',
    });
    expect(db.pushSubscription.upsert).toHaveBeenCalledWith({
      where: { endpoint: 'https://fcm.googleapis.com/fcm/send/x' },
      create: { userId: 'u2', endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: 'p', auth: 'a', userAgent: 'UA' },
      update: { userId: 'u2', p256dh: 'p', auth: 'a', userAgent: 'UA' },
    });
  });

  it('subscribe refuses an endpoint outside the push-service allow-list (defence in depth)', async () => {
    const db = makeDb();
    await expect(
      build(VAPID_ENV, db, makeSender()).subscribe('u1', {
        endpoint: 'https://169.254.169.254/latest/meta-data',
        keys: { p256dh: 'p', auth: 'a' },
      })
    ).rejects.toThrow('not allowed');
    expect(db.pushSubscription.upsert).not.toHaveBeenCalled();
  });

  it("unsubscribe does not delete another user's endpoint", async () => {
    const db = makeDb();
    await build(VAPID_ENV, db, makeSender()).unsubscribe('u1', 'https://fcm.googleapis.com/fcm/send/x');
    expect(db.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', userId: 'u1' },
    });
  });
});
