import { describe, expect, it } from 'vitest';
import { buildZip, crc32 } from '@/modules/downloadImages/zip';

describe('ZIP 打包（STORE）', () => {
  it('CRC32 标准向量', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('生成的 ZIP 可被解析：中文名、条目顺序、字节内容与 CRC 一致', () => {
    const encoder = new TextEncoder();
    const entries = [
      { name: '主图01.JPG', data: encoder.encode('main-image-bytes') },
      { name: '详情图01.PNG', data: encoder.encode('detail-image-bytes') },
      { name: 'SKU图01.JPG', data: encoder.encode('sku-image-bytes') },
    ];
    const zip = buildZip(entries);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);

    // EOCD
    const eocd = zip.length - 22;
    expect(view.getUint32(eocd, true)).toBe(0x06054b50);
    expect(view.getUint16(eocd + 8, true)).toBe(entries.length);
    expect(view.getUint16(eocd + 10, true)).toBe(entries.length);
    const centralSize = view.getUint32(eocd + 12, true);
    const centralOffset = view.getUint32(eocd + 16, true);
    expect(centralOffset + centralSize).toBe(eocd);

    // 中央目录：逐条核对文件名、CRC、大小、local header 偏移
    let pos = centralOffset;
    for (const entry of entries) {
      expect(view.getUint32(pos, true)).toBe(0x02014b50);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const name = new TextDecoder().decode(zip.subarray(pos + 46, pos + 46 + nameLen));
      expect(name).toBe(entry.name);
      const size = view.getUint32(pos + 24, true);
      expect(size).toBe(entry.data.length);
      expect(view.getUint32(pos + 16, true)).toBe(crc32(entry.data));
      const localOffset = view.getUint32(pos + 42, true);
      expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      expect(new TextDecoder().decode(zip.subarray(dataStart, dataStart + size))).toBe(new TextDecoder().decode(entry.data));
      pos += 46 + nameLen + extraLen + commentLen;
    }
    expect(pos).toBe(eocd);
  });

  it('空清单仍产出合法空 ZIP', () => {
    const zip = buildZip([]);
    expect(zip.length).toBe(22);
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x06054b50);
    expect(view.getUint16(8, true)).toBe(0);
  });
});
