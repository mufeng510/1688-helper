import { describe, it, expect, beforeEach } from 'vitest';
import { deleteDB, openDB } from 'idb';
import {
  DB_NAME, DB_VERSION, getDB, resetDBForTests,
  giftBatchPut, giftBatchGet, giftBatchesList, giftItemPutMany, giftItemsList,
  giftItemDelete, giftBatchDelete, imageSearchGet, imageSearchReplace,
  collectProgressPut, collectProgressGet, collectProgressDelete, exportBackup,
} from '../src/common/db';
import type {
  SkuProduct, GiftBatch, GiftItem, ImageSearchResult, CollectProgress,
} from '../src/common/types';

const now = Date.now();

const batch = (id: string, taskId: string): GiftBatch => ({
  id, taskId, startedAt: now, region: '浙江', regionLevel: 'province',
  candidateCount: 3, verifiedCount: 3, qualifiedCount: 1, endReason: 'results_exhausted',
});
const item = (id: string, batchId: string, offerId: string): GiftItem => ({
  id, batchId, offerId, title: '礼品', unitPrice: 1, shippingFee: 2, totalCost: 3,
  shipRegion: '浙江省金华市', moq: 1, url: `https://detail.1688.com/offer/${offerId}.html`,
  searchRegion: '浙江', collectedAt: now,
});

describe('v1 → v2 数据库迁移（不得破坏既有数据）', () => {
  beforeEach(async () => {
    // 先关闭 getDB 缓存的连接，否则 deleteDB 会一直等待连接释放而超时
    (await getDB()).close();
    resetDBForTests();
    await deleteDB(DB_NAME);
  });

  it('升级后保留 v1 的 SKU 数据，并新增搜集相关 store', async () => {
    const v1 = await openDB(DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore('meta', { keyPath: 'key' });
        db.createObjectStore('skuProducts', { keyPath: 'id' });
        db.createObjectStore('tasks', { keyPath: 'id' });
      },
    });
    const old: SkuProduct = {
      id: 'p1', offerId: '123', url: 'u', title: '旧商品', status: 'active',
      autoPaused: false, baselineEstablished: true, consecutiveFailures: 0,
      createdAt: now, updatedAt: now,
    };
    await v1.put('skuProducts', old);
    v1.close();

    const db = await getDB();
    expect(db.version).toBe(DB_VERSION);
    expect(db.objectStoreNames.contains('skuProducts')).toBe(true);
    for (const name of ['giftBatches', 'giftItems', 'imageSearch', 'collectProgress']) {
      expect(db.objectStoreNames.contains(name)).toBe(true);
    }
    expect(await db.get('skuProducts', 'p1')).toEqual(old);
  });
});

describe('搜集数据 CRUD', () => {
  beforeEach(async () => {
    // 先关闭 getDB 缓存的连接，否则 deleteDB 会一直等待连接释放而超时
    (await getDB()).close();
    resetDBForTests();
    await deleteDB(DB_NAME);
  });

  it('礼品批次与商品：保存、列表、删除单条、整批级联删除', async () => {
    await giftBatchPut(batch('b1', 't1'));
    await giftItemPutMany([item('i1', 'b1', '101'), item('i2', 'b1', '102')]);
    expect(await giftBatchGet('b1')).toEqual(batch('b1', 't1'));
    expect((await giftBatchesList()).map((b) => b.id)).toEqual(['b1']);
    expect((await giftBatchesList('广东')).length).toBe(0);
    expect((await giftItemsList('b1')).length).toBe(2);

    await giftItemDelete('i1');
    expect((await giftItemsList('b1')).map((i) => i.offerId)).toEqual(['102']);

    await collectProgressPut({ taskId: 't1', kind: 'gift', stage: 'verifying', checkpointAt: now });
    await giftBatchDelete('b1', 't1');
    expect(await giftBatchGet('b1')).toBeUndefined();
    expect((await giftItemsList('b1')).length).toBe(0);
    expect(await collectProgressGet('t1')).toBeUndefined();
  });

  it('图片搜索结果只保留最新一条，替换是原子的覆盖', async () => {
    const mk = (n: number): ImageSearchResult => ({
      key: 'latest', taskId: `t${n}`, startedAt: now, endReason: 'target_reached',
      onePieceDispatch: true, items: [],
    });
    expect(await imageSearchGet()).toBeUndefined();
    await imageSearchReplace(mk(1));
    await imageSearchReplace(mk(2));
    const latest = await imageSearchGet();
    expect(latest?.taskId).toBe('t2');
    const db = await getDB();
    expect(await db.count('imageSearch')).toBe(1);
  });

  it('备份导出包含新增 store，且迁移数据不丢失', async () => {
    await giftBatchPut(batch('b2', 't2'));
    await imageSearchReplace({ key: 'latest', taskId: 't2', startedAt: now, endReason: 'stopped', onePieceDispatch: false, items: [] });
    const backup = await exportBackup({});
    expect(backup.stores['giftBatches']?.length).toBe(1);
    expect(backup.stores['imageSearch']?.length).toBe(1);
    expect(backup.version).toBe(DB_VERSION);
  });
});
