# 研究：1688 商品发货时效监控可行性

研究日期：2026-12-01
范围：1688 买家侧商品详情页、订单/物流层、官方开放平台，以及本项目 `1688-helper` 现有 SKU 监控与理赔框架。
结论类型：技术调研；本文不代表已实现功能。已标注「本环境实测」「官方资料」「待验证」。

**范围更新（2026-12-01）**：用户明确聚焦「**一件代发商家承诺发货时间**」。对该范围的精简结论见 §0；下文保留完整发货时效边界，避免把“一件代发承诺发货时间”误读成“实际发货/揽收时间”。

---

## 0. 聚焦范围：一件代发商家承诺发货时间

### 0.1 结论

**可以实现。** 对支持 `一件代发` / `密文代发` 的商品，可以监控卖家在商品页公开的**承诺发货时间**，并在其变化时通知。当前项目已有可复用基础，但尚未实现该字段。

最小可用监控目标应定义为：

> 对**已确认一件代发**的商品，监控 `承诺发货时间` 的原始文本与可可靠解析的数值；只在 known→known 且 before≠after 时产生变化；未知不当 0；首次扫描不通知；不推断实际发货是否准时。

### 0.2 本环境实测：真实一件代发商品

只读检查 1688 原生 `offerTags=1988226` 一件代发筛选结果中的真实商品 `https://detail.1688.com/offer/812305105474.html`（商品公开 offerId；未记录隐私）：

- 页面有 `一件代发`、`密文代发`；`1件起批`；`1件包邮`；`官方仓退货,晚揽必赔`；
- `window.context.result.data.consign` 存在（`uiType="od_consign"`，`label="分销组件"`），`密文代发` DOM 存在；**consign 本身不包含发货时间**；
- `window.context.result.data.shippingServices.fields`：
  - `deliveryLimitText = "承诺48小时发货"`
  - `deliveryLimitTimeModel.limitTimeDesc = "承诺48小时发货"`
  - `deliveryLimitTimeModel.limitTimeDay = 2`
  - `deliveryLimitTimeModel.expectSendHour = 13`
  - `deliveryLimitTimeModel.expectTimeDesc = ""`
  - `deliveryLimitTimeModel.attrs.offerUnit = "个"`
  - `deliveryLimitTimeModel.attrs.ptsOfferStepModels[].selectedStartQuantity = 1`
  - `freightInfo.logisticsText = "承诺48小时发货"`
  - `freightInfo.deliveryLimit = 2`
  - `hideDeliveryTime = false`
  - `location = "浙江省金华市"`
- `buyerProtectionModel[]` 中有 `serviceCode="ssbxsfh"`、`serviceName="晚发必赔"`、`agreeDeliveryHours=48`、`extendInfo.delivery_days="2"`、`extendInfo.popDescription` 含“48小时发货延必赔...商家承诺在买家支付成功起48小时内发货”；`ptsOfferStepModels[].selectedPtsOfferTagModel` 有 `serviceCode="ssbxsfh"`、`serviceName="48小时发货"`、`agreeDeliveryHours=48`；
- `密文代发` 区块可见代发平台图标，如 `淘宝(菜鸟)`、`拼多多`、`小红书`、`抖音`、`快手`；这些是**代发平台支持**，不是发货时间。

### 0.3 一件代发 ≠ 一件起批；密文代发 ≠ 发货时效

需要分开三个判断：

1. **一件起批 / MOQ=1**：`beginNum=1` / `startAmount=1` / 页面“1件起批”。只表示可买一件，不等于一件代发。
2. **一件代发**：页面 `一件代发` / `代发下单` / `密文代发`；官方原生筛选 `offerTags=1988226`；`consign` 组件。当前项目模块 E 也把原生 `offerTags=1988226` 作为一件代发筛选。
3. **承诺发货时间**：`shippingServices.fields.deliveryLimitText` 等。**不要用 MOQ=1 或 `offerTags=1988226` 推断发货时间；不要用 `密文代发` 代发平台图标推断发货时间。**

官方 `wiki.1688.com`《1688一件代发：如何查看供应商发货时效？》说“支持一件代发的商品必须标注明确的发货时效承诺…仅当供应商开通诚信通并签署履约协议后，该标签才具备平台背书效力”。因此实现时应保存 `promiseRawText`，并把**是否一件代发**与**是否有发货时效标签**作为两个字段；未知都标 unknown。

### 0.4 聚焦范围的最小字段集

```ts
interface OnePieceShippingPromise {
  // 一件代发判定（与发货时间分开）
  isOnePieceDropshipping: boolean | null;      // 一件代发/密文代发/offerTags=1988226/consign；未知 null
  moqOne: boolean | null;                      // beginNum/startAmount=1 或 1件起批；不等于一件代发
  consignPlatforms?: string[];                 // 淘宝(菜鸟)/拼多多/小红书/抖音/快手等；不是发货时间

  // 承诺发货时间（raw + 可靠数值分开）
  promiseRawText?: string;                     // deliveryLimitText / limitTimeDesc / logisticsText
  promiseHours?: number | null;                // 24 / 48 / 72 / agreeDeliveryHours；不能可靠解析则 null
  promiseDays?: number | null;                 // limitTimeDay / freightInfo.deliveryLimit / delivery_days；分开保存来源
  hideDeliveryTime?: boolean | null;
  isShowLogistics?: boolean | null;

  // 发货保障服务（与 promiseHours/promiseDays 分开）
  lateShipProtection?: {
    serviceCode?: string;                      // ssbxsfh / swtfh / yxwfbp / ybp / essxsfh ...
    serviceName?: string;                      // 晚发必赔 / 严选晚发必赔 / 48小时发货 ...
    agreeDeliveryHours?: number | null;
    deliveryDays?: string | null;
    selectedStartQuantity?: number | null;
  }[];

  // 地址相关预估（不是承诺发货时间）
  deliveryEstimateRawText?: string;            // 预计X天送达/后天送达；地址相关；unknown 不当 0
  location?: string;                           // 仅地区，不存完整个人地址

  sourcePath?: string;                         // shippingServices.fields.deliveryLimitText 等
  capturedAt: number;
}
```

### 0.5 聚焦范围的实现建议

1. **过滤**：只对 `isOnePieceDropshipping=true` 的商品启用/记录；`isOnePieceDropshipping=null` 标 unknown，不静默当作一件代发；`moqOne` 不能代替一件代发。
2. **采集**：复用 `sku-collector.ts` 已返回的 `scriptText`；新增 `parseShippingServicesFromScript`；用 `consign` + `一件代发`/`密文代发` + `offerTags=1988226` 判断一件代发；raw text 必须保留。
3. **Diff**：`ONE_PIECE_SHIPPING_PROMISE_CHANGED`；`SHIPPING_PROMISE_HOURS_CHANGED` / `SHIPPING_PROMISE_DAYS_CHANGED` 仅在同单位 known→known 时产出；`SHIPPING_PROMISE_ADDED/REMOVED`；`LATE_SHIP_PROTECTION_CHANGED`；known→unknown/unknown→known 不当作“变差”。
4. **不要混入**：24h/48h揽收率、综合履约率、预计送达、代发平台支持、MOQ、`expectSendHour` 未验证语义。它们可作为附加指标，但不是“承诺发货时间”本身。
5. **通知**：复用每商品每轮一条汇总 + dedupe；默认可先只记录不通知；unknown 不通知 worsened；风控/登录失效不产生变化。
6. **真实履约**：如果目标是“卖家是否真的按时发货”，这已经超出“承诺发货时间变化监控”；需要订单级实际发货/物流数据，见 §4.2/§7.2。商品页承诺不能证明实际履约。

### 0.6 本项目实施状态（2026-12-01）

已实施 MVP 增量，不改破坏现有 SKU：

- `src/modules/sku/shipping.ts`：`parseShippingServicesFromScript` / `parseConsignFromScript` / `parseMoqOneFromScript` / `parseOnePieceDropshipping` / `normalizeOnePieceShippingPromise` / `compareOnePieceShippingPromise`；raw+null；known→known + known↔unknown；不做 `WORSENED`；`expectSendHour` 不告警。
- `src/pages/inject/sku-collector.ts`：除 `scriptText` 外返回一件代发信号与预估送达 raw（不用于 shipping diff）。
- `src/modules/sku/monitor.ts`：`scanSkuProduct` 增量产出 `shipping` + `shippingStatus`；shipping 与 SKU 完整性独立；`monitoringScope`；known↔unknown；`onePieceDropshippingOnly` 默认 false。
- `src/common/types.ts`：`Product` alias；`ProductSnapshot/ProductChange/ProductChangeType/ProductNotifySettings`；`OnePieceShippingPromise`；optional 字段向后兼容；`SkuChange` 增加 `shippingBefore/shippingAfter`。
- `src/common/settings.ts`：`SETTINGS_SCHEMA_VERSION=4`；shipping 通知默认；旧 key `skuNotify` 保留。
- `notifyRules.ts` / `summary.ts` / `compare.ts`：shipping `CHANGE_NOTIFY_KEY`；master `shippingTimeliness`；每商品汇总；历史照常记录。
- UI：SKU 监控→商品监控；admin label；popup；商品级 shipping 卡；商品列表；shipping history；全局 + 每商品通知；不改 DB store/message key。
- 测试：`tests/shipping.test.ts`（13）；`tests/notify-rules.test.ts` 迁移 v1→v4；`npm run typecheck`、`npm test` 185/185、`npm run build` 通过。
- 设计/计划：`docs/development/PRODUCT_MONITORING_PLAN.md`。

### 0.7 官方背书与实际履约边界

- 商品页“承诺发货时间”是卖家声明；平台可能提供“晚发必赔/48小时发货延必赔”等保障；**声明≠实际准时**。
- 官方 wiki 说明未标注或模糊表述风险更高；“尽快发货”不是明确数值，不能解析成 0/24h。
- 官方 wiki 说明“仅当供应商开通诚信通并签署履约协议后，该标签才具备平台背书效力”；该背书信息需单独保存，不能从 `一件代发` 推断。
- 官方 wiki 还说代发订单可能显示“承诺发货时间/实际发货时间/近30天平均发货时长/超时率”；**本会话未在当前商品页读到，待复核**；这是订单级实际履约，不是本范围的商品页承诺监控。

---

## 1. 结论摘要

**可以实现“监控 1688 商品的发货时效”，但必须先把“发货时效”拆成三类，否则会把不同数据混在一起。**

| 类型 | 能否监控 | 数据来源 | 可靠性 / 边界 |
|---|---|---|---|
| **商品页承诺/预估的发货时效** | **可以**。例如“承诺24小时发货”“预计4小时发货，承诺15天发货”“预售15天”“预计3天送达”。 | 商品详情页内联 `window.context` / `shippingServices` + DOM；尤其 `shippingServices.fields.deliveryLimitText`、`deliveryLimitTimeModel`、`freightInfo`、`buyerProtectionModel`。 | 这是**卖家声明/平台展示**，不等于实际履约；页面结构是内部字段，不是稳定公开契约；`hideDeliveryTime`、未知文本必须标未知，不能当 0。 |
| **平台展示的履约/揽收指标** | **可以监控变化**，但语义不同。 | 商品页 `td.item-title=48h揽收率/24h揽收率` 的相邻 `td.item-value`；店铺“综合履约率”；官方开放平台原生筛选 `shipIn24Hours`/`shipIn48Hours`/`getRate24H*`；官方 wiki 提到的“近30天发货准时率”等。 | **48h揽收率 ≠ 卖家准时发货率**；项目已记录它为“商家代发指标”，且 24h/48h 不可混用。店铺履约率、揽收率、发货准时率是不同指标。 |
| **实际订单发货/揽收时效** | **不能只靠商品页实现**；需要订单/物流层。当前扩展已部分覆盖**本人订单**的“揽收超时 CTMO”，未实现“发货超时 TMOT”；未验证任意商品的实际发货时效。 | 订单列表 `tradeStatus=CTMO` / `TMOT`；订单详情“承诺发货时间/实际发货时间”；官方 `alibaba.trade.getLogisticsTraceInfo.buyerView` 的 `logisticsSteps.acceptTime/remark`；官方 wiki 提到的代发订单数据。 | 需要订单授权/买家本人订单；物流信息可能有延迟；商品页无法推断某笔订单是否准时；“监控任意商品卖家的历史实际发货时长”在当前买家侧页面不可靠。 |

### 直接回答

- **当前项目已具备实现“发货时效变化监控”的大部分基础设施**：后台标签采集、内联 JSON 解析、完整性校验、快照 diff、IndexedDB 持久化、桌面/Webhook 通知、防重、风控处理、定时调度。见 `src/modules/sku/monitor.ts`、`src/modules/sku/compare.ts`、`src/modules/sku/completeness.ts`、`src/common/db.ts`、`src/common/notify.ts`、`docs/TECH_RESEARCH.md`、`docs/1688_PAGES.md`。
- **但目前尚未实现**：SKU 监控只比较 SKU；`sku-collector.ts` 不提取 `shippingServices`；`SkuSnapshot` 不保存发货时效；通知规则没有发货时效类型。模块 E 的 `collect-gift-detail.ts` 已有可复用的 `48h揽收率`、发货地、运费、1件价格解析；模块 A 的订单理赔与商品发货时效监控是两条不同链路。
- **不需要自建服务器，也不需要重放 1688 mtop 签名**。项目已明确约束：采集走后台标签 + 页面上下文/内联脚本，不重放签名请求（`docs/TECH_RESEARCH.md` 第 6/17 条）。
- **官方开放平台 API 可作为第二数据源，但不能替代当前页面方案**。它需要 1688 开放平台应用、签名、`access_token` 和接口权限；商品 API `alibaba.product.get` **只能查询自己所有的产品**，不适合监控任意商品。

---

## 2. 本环境实测：商品页真实暴露了什么

实测方式：用已登录浏览器只读打开真实 `detail.1688.com/offer/<id>.html`，读取渲染 DOM 与内联 `window.context` / `script` 文本；不提交任何表单。以下不记录任何买家/卖家隐私信息。

### 2.1 样例 A：`offerId=991485897552`

该商品是现货类磁吸配件，项目 `docs/1688_PAGES.md` §6 也已实测过。本次读取到：

- `window.context.result.data.shippingServices.fields` 存在；
- `deliveryLimitText = "承诺24小时发货"`；
- `deliveryLimitTimeModel`：
  - `limitTimeDesc = "承诺24小时发货"`
  - `limitTimeDay = 1`
  - `expectSendHour = 11`
  - `expectTimeDesc = ""`
  - `attrs.offerUnit = "件"`
  - `attrs.ptsOfferStepModels[]` 中可见 `agreeDeliveryHours=24`、`serviceCode="essxsfh"`、`serviceName="24小时发货"`
  - `orderCntLevelText = ""`
- `freightInfo.logisticsText = "承诺24小时发货"`；
- `freightInfo.deliveryLimit = 1`；
- `freightInfo.location = "广东省东莞市"`；
- `hideDeliveryTime = false`；
- `deliveryFee.name = "FREE"` / `freeDeliverFee=true`；`deliveryServiceDesc="可选顺丰"`；
- `buyerProtectionModel[]` / `protectionInfos[]` 包含：
  - `serviceCode="yxwfbp"`、`serviceName="严选晚发必赔"`、`agreeDeliveryHours=24`
  - `serviceCode="ybp"`、`serviceName="晚发即赔"`
  - `serviceCode="yxpzbf"`、`serviceName="严选品质不符包赔"`
  - `serviceCode="jskp"`、`serviceName="极速开票"`
  - `serviceCode="thbyf_s"`、`serviceName="退货包运费"`
  - `serviceCode="lsjst_s"`、`serviceName="极速退款"`
- `#shippingServices` 渲染文本包含：`16:00前付款，预计3天送达`、`包邮 可选顺丰`；
- “密文代发”区块表格可读到：
  - `48h揽收率 = 100.00%`
  - `24h揽收率 = 100.00%`
  - 另有商家代发热度、近30天/近7天代发数量、下游铺货数、铺货分销商数、代发品质达标率、代发买家留货率等；
- 店铺区可见 `综合履约率 99.7%`。

### 2.2 样例 B：`offerId=1075436278848`（预售/长交期样例）

从“预售”关键词结果进入的真实商品。本次读取到：

- `deliveryLimitText = "预计4小时发货，承诺15天发货"`；
- `deliveryLimitTimeModel.limitTimeDesc = "预计4小时发货，承诺15天发货"`；
- `deliveryLimitTimeModel.expectSendHour = 4`；
- `deliveryLimitTimeModel.limitTimeDay = 15`；
- `deliveryLimitTimeModel.attrs.offerUnit = "个"`；
- `freightInfo.logisticsText = "预计4小时发货，承诺15天发货"`；
- `freightInfo.deliveryLimit = 15`；
- `freightInfo.location = "广东省汕头市"`；
- `hideDeliveryTime = false`；
- `buyerProtectionModel[]` 包含 `serviceCode="swtfh"`、`serviceName="晚发必赔"`、`agreeDeliveryHours=360`、`extendInfo.delivery_days="15"`；`ptsOfferStepModels[]` 中 `serviceCode="essxsfh"`、`serviceName="15天发货"`、`agreeDeliveryHours=360`；
- `#shippingServices` 渲染文本包含 `17:00前付款，预计后天送达`、`运费¥3起`；
- `48h揽收率 = 100.00%`、`24h揽收率 = 100.00%`。

**关键解释**：样例 B 说明不能把所有“发货时效”归一成“24小时/48小时”。有些商品是“预计X小时 + 承诺N天”，有些是纯“承诺N天”，有些是预售/长交期。必须保留原始文本 + 结构化数值 + 未知态。

### 2.3 项目已记录的真实页面事实（可复用）

- `docs/1688_PAGES.md` §4：商品页 SSR + React；SKU 数据在内联 `<script>`；`window.context` 在主世界可读，但项目仍优先解析脚本文本，DOM 兜底；风控只认**可见**拦截界面，不能把 baxia 脚本/隐藏容器当风控。
- `docs/1688_PAGES.md` §8.3：`window.context` 关键路径 `result.data...`；发货地 `shippingServices.fields.location` / `freightInfo.location` / DOM `span.location`；默认收货地址只读地区；运费未知不得当 0；`hideDeliveryTime` 等字段存在。
- `docs/1688_PAGES.md` §8.3：`48h揽收率` 不在 `window.context`，在 DOM 表格 `td.item-title`=「48h揽收率」的**下一个** `td.item-value`；同表还有 24h揽收率、近7天代发数量，**勿混用**；此值为商家代发指标。
- `docs/COLLECT.md`：模块 E 已把 48h揽收率作为详情补齐字段并排序；`src/modules/collect/pure.ts` 已有 `parsePickup48h`、`parseFreight`、`parseMoq`；`src/pages/inject/collect-gift-detail.ts` 已有 `pickup48hText` 提取，明确排除 24h。
- `docs/1688_PAGES.md` §7：订单级“48小时发货”保障标签；揽收超时订单页可出现“未到承诺发货时间，暂不支持理赔”等文案；**不能据此推断商品页发货时效字段**。
- `docs/1688_PAGES.md` §1：订单列表 `tradeStatusOptions` 包含 `发货超时 TMOT`、`揽收超时` 相关视图；“揽收超时”实际入口为 `tradeStatus=CTMO`；`发货超时 TMOT` 与 `CTMO` 不是同一指标。当前模块 A 只扫描 CTMO。

---

## 3. “发货时效”到底是哪个字段？

### 3.1 商品页“承诺发货时间”字段

在真实页面中，最稳定、可监控的是 **raw text + 内部结构化字段**。建议按优先级读取，不要只靠 DOM class：

1. `shippingServices.fields.deliveryLimitText`
2. `shippingServices.fields.deliveryLimitTimeModel.limitTimeDesc`
3. `shippingServices.fields.freightInfo.logisticsText`
4. `shippingServices.fields.freightInfo.deliveryLimit`
5. `shippingServices.fields.hideDeliveryTime`
6. `shippingServices.fields.isShowLogistics` / `label`
7. `shippingServices.fields.buyerProtectionModel[]` / `protectionInfos[]`
8. DOM `#shippingServices` 文本作为兜底，但**预计送达时间**要与**发货承诺**分开。

### 3.2 `deliveryLimitTimeModel` 语义边界

项目实测字段名如下；**字段名是实测，精确语义并非官方公开文档保证**：

- `limitTimeDesc`：原始文案，如“承诺24小时发货”“预计4小时发货，承诺15天发货”。
- `limitTimeDay`：数值天数；样例 A=1，样例 B=15。**不能直接等同于“商家一定N天发货”**，因为 raw text 可能同时包含预估发货小时 + 承诺交付天数。
- `expectSendHour`：样例 A=11，样例 B=4。**精确语义待验证**；不要在未确认前用于告警。
- `expectTimeDesc`：样例为空。
- `attrs.offerUnit`：计数单位，如“件”“个”。
- `attrs.ptsOfferStepModels[]`：与保障服务联动的档位；可见 `agreeDeliveryHours`、`selectedStartQuantity`、`serviceCode`、`serviceName`。
- `orderCntLevelText`：样例为空。
- `freightInfo.deliveryLimit`：与 `limitTimeDay` 同名不同层级；样例 A=1，样例 B=15。应保留来源路径。

### 3.3 发货保障服务（不要和发货时间本身混为一谈）

`buyerProtectionModel[]` / `protectionInfos[]` 可能包含与“晚发”有关的服务，但**服务名 ≠ 当前商品承诺时效本身**：

- `serviceCode="yxwfbp"` / `serviceName="严选晚发必赔"`；样例 `agreeDeliveryHours=24`
- `serviceCode="ybp"` / `serviceName="晚发即赔"`
- `serviceCode="swtfh"` / `serviceName="晚发必赔"`；样例 `agreeDeliveryHours=360`、`extendInfo.delivery_days="15"`
- `serviceCode="essxsfh"` / `serviceName="24小时发货"` 或 `"15天发货"`
- `ptsOfferStepModels[].selectedStartQuantity`：服务可能只对某起订量生效；当前样例 `selected=false`，需谨慎。

官方买家保障页 `https://page.1688.com/buyerprotection/buyer.html` 与代发规则 `https://page.1688.com/html/daixiao/rule/buyer_2.html` 说明，部分标识商品若卖家未按约定时间发货，买家可获得相应比例赔偿；项目无需依赖具体赔付金额来实现“变化监控”。**具体赔付比例、上限、触发条件以平台最新官方规则为准，本文不作保证。**

### 3.4 24h/48h揽收率（不是发货准时率）

- 页面标签是 `48h揽收率`、`24h揽收率`；样例均 `100.00%`。
- 项目 `docs/1688_PAGES.md` §8.3 明确：此值为**商家代发指标**，不得与 24h 混用。
- 官方开放平台原生筛选里也存在 `24小时揽收率 <95%` / `>=95%` / `>=99%` 等（见 §5），说明“揽收率”是独立指标，**不能重命名成“发货准时率”**。
- 可监控“48h揽收率下降/跌破阈值”，但不能据此断言“卖家没有准时发货给本买家”。

### 3.5 预计送达时间（不是发货时效）

- `#shippingServices` 可出现 `16:00前付款，预计3天送达`、`17:00前付款，预计后天送达`、`选择配送地址为您计算运费及送达时间`。
- 它通常是**物流送达预估**，可能依赖收货地址、下单时间、付款截止时间、运费模板；不是“卖家几小时发货”。
- 文本不一定结构化；未知不得当 0；变化可作为单独事件 `DELIVERY_ESTIMATE_CHANGED`，不要和 `SHIPPING_PROMISE_CHANGED` 混合。

---

## 4. 官方 1688 规则层面：发货时效不是装饰文案

以下来自 1688 官方域名；具体适用条件以平台最新规则为准。我们不把第三方文章当作官方结论。

### 4.1 商品页承诺与平台背书

- `wiki.1688.com`《1688一件代发：如何查看供应商发货时效？》(`https://wiki.1688.com/zh/WKfpbyw3hcuwhs`，页面标注 2026-06-17)：
  - 支持一件代发的商品**必须标注明确的发货时效承诺**，如“24小时内发货”，通常在主图下方或服务保障区；
  - “仅当供应商开通诚信通并签署履约协议后，该标签才具备平台背书效力”；
  - 未标注或模糊表述（如“尽快发货”）履约风险较高；
  - 原文说承诺不代表真能兑现，需要看实际履约数据（见 §4.2）。
- 官方规则/买家保障页说明“承诺发货时间”是维权/履约判断的重要边界。商品页承诺、订单页“卖家承诺发货时间”、平台默认规则不是同一个来源，不能混用。

### 4.2 官方 wiki 提到的实际履约数据（待当前页面复核）

同一官方 wiki 页还提到，**当前本环境已检查的商品页样例没有读到以下字段**，因此只能列为“官方页面说法 + 待验证”：

- 在 **我的订单 → 代发订单** 查看已完成订单的“承诺发货时间”和“实际发货时间”；
- 自动给出近30天平均发货时长和超时率；
- 在“找供应商”勾选 `24小时发货`、`近30天发货准时率 ≥ 95%`；
- 页面内部有“当前暂无平台数据支持”的免责声明，数据来源链接指向其他文档。

**实现建议**：不要把该 wiki 描述当成已验证的 API 契约。若要做“实际发货时效”，应先在真实账号的代发订单/找供应商页面实测字段，再写解析器；读不到就标未知。

### 4.3 订单状态与理赔边界

- 订单列表 `tradeStatusOptions` 含 `发货超时 TMOT`；揽收超时是另一种 CTMO 视图。**TMOT ≠ CTMO**。
- 当前模块 A 已验证 CTMO 揽收超时订单发现 → 去重 → 只读探测 → `needs_human`/结果回读；**不自动提交真实理赔**。见 `docs/1688_PAGES.md` §7、`src/modules/claim/source.ts`、`src/modules/claim/executor.ts`。
- `docs/1688_PAGES.md` §7.2 记录理赔申请页可出现“未到承诺发货时间，暂不支持理赔”“已有理赔记录”等；**不能据此判断商品页发货时效字段**。

---

## 5. 官方开放平台 API：可用路径与限制

### 5.1 商品详情 API

官方 `https://open.1688.com/api/apidocdetail.htm?aopApiCategory=product_new&id=com.alibaba.product%3Aalibaba.product.get-1`：

- API 名 `com.alibaba.product:alibaba.product.get-1`；
- POST；系统级参数 `_aop_timestamp`、`_aop_signature`、`access_token`；
- 应用级 `productID`（必填）、`webSite`、`scene`；
- 返回 `productInfo`、`saleInfo`、`shippingInfo` 等；
- 官方说明：**“由商品ID获取商品详细信息，请注意：只能查询自己所有的产品。”**；
- 官方示例中 `shippingInfo` 可见 `unitWeight`、`volume`、`handlingTime`、`freightTemplateID`、`sendGoodsAddressText`、`sendGoodsAddressId`、`freightTemplate`、`location/address...`；`saleInfo` 可见 `deliveryLimit`、`minOrderQuantity` 等。

**结论**：这是官方结构化接口，但**不能直接用于监控任意商品**；且 `handlingTime` / `deliveryLimit` 的精确语义在官方示例中未展开，标为待验证。当前项目是买家侧扩展，未接入开放平台 appKey/secret/access_token；加入它意味着新增授权、签名、权限审核和运维，不是零成本。

### 5.2 订单物流 API

官方 `https://open.1688.com/api/apidocdetail.htm?aopApiCategory=Logistics_NEW&id=com.alibaba.logistics%3Aalibaba.trade.getLogisticsTraceInfo.buyerView-1`：

- API 名 `com.alibaba.logistics:alibaba.trade.getLogisticsTraceInfo.buyerView-1`；
- `orderId` 必填，`logisticsId` 可选，`webSite=1688/alibaba`；
- `_aop_signature` + `access_token`；需要买家授权和接口权限；
- 返回 `logisticsTrace[]`，每条 `logisticsId`、`logisticsBillNo`、`orderId`、`logisticsSteps[]`；`logisticsSteps` 含 `acceptTime`、`remark`；
- 官方说明“由于物流单录入的原因，可能跟踪信息的API查询会有延迟”；错误如无权限、无法找到物流单、不支持查询一年前轨迹。

**结论**：这是**订单级物流轨迹** API，不是商品级发货时效 API。要算“实际发货时间”，还需要订单付款时间、承诺发货时间、卖家发货时间、物流揽收时间等字段；`logisticsSteps` 的“揽件/揽收”文本也不能仅靠关键词随意等同“卖家准时发货”。项目当前订单理赔模块已走页面级只读采集，未使用此 API。

### 5.3 原生筛选/严选标识

官方开放平台“图搜代发”解决方案 `https://open.1688.com/solution/solutionDetail.htm?solutionKey=1661394658769` 列出 `filter`：

- `shipInToday`：当天发货
- `shipIn24Hours`：24小时发货
- `shipIn48Hours`：48小时发货
- `getRate24HLv1`：24小时揽收率 <95%
- `getRate24HLv2`：24小时揽收率 >=95%
- 还列出 24小时揽收率 >=99% 等

这说明平台本身已有原生筛选概念。但**原生筛选结果 ≠ 逐商品已验证字段**；项目 `docs/1688_PAGES.md` §8.1 已明确“搜索列表没有 48h揽收率/发货地区等，需逐商品详情核验”，模块 E 也不得据此推断。若要用此 API，仍需开放平台接入。

### 5.4 不可靠/未验证来源

- 第三方文章中的 `1688.item_get`、`delivery_time`、`handlingTime`、“近30天发货准时率”等，除非能追到官方文档或真实响应，均标**待验证**。
- 非官方“公开数据层 alibaba.product.get 他人商品”等说法**不采信**；官方页明确只能查自己的产品。
- 项目 `docs/TECH_RESEARCH.md` 已说明 1688 mtop 接口自带签名；不应重放签名请求。

---

## 6. 当前项目能力与缺口（基于源码）

### 6.1 已有可复用部分

- **采集**：`src/pages/inject/sku-collector.ts` 后台标签注入，返回 `scriptText`、offerId、title、image、风控状态；脚本文本已包含 `"skuModel"`，真实页面也包含 `"shippingServices"`。项目还支持 MAIN world 读取 `window.context`（模块 D/E 已验证）。
- **解析**：`src/modules/sku/skuModel.ts` `parseSkuModelFromScript` + `extractBalancedObject`；模块 E `src/modules/collect/pure.ts` `parseFreight`、`parsePickup48h`；`src/pages/inject/collect-gift-detail.ts` 已提取 `shippingServices`、`pickup48hText`、`freightText`、`shipLocationText`、`addressRegion`、`onePiecePriceText`、`xhsWaybill`。
- **快照/diff**：`SkuSnapshot`、`skuSnapshotPut`、`skuSnapshotLatestValid`；`compareSnapshots` 纯函数；`SkuChange`；`CHANGE_TYPE_LABEL`；`summarizeChanges`。
- **完整性**：`validateScan` 对 SKU 不完整扫描不覆盖基准、不产生误删/归零；`docs/1688_PAGES.md`/`Agent.md` 规则“页面结构变化报告适配问题，不静默产生错误数据”。发货时效应复用同一原则。
- **调度**：`src/background/scheduler.ts`、`src/background/tab-runner.ts` `runInBackgroundTab`、单 tick 最多 1 个标签任务、后台标签不抢焦点、登录/风控处理、失败重试/自动暂停。
- **通知**：`sendNotification` 桌面 + Webhook、防重、规则过滤 `SkuNotifySettings` + `effectiveSkuNotify`；每商品每轮汇总一条。
- **订单级**：模块 A CTMO 发现 + 只读理赔；`resultSync` 读取“我申请的理赔”；**不自动提交真实理赔**。

### 6.2 尚未实现 / 缺口

1. `sku-collector.ts` 当前只返回 `scriptText` 和 SKU 基本信息；**没有 `shippingServices` 提取**。
2. `SkuSnapshot` 只保存 `skus`；**没有 product-level shipping snapshot**。
3. `compareSnapshots` 只比较 SKU；**没有发货时效 diff**。
4. `SkuNotifySettings` 没有 `shippingTimeliness` 规则；`SkuChangeType` 没有相应类型。
5. `SkuSnapshot`/备份恢复需要考虑新增字段向后兼容；旧快照无 shipping 信息应视为“未知”，不能判定“变差”。
6. `48h揽收率` 虽然模块 E 已解析，但未纳入 SKU 监控。
7. 订单 `TMOT 发货超时` 未被模块 A 监控；模块 A 只扫描 `CTMO`。
8. 实际订单发货时间 vs 承诺时间 vs 物流揽收时间，当前没有统一数据模型。
9. 官方开放平台 API 未接入。

---

## 7. 推荐实现方案（不实施，仅设计）

### 7.1 推荐 MVP：先做“商品页发货时效变化监控”

在现有模块 B 上增量扩展，**不新建服务、不重放 mtop、不接开放平台**：

1. **采集**
   - `sku-collector.ts` 已拿到 `scriptText`；SW 新增 `parseShippingServicesFromScript`，从同一脚本中提取 `shippingServices`。
   - 同时在注入脚本中读取 DOM：
     - `#shippingServices` 文本（仅作 raw + 预计送达，不和承诺混合）；
     - `td.item-title`=`48h揽收率` / `24h揽收率` 的相邻 `td.item-value`；
     - 店铺 `综合履约率`（可选；缺失未知）。
   - 保留 raw text；class 用 `[class*="..."]` 或结构化路径，不依赖哈希 class。
   - 继续沿用“可见风控才判风控”“未知不当 0”“脚本结构变化报告适配问题”。

2. **数据模型**
```ts
interface ShippingTimeliness {
  // 原始证据
  promiseRawText?: string;                 // deliveryLimitText / limitTimeDesc / logisticsText
  deliveryEstimateRawText?: string;        // #shippingServices 预计送达；地址相关
  limitTimeDesc?: string;
  // 只在能可靠解析时给数值；否则 null
  promiseHours?: number | null;            // e.g. 24
  promiseDays?: number | null;             // e.g. 1 / 15
  expectSendHour?: number | null;          // 语义待验证，MVP 可只存不告警
  agreeDeliveryHours?: number | null;      // 来自保障服务，与 promiseDays 分开
  hideDeliveryTime?: boolean | null;
  isShowLogistics?: boolean | null;
  location?: string | null;                // 仅地区，不存完整个人地址
  pickup24h?: number | null;               // 百分数 0-100
  pickup48h?: number | null;
  pickup24hRawText?: string;
  pickup48hRawText?: string;
  services?: Array<{ serviceCode?: string; serviceName?: string; agreeDeliveryHours?: number|null; deliveryDays?: string|null; raw?: unknown }>;
  sourcePaths?: string[];                  // window.context path / dom
  capturedAt: number;
}
```
- `unknown = null`，不是 `0`；`hideDeliveryTime=true` → 未知/未展示。
- `预售` / `找工厂` / `尽快发货` 不得被解析成 0 小时或 24 小时；无法可靠解析就保留 raw + `promiseHours=null`。
- `limitTimeDay` 与 `freightInfo.deliveryLimit` 分开；`agreeDeliveryHours` 与 `promiseDays` 分开。
- 与 SKU 快照分离存储 `ShippingSnapshot`，或作为 `SkuSnapshot.shipping` optional；旧数据无字段 = unknown。
- `product` 级发货地只存地区，不存完整个人收货地址。

3. **Diff 规则**
   - 首次有效扫描只建基准，不通知（沿用 SKU 规则）。
   - 只有 **previous known → current known** 且值不同才产出变化；`unknown → known` / `known → unknown` 单独记录，**不当作变差**。
   - 建议事件：
     - `SHIPPING_PROMISE_CHANGED`（raw text 变化；保留 before/after）
     - `SHIPPING_PROMISE_HOURS_CHANGED` / `SHIPPING_PROMISE_DAYS_CHANGED`（仅可靠数值变化）
     - `SHIPPING_PROMISE_WORSENED` / `SHIPPING_PROMISE_IMPROVED`（仅在同单位可比时；默认先不做，避免误判预售/交期）
     - `SHIPPING_PROMISE_ADDED` / `SHIPPING_PROMISE_REMOVED`
     - `SHIPPING_TIME_HIDDEN_CHANGED`
     - `PICKUP24H_CHANGED` / `PICKUP48H_CHANGED`；可加阈值 `PICKUP48H_BELOW`
     - `DELIVERY_ESTIMATE_CHANGED`（地址相关，默认不通知或单独静音）
     - `SHIPPING_LOCATION_CHANGED`
     - `LATE_SHIP_PROTECTION_CHANGED` / `SERVICE_ADDED` / `SERVICE_REMOVED`
   - 发货时效变化**不影响 SKU 完整性**；SKU 不完整仍走原 invalid 逻辑；shipping 缺失只标 shipping unknown，不把 SKU 快照判 invalid，也不覆盖旧 shipping 基准。
   - 通知复用每商品每轮一条汇总 + dedupe；新增 `shippingTimeliness` 通知开关，默认可先只记录不通知，由用户开启。

4. **最小实现步骤**
   1. `parseShippingServicesFromScript` + `normalizeShippingTimeliness` 纯函数 + 单测。
   2. `collect-gift-detail.ts` 中 48h 提取逻辑抽成共享函数；`sku-collector.ts` 返回 shipping raw。
   3. `SkuSnapshot`/DB/备份类型向后兼容。
   4. `compareShippingTimeliness` 纯函数 + `SkuChangeType` 扩展 + `CHANGE_TYPE_LABEL` + `summarizeChanges`。
   5. `SkuNotifySettings` 增加 shipping 规则 + migration。
   6. 真实页面回归：样例 A/B；缺字段；`hideDeliveryTime`；预售；页面结构变化；风控；重复扫描不重复通知；SW 重启恢复。
   7. `npm run typecheck`、`npm test`、`npm run build`。

### 7.2 第二阶段：实际订单发货时效监控（不要和 MVP 混淆）

如果目标是“卖家是否真的按时发货”，需要新增订单级模块或扩展模块 A：

- 数据：订单号、商品 offerId、付款时间、承诺发货时间、实际发货时间、物流揽收时间、物流轨迹、订单状态。
- 来源：本人订单页 / 代发订单页；或官方 `alibaba.trade...` 订单 API + `alibaba.trade.getLogisticsTraceInfo.buyerView`。
- 指标：`实际发货时间 - 承诺发货时间`；`物流揽收时间 - 付款时间`；`TMOT 发货超时`；`CTMO 揽收超时`；超时率/平均时长（需要历史样本）。
- 边界：不要把“卖家填了物流单号”直接等同“物流已揽收”；官方文档本身说明物流信息可能延迟；项目模块 A 已知 CTMO 与 AI 横幅计数可能不一致，不用于自动决策。
- 与理赔分离：发货时效监控 ≠ 自动申请理赔；模块 A 的真实提交保持禁用。

### 7.3 第三阶段：官方开放平台（可选）

- 若有 1688 开放平台 appKey/secret、`access_token`、接口权限，可用 `alibaba.product.get` 作为结构化商品源；用 `alibaba.trade.getLogisticsTraceInfo.buyerView` 补订单物流。
- 但 `alibaba.product.get` 只能查自己产品；不适合替代“监控任意商品”；仍需保留页面采集 fallback 和 raw evidence。
- 当前项目“不依赖自建服务器”仍可保持；开放平台是外部官方 API，不是自建服务器，但会引入凭证与授权，需单独评审。凭证只存本地 `chrome.storage.local` 或安全环境，不写日志/文档/知识库。

---

## 8. 风险与限制

1. **字段不是官方稳定 API**：`window.context`/`shippingServices` 是页面内部结构；项目已有“页面结构变化报告适配问题”原则。需要 invalid/unknown 而不是静默产出。
2. **文案不可盲目归一**：“24小时发货”“48小时发货”“预计4小时发货，承诺15天发货”“预售15天”“找工厂”“尽快发货”“现货”不是同一种承诺；只保留 raw + 可靠数值。
3. **不同单位/来源不可混比**：`limitTimeDay`、`freightInfo.deliveryLimit`、`agreeDeliveryHours`、`delivery_days`、`expectSendHour`、`selectedStartQuantity` 必须分开。
4. **`expectSendHour` 语义待验证**：样例 A=11/B=4，同时页面有 16:00/17:00 付款截止；MVP 不用它告警。
5. **48h/24h揽收率语义**：是揽收率，不是发货准时率；24h/48h 不可混用；搜索列表无该字段，需逐商品详情。
6. **预估送达地址相关**：预计送达取决于收货地址、付款时间、物流模板；只记地区，不存完整个人地址；变化可能是地址变化而非卖家变化。
7. **官方 wiki 与实际页面不一致**：§4.2 的代发订单/近30天准时率来自官方 wiki，但当前商品页样例未读到；待实机复核。
8. **订单实际时效需授权与样本**：不能从商品页推断；物流轨迹可能延迟；项目模块 A 已知 CTMO 计数不一致问题。
9. **风控/登录**：只认可见拦截界面；登录失效/风控暂停并通知；绝不自动绕过；避免高频扫描。
10. **隐私**：不保存/输出订单号、手机号、完整地址、支付信息、Cookie/Token；只保存地区与公开商品字段。
11. **兼容**：新增 `SkuChangeType`/通知规则/DB 字段需向后兼容；旧快照 unknown；备份/恢复不丢数据。

---

## 9. 验收标准建议（若后续实现）

- [ ] 商品页承诺发货时间 raw text 与结构化字段正确提取；两类真实样例 A/B 回归通过。
- [ ] `hideDeliveryTime` / 缺字段 / 无法解析 / 非1件起订保障 → `null/unknown`，不判 0、不判变差。
- [ ] `limitTimeDay` / `freightInfo.deliveryLimit` / `agreeDeliveryHours` / `expectSendHour` 分开保存，来源路径可追。
- [ ] 48h/24h揽收率分开；`100.00% → 98.00%` 等变化可记录；缺失不当 0。
- [ ] 预估送达与承诺发货分开；地址相关变化单独标注。
- [ ] 首次扫描不通知；重复扫描不重复通知；known↔unknown 不误报 worsened。
- [ ] shipping 缺失不让 SKU 快照 invalid；不覆盖旧 shipping 基准；不覆盖/删除 SKU。
- [ ] 风控/登录失效不产生发货时效变化；可见拦截才判风控。
- [ ] 通知复用每商品汇总 + dedupe；桌面/Webhook 过滤规则向后兼容。
- [ ] DB/备份/恢复向后兼容；无敏感信息。
- [ ] `npm run typecheck`、`npm test`、`npm run build` 全过；单测覆盖解析/diff/unknown；真实页面复核记录。
- [ ] 不自动下单、不自动理赔、不绕过验证码/登录。

---

## 10. 待验证项（不能宣称已验证）

- `expectSendHour` 的精确语义；`handlingTime` 的精确语义；`orderCntLevelText`；`ptsOfferStepModels.selected`；`selectStartQuantity` 对保障的真实影响。
- `deliveryLimitText` 在所有类目/登录态/移动端是否稳定；`window.context` 是否所有页面主世界可读；是否所有商品都有 `shippingServices`。
- 48h揽收率/24h揽收率是否所有商品都显示；其分母/平台口径；“商家代发指标”是否等同卖家本店发货；是否随地区变化。
- 官方 wiki §4.2 的代发订单“实际发货时间/近30天平均/超时率/找供应商近30天准时率”在当前账号/页面是否可读；本会话未看到。
- 官方 `alibaba.product.get` 的 `handlingTime`/`deliveryLimit` 精确语义；未真实调用 API（无 appKey/secret/access_token）。
- `alibaba.trade.getLogisticsTraceInfo.buyerView` 的物流“揽件/揽收”remark 与实际卖家发货时间关系；未真实调用 API。
- `TMOT` 发货超时订单 DOM/数据；当前项目仅实测 CTMO。
- 具体赔付比例/上限；以 1688 官方最新规则为准。

---

## 11. 来源清单

### 官方 1688 来源

- `https://open.1688.com/api/apidocdetail.htm?aopApiCategory=product_new&id=com.alibaba.product%3Aalibaba.product.get-1` — 商品详情 API；只能查自己产品；`shippingInfo`/`saleInfo`。
- `https://open.1688.com/api/apidocdetail.htm?aopApiCategory=Logistics_NEW&id=com.alibaba.logistics%3Aalibaba.trade.getLogisticsTraceInfo.buyerView-1` — 订单物流轨迹（买家视角）；授权/权限/延迟。
- `https://open.1688.com/solution/solutionDetail.htm?solutionKey=1661394658769` — 图搜代发 `filter`：`shipInToday`、`shipIn24Hours`、`shipIn48Hours`、`getRate24HLv1/2` 等。
- `https://page.1688.com/html/daixiao/rule/buyer_2.html` — 代发市场买家规则；24/48/72小时发货延期赔。
- `https://page.1688.com/buyerprotection/buyer.html` — 买家保障；未按约定时间发货相关说明。
- `https://wiki.1688.com/zh/WKfpbyw3hcuwhs` — 一件代发查看供应商发货时效；页面标注 2026-06-17；含官方 wiki 对代发订单实际履约数据的说明（待复核）。
- `https://wiki.1688.com/zh/WKfzqmuny9enls` 等 1688 官方 wiki 发货规则页 — 作为辅助线索；具体赔付以官方最新规则为准（本文不作保证）。

### 本环境实测

- 2026-12-01 只读已登录浏览器检查 `https://detail.1688.com/offer/991485897552.html` 与 `https://detail.1688.com/offer/1075436278848.html`；读取 DOM + 内联 `window.context`/script；未提交表单；未记录隐私。
- 2026-12-01 检查 `https://s.1688.com/selloffer/offer_search.htm` 原生筛选；可见 `48H发货`、一件代发等；未据此推断逐商品字段。

### 项目内来源

- `Agent.md`（项目知识；注意仓库实际文件名是 `Agent.md`，不是 `AGENTS.md`）
- `taskbook.md`
- `docs/TECH_RESEARCH.md`
- `docs/1688_PAGES.md` §1/§4/§6/§7/§8
- `docs/COLLECT.md`
- `docs/PLAN.md`
- `src/pages/inject/sku-collector.ts`
- `src/pages/inject/collect-gift-detail.ts`
- `src/modules/sku/skuModel.ts`
- `src/modules/sku/monitor.ts`
- `src/modules/sku/compare.ts`
- `src/modules/sku/completeness.ts`
- `src/modules/sku/notifyRules.ts`
- `src/modules/sku/summary.ts`
- `src/modules/collect/pure.ts`
- `src/modules/claim/source.ts`
- `src/modules/claim/executor.ts`
- `src/common/types.ts`
- `src/common/db.ts`
- `src/common/notify.ts`
- `src/background/scheduler.ts`
- `src/background/tab-runner.ts`

---

## 12. 最终建议

1. **先确定监控目标**。若目标是“商品是否仍承诺 X 小时/N 天发货、承诺是否变化、保障是否变化、48h揽收率是否下降”，当前架构**足以实现**，建议做模块 B 增量 MVP。
2. **不要把“发货时效”简化成一个数字**。至少区分：原始文本、承诺发货时间、预计送达时间、24h/48h揽收率、晚发保障服务、实际订单发货时间、实际物流揽收时间。
3. **不要把未知当 0 或变差**。这是本项目已有原则，也是避免误报的关键。
4. **不要依赖第三方/非官方 API 或重放 mtop**。页面方案已有工程验证；官方开放平台可选，但需单独授权。
5. **实际发货时效是第二阶段**。需要订单级数据；当前商品页不能证明卖家实际准时；模块 A 的理赔框架不等于发货时效监控，且真实理赔提交保持禁用。
