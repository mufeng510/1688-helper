import { describe, expect, it } from 'vitest';
import {
  MAX_IMAGE_BYTES, buildDownloadItems, compressionSteps, countDroppedUrls, dedupeUrls, extOf,
  needsCompression, parseDetailImages, safeSegment, toHighResUrl, zipNameOf,
} from '@/modules/downloadImages/pure';

describe('toHighResUrl：高清原图归一化', () => {
  it('去掉 alicdn 预览尺寸后缀，保留原图', () => {
    const base = 'https://cbu01.alicdn.com/img/ibank/O1CN01WTOw1P1hxbbxwaiHF_!!2218798724344-0-cib';
    expect(toHighResUrl(`${base}.220x220.jpg`)).toBe(`${base}.jpg`);
    expect(toHighResUrl(`${base}.310x310.jpg`)).toBe(`${base}.jpg`);
    expect(toHighResUrl(`${base}.search.jpg`)).toBe(`${base}.jpg`);
    expect(toHighResUrl(`${base}.summ.jpg`)).toBe(`${base}.jpg`);
    expect(toHighResUrl(`${base}_60x60q90.jpg`)).toBe(`${base}.jpg`);
    expect(toHighResUrl(`${base}.jpg`)).toBe(`${base}.jpg`);
  });

  it('协议相对 / 相对路径 / http 都规范为 https 原图', () => {
    expect(toHighResUrl('//cbu01.alicdn.com/img/ibank/a.jpg'))
      .toBe('https://cbu01.alicdn.com/img/ibank/a.jpg');
    expect(toHighResUrl('img/ibank/a.jpg'))
      .toBe('https://cbu01.alicdn.com/img/ibank/a.jpg');
    expect(toHighResUrl('http://cbu01.alicdn.com/img/ibank/a.jpg'))
      .toBe('https://cbu01.alicdn.com/img/ibank/a.jpg');
  });

  it('解码 &amp; 并剔除非法 URL', () => {
    expect(toHighResUrl('https://img.alicdn.com/a.jpg?x=1&amp;y=2'))
      .toBe('https://img.alicdn.com/a.jpg?x=1&y=2');
    expect(toHighResUrl('https://evil.example.com/a.jpg')).toBeNull();
    expect(toHighResUrl('https://cbu01.alicdn.com/a.webp?x=1')).toContain('a.webp?x=1');
    expect(toHighResUrl('https://cbu01.alicdn.com/page.html')).toBeNull();
    expect(toHighResUrl('   ')).toBeNull();
  });

  it('不改写合法原图名（宽的 small/thumb token 保留）', () => {
    expect(toHighResUrl('https://cbu01.alicdn.com/img/product-small.jpg'))
      .toBe('https://cbu01.alicdn.com/img/product-small.jpg');
    expect(toHighResUrl('https://cbu01.alicdn.com/img/a-800x800.jpg'))
      .toBe('https://cbu01.alicdn.com/img/a-800x800.jpg');
  });
});

describe('parseDetailImages：详情描述接口解析', () => {
  it('从 var offer_details JSON 的 content 提取高清详情图', () => {
    const text = 'var offer_details={"content":"<div><img src=\\"https://cbu01.alicdn.com/img/ibank/A.jpg\\" /><img class=\\"x\\" src=\\"https://cbu01.alicdn.com/img/ibank/B.220x220.jpg\\"></div>"};';
    expect(parseDetailImages(text)).toEqual([
      'https://cbu01.alicdn.com/img/ibank/A.jpg',
      'https://cbu01.alicdn.com/img/ibank/B.jpg',
    ]);
  });

  it('优先懒加载属性并过滤 1x1 占位图', () => {
    const html = '<img src="https://cbu01.alicdn.com/img/ibank/1x1.gif" data-src="https://cbu01.alicdn.com/img/ibank/real.jpg" />'
      + '<img data-lazy-src="https://cbu01.alicdn.com/img/ibank/lazy.jpg" />';
    expect(parseDetailImages(html)).toEqual([
      'https://cbu01.alicdn.com/img/ibank/real.jpg',
      'https://cbu01.alicdn.com/img/ibank/lazy.jpg',
    ]);
  });

  it('JSON 中字符串含 } 不提前截断；非法 JSON 退回原文扫描', () => {
    const text = 'var offer_details={"content":"<img src=\\"https://cbu01.alicdn.com/img/ibank/C.jpg\\"> { oops }"};';
    expect(parseDetailImages(text)).toContain('https://cbu01.alicdn.com/img/ibank/C.jpg');
    expect(parseDetailImages('<img src="https://cbu01.alicdn.com/img/ibank/D.jpg">')).toEqual([
      'https://cbu01.alicdn.com/img/ibank/D.jpg',
    ]);
    expect(parseDetailImages('')).toEqual([]);
  });
});

describe('buildDownloadItems：ZIP 条目清单', () => {
  it('三类命名 图片类型+序号+大写扩展名，保序去重', () => {
    const items = buildDownloadItems({
      offerId: '10993168333668',
      main: [
        '//cbu01.alicdn.com/img/ibank/m1.220x220.jpg',
        'https://cbu01.alicdn.com/img/ibank/m1.jpg',
        'https://cbu01.alicdn.com/img/ibank/m2.png',
      ],
      sku: ['img/ibank/s1.jpg', 'https://cbu01.alicdn.com/img/ibank/s1.jpg'],
      detailText: 'var offer_details={"content":"<img src=\\"https://cbu01.alicdn.com/img/ibank/d1.jpg\\">"};',
    });
    expect(items.map((i) => i.name)).toEqual([
      '主图01.JPG',
      '主图02.PNG',
      '详情图01.JPG',
      'SKU图01.JPG',
    ]);
    expect(items.map((i) => i.index)).toEqual([1, 2, 1, 1]);
    expect(items.map((i) => i.category)).toEqual(['main', 'main', 'detail', 'sku']);
    expect(items.every((i) => i.url.startsWith('https://'))).toBe(true);
  });

  it('空输入返回空清单；ZIP 文件名用合法 offerId，非法则 unknown', () => {
    expect(buildDownloadItems({ offerId: '../bad' })).toEqual([]);
    expect(zipNameOf({ offerId: '10993168333668' })).toBe('1688-10993168333668-铺货资料.zip');
    expect(zipNameOf({ offerId: 'abc' })).toBe('1688-unknown-铺货资料.zip');
  });
});

describe('体积压缩规则', () => {
  it('主图/SKU 严格 >3MiB 才压缩，详情图永不压缩', () => {
    expect(needsCompression(MAX_IMAGE_BYTES, 'main')).toBe(false);
    expect(needsCompression(MAX_IMAGE_BYTES + 1, 'main')).toBe(true);
    expect(needsCompression(MAX_IMAGE_BYTES + 1, 'sku')).toBe(true);
    expect(needsCompression(MAX_IMAGE_BYTES * 5, 'detail')).toBe(false);
  });

  it('压缩先保分辨率降质量，再逐步降尺寸', () => {
    const steps = compressionSteps();
    expect(steps[0]).toEqual({ scale: 1, quality: 0.92 });
    expect(steps.filter((s) => s.scale === 1).length).toBeGreaterThan(3);
    expect(steps.some((s) => s.scale < 1)).toBe(true);
    const last = steps[steps.length - 1]!;
    expect(last.quality).toBeLessThan(0.92);
    expect(last.scale).toBeLessThan(1);
  });
});

describe('小工具', () => {
  it('保序去重与扩展名提取', () => {
    expect(dedupeUrls(['a', 'b', 'a', 'c'])).toEqual(['a', 'b', 'c']);
    expect(extOf('https://cbu01.alicdn.com/a.jpeg')).toBe('.JPG');
    expect(extOf('https://cbu01.alicdn.com/a.webp?x=1')).toBe('.WEBP');
    expect(extOf('https://cbu01.alicdn.com/a')).toBe('.JPG');
  });

  it('路径段清洗', () => {
    expect(safeSegment('../bad\\name', 'fallback')).toBe('..badname');
    expect(safeSegment('   ', 'fallback')).toBe('fallback');
  });

  it('统计被丢弃的非法图片 URL', () => {
    expect(countDroppedUrls({
      main: ['https://cbu01.alicdn.com/a.jpg', 'https://evil.example.com/a.jpg', '  '],
      sku: ['https://img.alicdn.com/b.png'],
    })).toBe(1);
  });
});
