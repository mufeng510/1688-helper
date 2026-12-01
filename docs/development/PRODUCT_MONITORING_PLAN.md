# 设计开发计划：SKU 监控 → 商品监控（SKU + 一件代发承诺发货时间）

日期：2026-12-01
状态：**MVP 实施中 / 已实施核心增量**（2026-12-01）
范围：把现有模块 B「SKU 监控」改造成「**商品监控**」；保留全部现有 SKU 功能；新增**一件代发商家承诺发货时间**监控。
研究依据：`docs/SHIPPING_TIMELINESS.md`（尤其 §0 聚焦范围）、`docs/1688_PAGES.md`、`docs/TECH_RESEARCH.md`、`docs/PLAN.md`、`taskbook.md`、`Agent.md`。

---

## 0. 需求定义

### 0.1 目标

将当前「SKU 监控」升级为「商品监控」，一个商品监控项同时包含：

1. **商品级信息**：offerId、标题、链接、图片、公司、状态、扫描结果、通知规则。
2. **SKU 级监控（保留）**：SKU 新增/删除/规格变化/售罄/补货/低库存/价格变化；普通库存增减不记录不通知；完整性校验；首次扫描只建基准。
3. **商品级发货时效监控（新增）**：重点是**一件代发商家承诺发货时间**；监控 `承诺发货时间` raw text + 可可靠解析数值 + 发货保障变化；**不监控/推断实际发货是否准时**，除非后续单独做订单级模块。

### 0.2 非目标

- 不自动下单、不自动理赔、不提交任何表单、不绕过验证码/登录/风控。
- 不重放 1688 mtop 签名；不接 1688 开放平台作为唯一数据源。
- 不把「一件起批」当「一件代发」；不把「密文代发平台图标」当发货时间；不把「预计送达」当「承诺发货时间」；不把「24h/48h揽收率」当发货准时率。
- 不把未知当 0；不把 `hideDeliveryTime` / 缺字段 / 无法解析当「变差」。
- 不删除现有 SKU 监控能力；不要求立即重命名 IndexedDB store。
- 不保存订单号、手机号、完整地址、Cookie/Token 等隐私/凭证。

### 0.3 关键术语

| 术语 | 定义 |
|---|---|
| 商品监控 | 一个 offer 的商品级 + SKU 级 + 发货时效监控容器 |
| 一件代发 | 页面 `一件代发` / `代发下单` / `密文代发` / `consign`；原生 `offerTags=1988226`；**不等于 MOQ=1** |
| MOQ=1 / 一件起批 | `beginNum=1` / `startAmount=1` / 页面“1件起批”；**不等于一件代发** |
| 承诺发货时间 | `shippingServices.fields.deliveryLimitText` / `deliveryLimitTimeModel.limitTimeDesc` / `freightInfo.logisticsText` 等 raw text + 可可靠解析数值 |
| 未知 | `null` / `unknown`；不当 0；不产生 known→known 变化 |
| 实际发货时效 | 订单级 actual shipping/pickup time；**本计划第一阶段不做** |

---

## 1. 现状基线（已读源码）

### 1.1 可复用现有模块 B

- `src/pages/inject/sku-collector.ts`：后台标签注入；风控只认可见拦截；返回 `scriptText` + 商品基本信息。
- `src/modules/sku/skuModel.ts`：`parseSkuModelFromScript` + `extractBalancedObject` + `normalizeSkuModel`。
- `src/modules/sku/monitor.ts`：`scanSkuProduct`；后台标签 → 完整性 → 快照 → diff → 通知；连续失败自动暂停；登录/风控处理。
- `src/modules/sku/compare.ts`：`compareSnapshots`；SKU 匹配 skuId → specId → attrs；`CHANGE_TYPE_LABEL`。
- `src/modules/sku/completeness.ts`：`validateScan`；SKU 不完整不覆盖基准。
- `src/modules/sku/notifyRules.ts`：全局 + 每商品覆盖；`CHANGE_NOTIFY_KEY`；`filterNotifiableChanges`。
- `src/modules/sku/summary.ts`：通知正文逐条明细。
- `src/modules/sku/products.ts` / `actions.ts`：添加/暂停/恢复/删除/扫描/通知覆盖。
- `src/common/db.ts`：`DB_VERSION=2`；`skuProducts` / `skuSnapshots` / `skuChanges`；备份/恢复。
- `src/common/settings.ts`：`SETTINGS_SCHEMA_VERSION=3`；`skuNotify` 迁移。
- `src/common/types.ts`：`SkuProduct` / `SkuSnapshot` / `SkuChange` / `SkuNotifySettings` / `SkuChangeType` / `AppSettings`。
- `src/background/scheduler.ts` / `src/background/tab-runner.ts`：`sku.scan`；单 tick 最多 1 个标签任务；持久任务；SW 恢复。
- `src/pages/manage/views/sku.ts`：SKU 监控管理页；通知规则；详情/历史。
- `src/pages/popup`：添加监控。
- `src/pages/manage/views/settings.ts`：SKU 通知规则。
- `src/modules/collect/pure.ts`：`parsePickup48h` / `parseFreight` / `parseMoq`；一件代发 `offerTags=1988226` 已在模块 E 使用。
- `src/pages/inject/collect-gift-detail.ts`：`pickup48hText`；`consign-header-list`；发货地；运费；1件价格。
- `src/common/notify.ts`：桌面 + Webhook + 防重。

### 1.2 当前缺口

- `sku-collector.ts` 不提取 `shippingServices` / `consign`。
- `SkuSnapshot` 只保存 `skus`。
- `compareSnapshots` 只比较 SKU。
- `SkuNotifySettings` 无 shipping/one-piece 规则；`SkuChangeType` 无 shipping type；`CHANGE_NOTIFY_KEY` 无 shipping key。
- UI 文案仍是「SKU 监控」，详情只显示 SKU。
- `SkuProduct` 名称/类型仍是 SKU-centric，但数据上可增量扩展。

### 1.3 设计原则

1. **增量改造，不大爆炸重命名**：先用户可见改名为“商品监控”；代码类型可兼容别名；DB store 暂不改名。
2. **SKU 与 shipping 独立判定**：SKU 不完整 → 原 invalid；shipping 缺失 → shipping unknown，不让 SKU 快照 invalid；shipping 变化不影响 SKU diff。
3. **raw + normalized 分开**：raw text 必须保留；数值只在可靠解析时给；未知 `null`。
4. **一件代发与发货时间分开**：`isOnePieceDropshipping` 和 `promiseRawText` 两个字段。
5. **known→known 才通知**：`known → unknown` / `unknown → known` 单独记录，不当 worsened。
6. **风控/登录不产生业务变化**：失败快照 invalid；不覆盖基准；不产生 shipping change。
7. **向后兼容**：旧 `SkuProduct` / `SkuSnapshot` / `SkuChange` 无新字段可读；旧通知规则补默认；旧 `sku.scan` 保留。
8. **不泄露隐私/凭证**；不自动触发真实交易或理赔。

---

## 2. 目标架构

```
ProductMonitor（商品监控，增量升级模块 B）
│
├─ Collector: src/pages/inject/product-collector.ts（可先保留 sku-collector.ts 并扩展）
│   ├─ 风控/登录识别（可见拦截才判风控）
│   ├─ scriptText（同一内联脚本含 skuModel + shippingServices + consign + orderParamModel）
│   ├─ DOM fallback: #shippingServices / td.item-title / consign-header-list
│   └─ 不执行页面脚本、不提交表单
│
├─ Pure Parsing: src/modules/product/（或先放 src/modules/sku/）
│   ├─ parseSkuModelFromScript（复用）
│   ├─ parseShippingServicesFromScript（新增）
│   ├─ normalizeOnePieceShippingPromise（新增）
│   ├─ parseOnePieceDropshipping（新增）
│   └─ raw + null；不臆造数值
│
├─ Completeness
│   ├─ SKU: validateScan（复用）
│   └─ Shipping: independent shippingStatus=known/unknown/hidden; 不 invalidate SKU
│
├─ Snapshot: ProductSnapshot
│   ├─ product-level meta
│   ├─ skus: SkuEntry[]（复用）
│   └─ shipping?: OnePieceShippingPromise
│
├─ Diff
│   ├─ compareSnapshots（SKU，复用）
│   └─ compareOnePieceShippingPromise（新增纯函数）
│
├─ Change Model: ProductChange
│   ├─ SkuChangeType（保留）
│   └─ ShippingChangeType（新增；skuKey 可为 product-level key）
│
├─ Notification
│   ├─ ProductNotifySettings = SkuNotifySettings + shipping rules
│   ├─ CHANGE_NOTIFY_KEY 扩展
│   ├─ 每商品每轮一条汇总 + dedupe（复用）
│   └─ 桌面 + Webhook（复用）
│
└─ Persistence: IndexedDB（增量）
    ├─ skuProducts（暂保留 store 名；语义 Product）
    ├─ skuSnapshots（暂保留；新增 shipping 字段）
    ├─ skuChanges（暂保留；新增 shipping type/key）
    ├─ notifiedChanges（复用）
    └─ 备份/恢复（向后兼容）
```

---

## 3. 数据模型设计

### 3.1 商品级

保留 `SkuProduct` 作为兼容名，新增别名 `Product = SkuProduct`。字段保留：`id/offerId/url/title/image/company/status/autoPaused/baselineEstablished/consecutiveFailures/lastError/lastScanAt/lastSuccessAt/createdAt/updatedAt`。新增可选：

```ts
monitoringScope?: {
  sku: boolean;                    // 默认 true
  shippingTimeliness: boolean;     // 默认 true；可单独关闭
  onePieceDropshippingOnly?: boolean; // 默认 false；用户已确认所有商品都提醒 shipping
};
lastShippingPromiseSummary?: string; // 缓存展示，非真相源
```

### 3.2 商品快照

```ts
interface ProductSnapshot extends SkuSnapshot {   // 兼容 SkuSnapshot
  id: string;
  productId: string;
  offerId: string;
  scannedAt: number;
  valid: boolean;                  // SKU 完整性；保留原语义
  skus: SkuEntry[];
  error?: string;

  // 新增；旧快照缺失 => unknown
  shipping?: OnePieceShippingPromise;
  shippingStatus?: 'known' | 'unknown' | 'hidden' | 'not_one_piece' | 'not_collected';
}
```

### 3.3 一件代发承诺发货时间

```ts
interface OnePieceShippingPromise {
  // 一件代发判定（与发货时间分开）
  isOnePieceDropshipping: boolean | null;      // null=unknown
  moqOne: boolean | null;                      // 1件起批；不等于一件代发
  consignPlatforms?: string[];                 // 淘宝(菜鸟)/拼多多/小红书/抖音/快手等

  // 承诺发货时间
  promiseRawText?: string;                     // raw text；不可改写
  promiseHours?: number | null;                // 24/48/72/agreeDeliveryHours；不可靠则 null
  promiseDays?: number | null;                 // limitTimeDay/freightInfo.deliveryLimit/delivery_days；分开保存
  promiseUnit?: 'hour' | 'day' | 'unknown';    // 不要混单位
  promiseType?: 'stock' | 'presale' | 'custom' | 'unknown'; // 现货/预售/定制；未知不当 stock
  hideDeliveryTime?: boolean | null;
  isShowLogistics?: boolean | null;
  limitTimeDesc?: string;

  // 保障服务（与 promiseHours/promiseDays 分开）
  lateShipProtection?: LateShipProtection[];

  // 地址相关预估；不是承诺发货时间
  deliveryEstimateRawText?: string;            // 预计X天送达/后天送达；unknown 不当 0
  location?: string;                           // 仅地区，不存完整个人地址

  // 证据
  sources?: Array<{ path: string; raw?: string; value?: unknown }>;
  sourcePath?: string;
  capturedAt: number;
}

interface LateShipProtection {
  serviceCode?: string;                        // ssbxsfh/swtfh/yxwfbp/ybp/essxsfh...
  serviceName?: string;                        // 晚发必赔/严选晚发必赔/48小时发货...
  agreeDeliveryHours?: number | null;
  deliveryDays?: string | null;                // 原样保存 "2"/"15"
  selectedStartQuantity?: number | null;
  selected?: boolean | null;
  raw?: unknown;
}
```

### 3.4 字段映射（来自真实页面 + 研究）

| 目标字段 | 来源 | 备注 |
|---|---|---|
| `isOnePieceDropshipping` | `一件代发` / `代发下单` / `密文代发` / `consign` / `offerTags=1988226` | 未知 null；不用 MOQ=1 代替 |
| `moqOne` | `orderParamModel.orderParam.beginNum=1` / `shippingServices.startAmount=1` / “1件起批” | 只表示可买一件 |
| `promiseRawText` | `shippingServices.fields.deliveryLimitText` | 优先 |
| `promiseRawText` | `deliveryLimitTimeModel.limitTimeDesc` | fallback |
| `promiseRawText` | `freightInfo.logisticsText` | fallback |
| `promiseDays` | `deliveryLimitTimeModel.limitTimeDay` | 来源保留 |
| `promiseDays` | `freightInfo.deliveryLimit` | 来源保留；不覆盖 `limitTimeDay` |
| `promiseDays` | `delivery_days` | 字符串保留；归一时只在可靠数字时转数值 |
| `promiseHours` | `agreeDeliveryHours` / `selectedPtsOfferTagModel.agreeDeliveryHours` | 保障服务值；不等同 `limitTimeDay` |
| `hideDeliveryTime` | `shippingServices.fields.hideDeliveryTime` | true => 未展示/未知 |
| `isShowLogistics` | `shippingServices.fields.isShowLogistics` | 缺失未知 |
| `location` | `shippingServices.location` / `freightInfo.location` / DOM `span.location` | 仅地区 |
| `deliveryEstimateRawText` | `#shippingServices` `预计X天送达/后天送达` | 地址相关；不是 promise |
| `consignPlatforms` | `ul.consign-header-list img[alt]` | 代发平台；不是发货时间 |
| `expectSendHour` | `deliveryLimitTimeModel.expectSendHour` | **语义待验证；MVP 只存 raw/不告警** |

### 3.5 变化类型

保留所有 SKU 类型：`SKU_ADDED/SKU_REMOVED/SPEC_CHANGED/STOCK_OUT/STOCK_RESTORED/STOCK_LOW/PRICE_CHANGED`。新增 `ProductChangeType`：

```ts
type ShippingChangeType =
  | 'ONE_PIECE_DROPSHIPPING_CHANGED'
  | 'ONE_PIECE_DROPSHIPPING_UNKNOWN_CHANGED'
  | 'SHIPPING_PROMISE_CHANGED'                 // raw text before→after
  | 'SHIPPING_PROMISE_ADDED'
  | 'SHIPPING_PROMISE_REMOVED'
  | 'SHIPPING_PROMISE_HOURS_CHANGED'           // known→known 同单位
  | 'SHIPPING_PROMISE_DAYS_CHANGED'            // known→known 同单位
  | 'SHIPPING_TIME_HIDDEN_CHANGED'
  | 'LATE_SHIP_PROTECTION_CHANGED'
  | 'SHIPPING_LOCATION_CHANGED'
  // phase 2 optional:
  | 'DELIVERY_ESTIMATE_CHANGED'
  | 'PICKUP24H_CHANGED'
  | 'PICKUP48H_CHANGED';
```

MVP 建议只启用 `SHIPPING_PROMISE_CHANGED` + `ONE_PIECE_DROPSHIPPING_CHANGED` + `LATE_SHIP_PROTECTION_CHANGED`。`WORSENED/IMPROVED` 暂不做，除非已验证同单位可比；`unknown` 不当 worsened。`CHANGE_TYPE_LABEL`、`summarizeChanges`、`CHANGE_NOTIFY_KEY` 必须同步。

### 3.6 通知规则

```ts
interface ProductNotifySettings extends SkuNotifySettings {   // 兼容 SkuNotifySettings
  // shipping
  shippingTimeliness: boolean;             // 默认先 false 或 true 但只记录？建议默认 true 记录，通知可配置
  onePieceDropshippingChanged: boolean;    // 默认 false/true 待产品决定
  lateShipProtectionChanged: boolean;
  shippingUnknownChanged: boolean;         // 用户已确认记录并通知 known↔unknown；不当 worsened；规则可配置
  deliveryEstimateChanged: boolean;        // phase 2；默认 false
  pickupRateChanged: boolean;              // phase 2；默认 false
}
```

保留 `SkuNotifySettings` 原有 8 个 SKU key。新增 key 必须加入 `CHANGE_NOTIFY_KEY`。全局 `AppSettings.skuNotify` 可保留名，或新增 `productNotify` alias；推荐先保留 `skuNotify` 存储 key，语义扩展，减少迁移。

### 3.7 持久化与迁移

- 不改 DB store 名：`skuProducts` / `skuSnapshots` / `skuChanges`。
- 新增字段均 optional；旧数据读时补 `shippingStatus='not_collected'` / `isOnePieceDropshipping=null`。
- `DB_VERSION`：若不新增 store/index，可不升；若加 `productId_...` 索引或新 store，`DB_VERSION 2 → 3`，`upgrade` 只新增，不破坏 v1/v2。
- `SETTINGS_SCHEMA_VERSION 3 → 4`；`migrate` 补 shipping defaults；删除死键时保守。
- 备份 `BackupFile` / `exportAll` / `importAll` 不需要新 store；只需兼容新字段；测试导出→导入→恢复。
- `TaskType` 保留 `sku.scan`；可新增 `product.scan` alias 但不强制；消息 `sku.scanNow` 保留兼容。

---

## 4. 采集与解析设计

### 4.1 Collector 输出

在 `InjectedSkuScanResult` 基础上新增 optional raw：

```ts
shippingServicesRaw?: unknown;       // window.context.result.data.shippingServices
consignRaw?: unknown;                // consign component + DOM signal
orderParamModelRaw?: unknown;        // beginNum/startAmount
onePieceDropshippingSignals?: {
  offerTags1988226?: boolean | null;
  pageOnePieceText?: boolean;
  consignBlock?: boolean;
  consignPlatforms?: string[];
};
shippingDomRaw?: {
  shippingServicesText?: string;
  deliveryEstimateText?: string;
  pickup24hText?: string;
  pickup48hText?: string;
  consignHeaderListHtml?: string;    // 可选；不保存敏感
};
```

当前 `sku-collector.ts` 只返回 `scriptText`；**优先不改 injected 脚本，先在 SW 从 `scriptText` 解析 `shippingServices`**。DOM fallback 才需要扩展注入脚本。

### 4.2 解析优先级

1. 同一内联 `scriptText` 中 `"shippingServices"` + `"consign"` + `"orderParamModel"`。
2. `window.context` MAIN world 作为辅助验证/兜底；**不作为唯一来源**；CSP/内联不执行问题已知。
3. DOM `#shippingServices`、`td.item-title`、`ul.consign-header-list`。
4. 未知返回 `null`；不得猜测。

### 4.3 一件代发过滤

- `offerTags=1988226` 是原生一件代发筛选；**不等于逐商品字段**，必须详情页复核。
- `密文代发` / `consign` / `代发下单` 支持一件代发；`一件起批` 只支持 MOQ=1。
- `isOnePieceDropshipping=null` 时 `shippingStatus='not_one_piece'` 或 `'unknown'`；不产生 worsened；可记录 `ONE_PIECE_DROPSHIPPING_UNKNOWN_CHANGED`；shipping promise 通知不以 `isOnePieceDropshipping=true` 为唯一前提（用户已确认所有商品都提醒 shipping）。
- `shippingServices.startAmount=1` / `beginNum=1` 不能单独推断 `isOnePieceDropshipping=true`。

### 4.4 承诺发货时间解析

- raw text 必须保留；不得把 `尽快发货`、`现货`、`预售`、`找工厂` 解析成 0/24h。
- `hideDeliveryTime=true` => 未知/未展示。
- `limitTimeDay` / `freightInfo.deliveryLimit` / `delivery_days` / `agreeDeliveryHours` 分开保存，不互相覆盖。
- `agreeDeliveryHours` 是保障服务，不是 `promiseHours` 唯一来源。
- `expectSendHour` **暂不用于告警**，等待语义验证。
- 预售/定制 `promiseType` 单独标；`promiseDays=15` 不代表 15小时；`limitTimeDay=1` + `deliveryLimitText="承诺24小时发货"` 不合并。

### 4.5 完整性

- SKU 规则不变：`validateScan`；不完整不覆盖 SKU 基准。
- shipping 规则独立：`shippingStatus`；不完整/unknown 不 invalidate SKU；不覆盖旧 shipping known 基准；不产生 shipping removed/unknown-as-worsened。
- 风控/登录失效不产生业务变化。

---

## 5. Diff 语义

### 5.1 SKU（保留）

复用 `compareSnapshots`；不改变现有 SKU 匹配与通知；`prevValid` 只用 valid SKU snapshot。

### 5.2 Shipping

`compareOnePieceShippingPromise(prev, curr, ctx)` 纯函数：

- 首次有效扫描只建 baseline；不通知。
- `prev=null/unknown` + `curr=known` → `SHIPPING_PROMISE_ADDED` 或 known-unknown change；**不当 worsened**；用户已确认可记录并通知。
- `prev=known` + `curr=null/unknown/hideDeliveryTime=true` → `SHIPPING_PROMISE_REMOVED` / `SHIPPING_TIME_HIDDEN_CHANGED`；**不当 worsened**；用户已确认可记录并通知。
- known→known raw text change → `SHIPPING_PROMISE_CHANGED`。
- known→known `promiseHours` change → `SHIPPING_PROMISE_HOURS_CHANGED`。
- known→known `promiseDays` change → `SHIPPING_PROMISE_DAYS_CHANGED`。
- late ship protection service/agreeDeliveryHours/deliveryDays/selectedStartQuantity change → `LATE_SHIP_PROTECTION_CHANGED`。
- `isOnePieceDropshipping` true↔false/null → `ONE_PIECE_DROPSHIPPING_CHANGED` / unknown change；不影响 SKU diff。
- `deliveryEstimateRawText` / pickup / location changes → phase 2 独立 type，默认不通知。
- **不跨单位比较**：hour vs day；`limitTimeDay` vs `agreeDeliveryHours`；`selectedStartQuantity` vs promise。
- before/after 保留 raw + normalized + sourcePath；缺值 `—`。

### 5.3 通知

- 每商品每轮一条汇总；shipping + SKU 合并到同一 `product.changed` / `sku.changed` 通知（可保留 `sku.changed` 兼容）。
- `filterNotifiableChanges` 按规则过滤；历史照常写 `skuChanges` / `productChanges`（暂保留 `skuChanges` store）。
- `notifiedChangeMark` dedupe；重复扫描不重复通知。
- 桌面 + Webhook 共用规则；Webhook `credentials:'omit'`；不写 secrets。

---

## 6. UI 设计

### 6.1 用户可见改名

- 「SKU 监控」→「商品监控」。
- 「SKU 变化」→「商品变化」；但保留 SKU 子区块。
- 「SKU 通知规则」→「商品通知规则」；SKU 规则 + 发货时效规则。
- popup「添加监控」保留；页面标题改“添加商品监控”。
- 通知标题 `1688 商品 SKU 变化` → `1688 商品变化`；兼容历史 notificationLog。

### 6.2 商品列表

新增列/信息：

- 商品状态、最近扫描、SKU 数、连续失败、通知（保留）。
- **一件代发**：`一件代发` / `非一件代发` / `未知`；shipping 通知不以此为唯一前提（用户已确认所有商品都提醒 shipping）。
- **承诺发货时间**：raw text 或 `未知` / `未展示`。
- **晚发保障**：`48小时发货延必赔` / `晚发必赔` / 未知。
- 可选 `1件起批` 与 `一件代发` 分开显示，不混合。

### 6.3 商品详情

- 商品级卡片：offerId、标题、链接、公司、发货地、一件代发、承诺发货时间、raw evidence、last shipping change。
- **SKU 区块保留**：当前 SKU 表 + SKU 历史变化 + SKU 历史快照。
- **发货时效区块新增**：当前 `OnePieceShippingPromise`；历史 `SHIPPING_*` changes；raw + normalized + sourcePath；unknown 显示 `—`/`未知`，不显示 0。
- **通知规则**：保留 SKU 8 项；新增 shipping 项；默认策略需产品确认。

### 6.4 设置

- `skuScanIntervalMinutes` 可暂保留；UI 文案改“商品扫描间隔”。
- `desktopNotify.skuChanges` 保留 key；UI 改“商品变化”。
- `skuNotify` 保留 storage key；语义扩展。
- `SETTINGS_SCHEMA_VERSION` 迁移补 shipping defaults。

---

## 7. 分阶段开发计划

粒度：每个任务约 **30–90 分钟**；先基础、可回滚、可验证；风险大的前置 spike。负责人：`dev-lead` 协调；主 Agent 实施小步；`backend`/`frontend`/`tester` 作为复杂子任务可选；`reviewer` 审查；`tester` 必须实际执行验证。不为并行而并行。

### Phase 0 — 基线与 Spike（先做）

| ID | 任务 | 产出 | 依赖 | 验证 | 负责 | 预估 |
|---|---|---|---|---|---|---|
| P0-1 | 建立基线 | 记录 `git status`、`npm run typecheck`、`npm test`、`npm run build` 当前结果；确认不触碰用户未提交改动 | — | 命令真实执行；基线记录 | dev-lead | 45m |
| P0-2 | 真实字段 spike | 对 ≥3 个真实一件代发商品只读提取 `shippingServices` / `consign` / `orderParamModel` / `offerTags`；含 24h/48h/72h/预售/未知 | P0-1 | 保存脱敏 fixture；raw+unknown；不虚构 | researcher/backend | 60m |
| P0-3 | 语义确认 | `expectSendHour`、`handlingTime`、`selectedPtsOfferTagModel.selected`、`supportOnePieceRetail`、`offerTags=1988226` 边界 | P0-2 | 官方资料 + 真实页面交叉；未验证标记 | researcher | 45m |
| P0-4 | 命名/兼容性决策 | `SkuProduct→Product` 是否只做 alias；是否保留 `sku.scan`/`skuNotify`/store 名；默认 shipping notify | P0-1 | 短决策记录 ADR；无破坏现有 API | architect/dev-lead | 30m |

**Phase 0 DoD**：字段语义清楚；fixture 脱敏；基线绿；兼容策略明确；不做代码改动也可交付 research。

### Phase 1 — 类型 + 纯函数 + 测试（基础层）

| ID | 任务 | 产出 | 依赖 | 验证 | 负责 | 预估 |
|---|---|---|---|---|---|---|
| P1-1 | 扩展 types | `Product` alias；`ProductSnapshot`/`ProductChange`；`OnePieceShippingPromise`；`ShippingChangeType`；`ProductNotifySettings`；optional fields | P0-4 | `npm run typecheck`；旧数据类型兼容 | backend | 45m |
| P1-2 | `parseShippingServicesFromScript` | 从同一 `scriptText` 提取 `shippingServices`；复用 `extractBalancedObject`；不执行页面脚本 | P0-2 | 单测：有/无 shippingServices；JSON 异常；balanced braces | backend | 60m |
| P1-3 | `normalizeOnePieceShippingPromise` | raw + null；hours/days 分开；hideDeliveryTime；unknown；sourcePath | P1-2 | 单测样例 24h/48h/72h/15day/预售/尽快发货/空 | backend | 60m |
| P1-4 | `parseOnePieceDropshipping` | `isOnePieceDropshipping`；`moqOne` 分开；offerTags/consign/text 信号 | P0-2/P0-3 | 单测：一件代发 vs 一件起批 vs unknown | backend | 45m |
| P1-5 | `compareOnePieceShippingPromise` | known→known diff；known↔unknown；added/removed；hidden；protection；no worsened on unknown | P1-1/P1-3 | 纯函数单测；与 SKU diff 独立 | backend | 60m |
| P1-6 | 通知规则扩展 | `CHANGE_NOTIFY_KEY`；defaults；`filterNotifiableChanges`；`summarizeChanges`；labels | P1-5 | 旧规则补默认；新 type 过滤；正文 before→after | backend | 45m |
| P1-7 | fixtures + tests | 真实脱敏 `window.context` 片段；unknown；风控；空 | P0-2 | Vitest；不依赖真实浏览器 | tester | 45m |

**Phase 1 DoD**：typecheck + tests 绿；纯函数无 Chrome 依赖；未知不当 0/worsened；旧 SKU 测试不退化。

### Phase 2 — 采集 + 监控编排

| ID | 任务 | 产出 | 依赖 | 验证 | 负责 | 预估 |
|---|---|---|---|---|---|---|
| P2-1 | collector 输出扩展 | 在 `sku-collector.ts` 返回 `scriptText` 基础上 optional shipping raw；DOM fallback | P1-2 | 真实页面注入；不提交；风控不变 | backend | 60m |
| P2-2 | monitor 接入 shipping | `scanSkuProduct` → `scanProduct` 增量；SKU + shipping snapshot；独立 shippingStatus | P1-* / P2-1 | mock scan；SKU invalid 时 shipping 不误判；shipping missing 时 SKU 不 invalid | backend | 60m |
| P2-3 | 双 diff + 单次通知 | SKU + shipping changes 合并；每商品每轮一条；dedupe | P1-5/P1-6 | 重复扫描不重复；无变化不发；unknown 不 worsened | backend | 45m |
| P2-4 | 失败语义 | 登录/风控/empty/invalid 不产生 shipping change；不覆盖 known baseline | P2-2 | 风控 mock；登录 mock；失败不产出 | backend | 30m |
| P2-5 | 调度兼容 | `sku.scan` 保留；可加 `product.scan` alias；不破坏单标签闸门 | P2-2 | scheduler tests；SW recover | backend | 45m |

**Phase 2 DoD**：现有 SKU 行为不变；shipping 增量；一次扫描产出 SKU + shipping；失败不产生误报。

### Phase 3 — 持久化 + 设置迁移 + 备份

| ID | 任务 | 产出 | 依赖 | 验证 | 负责 | 预估 |
|---|---|---|---|---|---|---|
| P3-1 | DB 兼容 | 不改 store 名；新增 optional fields；决定 `DB_VERSION` 是否 +1 | P1-1/P2-* | `fake-indexeddb`；旧 v1/v2 数据打开不丢 | backend | 45m |
| P3-2 | settings migration | `SETTINGS_SCHEMA_VERSION 3→4`；补 shipping defaults；保留 `skuNotify` key | P1-6 | migration tests；不删未知字段 | backend | 45m |
| P3-3 | backup/export/import | 新字段导出；旧备份恢复；`skuChanges` type 扩展 | P3-1 | round-trip；merge/replace；无 secrets | backend | 45m |
| P3-4 | notifiedChanges 兼容 | dedupe key 含 shipping before/after；不破坏 SKU key | P2-3 | 重复通知测试 | backend | 30m |

**Phase 3 DoD**：旧数据可读；备份往返；设置迁移；无数据丢失。

### Phase 4 — 管理页 + Popup + 通知 UI

| ID | 任务 | 产出 | 依赖 | 验证 | 负责 | 预估 |
|---|---|---|---|---|---|---|
| P4-1 | 改名 | SKU 监控→商品监控；SKU 通知→商品通知；保留 SKU 子区块 | P3-* | UI snapshot/人工检查；不改 router message | frontend | 45m |
| P4-2 | 商品列表 | 一件代发、承诺发货时间、晚发保障、unknown；保留 SKU 数 | P1-* | 渲染测试；unknown `—` 不显示 0 | frontend | 45m |
| P4-3 | 商品详情 | 商品级 + SKU + shipping 区块；raw evidence；shipping history | P2-* | 保留现有 SKU UI；新字段显示 | frontend | 60m |
| P4-4 | 通知规则 UI | shipping toggles；全局 + 每商品；迁移 | P3-2 | effective rules；保存/恢复 | frontend | 45m |
| P4-5 | 空态/未知态 | 未知/未展示/非一件代发/风控/旧数据 | P4-* | 不伪造；明确提示 | frontend | 30m |

**Phase 4 DoD**：用户能看到商品级 + SKU；不破坏现有操作；shipping raw + normalized；unknown 清晰。

### Phase 5 — 真实页面验证 + 回归 + 文档

| ID | 任务 | 产出 | 依赖 | 验证 | 负责 | 预估 |
|---|---|---|---|---|---|---|
| P5-1 | typecheck/test/build | `npm run typecheck && npm test && npm run build` | P1-P4 | 全绿；报告实际输出 | tester | 45m |
| P5-2 | 真实一件代发 e2e | 已登录浏览器；后台标签；首次 baseline；二次 no change；人为/真实变化 known→known；unknown→known；风控；登录失效 | P4-* | 不自动下单/理赔；不绕过风控；未验证项记录 | tester | 60m |
| P5-3 | SKU 回归 | 现有 SKU tests + 真实 SKU 扫描 `changes:0`；库存/价格/规格规则不变 | P5-1 | 现有 172+ tests；SKU 历史兼容 | tester | 45m |
| P5-4 | 通知 e2e | 桌面 + Webhook；规则过滤；dedupe；每商品一条；`credentials:'omit'` | P5-1 | 本地接收端；无 Cookie/secret | tester | 45m |
| P5-5 | 文档/知识 | `docs/SHIPPING_TIMELINESS.md`、`docs/1688_PAGES.md`、`README.md`、`Agent.md`、`docs/TEST_REPORT.md`、本计划更新 | P5-1 | 文档与行为一致；无 secrets | dev-lead | 45m |
| P5-6 | review | 代码审查：架构一致、unknown 处理、迁移、隐私、测试、文档 | P5-* | reviewer 输出 file/line/risk/suggestion | reviewer | 45m |

**Phase 5 DoD**：typecheck/test/build 真实跑过；真实页面复核记录；未验证项诚实列出；无 secrets；知识沉淀。

---

## 8. 验收标准

### 8.1 商品监控通用

- [ ] 现有 SKU 监控功能完整保留：add/pause/resume/delete/scanNow；baseline；invalid；autoPause 3；SKU diff；notify rules；history；backup。
- [ ] UI 改名为商品监控，但不破坏 store/message/settings key。
- [ ] 商品级 + SKU 级同时记录；shipping 缺失不影响 SKU。
- [ ] 首次有效扫描不通知；重复扫描不重复；无变化不发；每商品每轮一条。
- [ ] 风控/登录失效/空页面不产生业务变化；可见拦截才判风控。
- [ ] 旧数据无新字段可读；备份往返；设置迁移。
- [ ] 不泄露凭证/隐私；不自动交易/理赔。

### 8.2 一件代发承诺发货时间

- [ ] `isOnePieceDropshipping` 与 `moqOne` 分开；未知 null；不用 offerTags/密文代发/1件起批推断发货时间。
- [ ] `promiseRawText` raw 保留；24h/48h/72h/N天/预售/定制/尽快发货 正确分类；不可解析 null。
- [ ] `promiseHours` / `promiseDays` / `agreeDeliveryHours` / `deliveryDays` / `expectSendHour` 分开。
- [ ] `hideDeliveryTime=true` / 缺字段 / known↔unknown 不当 0/worsened；known↔unknown 可记录并通知（用户已确认）。
- [ ] known→known raw/normalized change 产生 `SHIPPING_PROMISE_*`；保障服务变化产生 `LATE_SHIP_PROTECTION_CHANGED`。
- [ ] 预计送达、24h/48h揽收率、综合履约率、代发平台图标 不污染 `promiseRawText`。
- [ ] `expectSendHour` 语义未验证前不告警。
- [ ] `SHIPPING_PROMISE_WORSENED/IMPROVED` 若做，只在同单位 known→known；默认 MVP 不做。
- [ ] 实际发货时效单独第二阶段；不混入商品页承诺监控。

### 8.3 工程

- [ ] `npm run typecheck` 绿。
- [ ] `npm test` 绿；新增纯函数 + migration + monitor + notify + UI tests。
- [ ] `npm run build` 绿；content script 自包含；无 ESM chunk 误引用。
- [ ] 不改生成文件；不改无关代码。
- [ ] docs + Agent.md 更新；计划保存。

---

## 9. 风险表

| 风险 | 等级 | 缓解 | 回滚 |
|---|---|---|---|
| 页面内部字段不稳定 / 结构变化 | 高 | raw+null；`shippingStatus`；不 invalidate SKU；不静默产出；真实页面 fixture；`hideDeliveryTime`；unknown 不 worsened | shipping 功能 feature flag 关闭；保留 SKU-only；旧快照不删 |
| 把承诺当实际履约 | 高 | 明确 `promise*` vs actual order；不推断；不自动理赔；官方规则标注 | 只交付 promise monitoring；actual order 单独评审 |
| 一件代发误判 | 高 | `isOnePieceDropshipping` 与 `moqOne` 分开；offerTags 需详情复核；未知不当 true | `onePieceDropshippingOnly=false`；不阻断 SKU |
| 单位混淆 hour/day/limitTimeDay/agreeDeliveryHours/deliveryDays | 高 | 分字段保存；不跨单位比较；promiseType；unknown | 只保留 raw `SHIPPING_PROMISE_CHANGED`；关闭 normalized hours/days event |
| `expectSendHour` 语义不明 | 中 | 只存 raw；MVP 不告警；P0-3 验证 | 忽略该字段 |
| 24h/48h揽收率误读 | 中 | 明确非发货准时率；24h/48h 分开；phase 2；unknown | 不启用 pickup events |
| 未知被当 0 / 变差 | 高 | `null`；known→known；`shippingStatus`；不覆盖 known baseline | known↔unknown 不通知；feature flag |
| 通知风暴 / 重复 | 中 | per-product summary；dedupe；历史照常；规则默认保守；不把 unknown 通知 | 关闭 shipping notify；保留记录 |
| 数据迁移破坏 | 高 | optional fields；store 名不改；schema version + migration；backup round-trip；测试 | 回滚代码；旧 store 数据不动；不强删新字段 |
| 风控/登录失效误报 | 高 | visible-only；invalid；不产生 change；pause + human；不绕过 | 回滚 scanner；保留 invalid snapshot |
| 隐私/凭证 | 高 | 不存完整地址/订单/secrets；`credentials:'omit'`；日志不含 token | 清理新增字段；不导出 secrets |
| 大爆炸重命名 | 中 | 先 alias；DB key 不改；message `sku.*` 保留 | 回滚 UI/type rename |
| 开放平台误依赖 | 中 | 当前方案页面采集；官方 API 可选；不重放 mtop | 不引入 appKey/secret；移除 API path |

---

## 10. 回滚策略

每步小 commit/小改动，不触碰用户未提交改动。

1. **P1 纯函数**：删除新文件/回滚 types；SKU 不变。
2. **P2 采集**：关闭 shipping feature flag；collector 仍返回原 `scriptText`；monitor 只跑 `compareSnapshots`。
3. **P3 迁移**：schema version 可回滚到 3；新增 optional 字段不删；DB version 升级不可降，但旧数据保留；备份恢复可回滚数据。
4. **P4 UI**：保留旧 renderSku 入口；UI 文案/新区块可隐藏；不改 router message key。
5. **P5**：typecheck/test/build 失败不交付；保留测试报告；不虚构通过。

**危险/不可逆步骤需用户批准**：删除 store、删除历史 `skuChanges`、改 store keyPath、清空 DB、真实下单、真实理赔、提交表单、绕过风控、导出/提交 secrets。本计划**不包含**这些步骤。

---

## 11. 任务拆解与排期建议

- **MVP（推荐先交付）**：Phase 0 + P1 types/parser/diff + P2 scanner/notify + P4 最小 UI + P5 regression。不做 actual order，不做开放平台，不做 `WORSENED`；shipping 对所有商品记录，known↔unknown 可通知但不当 worsened；unknown-change 通知默认策略见 §13。
- **V1**：加 P3 migration/backup + shipping notify rules + raw evidence UI。
- **Phase 2**：`DELIVERY_ESTIMATE_CHANGED` / `PICKUP*` / `SHIPPING_LOCATION_CHANGED` / actual order shipping timeliness / `TMOT` / 官方 API。
- **命名**：用户可见先改“商品监控”；代码 `Sku*` 兼容 alias；store/message key 不破坏。

---

## 12. 验证命令

```bash
npm run typecheck
npm test
npm run build
```

真实页面验证（不得自动提交）：

- 已登录真实浏览器；只读后台标签；不抢焦点。
- 已确认一件代发样例 + 非一件代发 + unknown + `hideDeliveryTime` + 预售 + 风控/登录失效。
- 首次 baseline；二次 `changes:0`；known→known；known↔unknown；重复不重复。
- 桌面 + Webhook；无 Cookie/secret；本地接收端。
- 现有 SKU 测试全过；真实 SKU `changes:0` 不退化。

---

## 13. 用户已确认取舍（2026-12-01）

以下来自用户在 `openchamber_render` 确认卡中的选择；原“仍需用户/产品确认”已被确认：

1. **商品监控改名范围**：仅 UI 改名 + `Product` alias；**不完整重命名 `Sku*→Product*`**；不破坏 DB/message/settings key。
2. **一件代发范围**：**所有商品都提醒 shipping**；`isOnePieceDropshipping` 与 shipping promise 仍分开；一件代发商品额外保留一件代发状态/保障信息；未知不当 true。
3. **shipping 通知默认**：**默认记录，通知可配置**；默认不把所有 shipping 事件都打开；`SHIPPING_PROMISE_CHANGED` 可由规则开启。
4. **`SHIPPING_PROMISE_WORSENED` / `SHIPPING_PROMISE_IMPROVED`**：**MVP 不做**；只报 known→known 的 `SHIPPING_PROMISE_CHANGED` / hours/days changed；不跨单位比较。
5. **`unknown→known` / `known→unknown`**：**记录并通知**；但**不当 `WORSENED`**；`known→unknown` 用 `SHIPPING_PROMISE_REMOVED` / `SHIPPING_TIME_HIDDEN_CHANGED`；`unknown→known` 用 `SHIPPING_PROMISE_ADDED`；unknown 不当 0。
6. **`expectSendHour`**：**先存 raw，不告警**；语义待验证。
7. **`DELIVERY_ESTIMATE_CHANGED` / `PICKUP24H_CHANGED` / `PICKUP48H_CHANGED`**：**不做**；预估送达与揽收率不污染承诺发货时间。
8. **实际订单发货时效**：**暂不做**；与商品页承诺发货时间分开，不混入 MVP。

相应调整：`monitoringScope.shippingTimeliness=true` 对所有商品；`onePieceDropshippingOnly` 不作为 shipping 通知前提；unknown-change 通知规则默认可关但用户已确认“记录并通知”方向；secondary signals 不纳入；actual order phase 不启动。

---

## 14. 待验证项

- `expectSendHour`、`handlingTime`、`orderCntLevelText`、`ptsOfferStepModels.selected`、`supportOnePieceRetail` 精确语义。
- `offerTags=1988226` 与 `isOnePieceDropshipping` 在所有类目/登录态是否稳定；`consign` 是否总是表示一件代发。
- `deliveryLimitText` 在所有一件代发商品是否稳定；`hideDeliveryTime` 实际 UI；`limitTimeDay` vs `freightInfo.deliveryLimit` 是否总同值。
- `ssbxsfh` / `48小时发货延必赔` 与 `deliveryLimitText="承诺48小时发货"` 的优先级；`selectedStartQuantity` 对保障的影响。
- 官方 wiki 提到的实际履约数据在当前账号/页面是否可读；本计划不依赖。
- 官方开放平台 `alibaba.product.get` / `alibaba.trade.getLogisticsTraceInfo.buyerView` 未真实调用；`handlingTime` / `deliveryLimit` 语义待验证。
