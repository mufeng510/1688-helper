# 1688 页面调研笔记（2026-11-14，真实登录态实测）

实测环境：用户 Chrome（已登录 1688 买家账号），中继/自动化由 browse 驱动。
测试期间仅做浏览与只读操作，测试订单为账号内已有的真实历史订单；页面未执行任何提交/修改操作。

## 1. 买家订单列表

- 入口：买家工作台 `https://work.1688.com/home/buyer.htm?_path_=buyer2017Base/2017buyerbase_trade/buyList`
  - 主页面嵌入订单列表 iframe：`https://trade.1688.com/order/buyer_order_list.htm?tracelog=work_2_m_buyList`
  - 实际 SPA：`https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html?tracelog=work_2_m_buyList&page=1&pageSize=10`
- 列表以 Lit Web Components + shadow DOM 渲染（`<app-root> > <order-list> > <order-item> > 各部件`）。
- 每个列表项含影子 DOM 内链：
  - 订单详情：`https://air.1688.com/app/ctf-page/trade-order-detail/index.html?orderId=<订单号>`
- 数据加载走 1688 内部 mtop 网关（POST，带服务端签名）：
  - `mtop.1688.trading.dataline.service` + serviceId `OrderListDataLineService.buyerOrderList`，param `{"page":1,"pageSize":10}`
  - 响应为双层嵌套 JSON（`data.data.result` 是字符串化 JSON），内含订单完整信息：orderId(`id`/`idStr`)、`gmtCreate`、`gmtPayment`、`orderEntries[]`（含 `skuId`? 不含skuId，含 spec 文本/价格/数量/`trackingNo`/售后标记 `afterSaleComplaintDoing` 等）、`buyerInfo.loginId` …
  - 该接口签名由页面自身 mtop 库（`lib-mtop/2.7.4/mtop.js`）在浏览器内完成，扩展**不应重放签名请求**，应走「后台标签 + 读页面数据」方案。
- 筛选条件（来自 `OrderQueryFilterDataLineService.getQueryFilterOptions`，`ORDER_LIST_PC_BUYER`）：
  - 订单状态 tradeStatusOptions：待付款 waitbuyerpay / 待发货 waitsellersend / 正常发货 deliveryGoodsNormal / **发货超时 TMOT** / 待收货 waitbuyerreceive / 已收货 confirm_goods_but_not_fund / 退款售后 dispute / 退款退货中 waitselleragree / 售后中 aftersale / 投诉中 toushu / 待评价 availableRemark / 交易成功 success / 交易关闭 cancel
  - 订单类型 orderTypeOptions：分销 fx / 淘宝代销 sp / 加工定制 custom_made / 极速收款 instant / 伙拼 hp / 内部商城 mall / 分销严选 jxhy / 一件代发 yjdf / 先采后付 xchf / 跨境直采 kjzc
  - 支付方式 tradeTypeOptions：支付宝 6 / 账期 10 / 分阶段 7 / 先采后付 shegou / 对公转账 mybank_eft / 银行转账 mybank_peft / 跨境宝 kjpay / 跨境直采 CROSS_BORDER_MYBANK
- 顶部视图 Tab：全部订单 / 常购 / 履约异常 / 售后待处理 / 复购合约；「履约异常」下有子 Tab：待收货 / 退款售后。
- **「揽收超时」的真实入口（2026-11-15 用户截图确认）：买家工作台 → 全部订单 →「待收货 127」下拉菜单 →「正常待收 127 / 揽收超时」**。即「待收货」状态下有一个子筛选下拉，可切换「揽收超时」视图；截图时「揽收超时」下无数据（0 笔）。该入口是理赔扫描模块 A 的正确切入点，不是 TMOT 筛选值，也不是「履约异常」Tab（两者是此前臆测，已被截图纠正）。
  - 实际 URL/控件参数待出现揽收超时订单后实测记录；在此之前不臆造筛选参数。
  - 已为该订单发现路径预留 `LiveOrderSource`（见 src/modules/claim/source.ts），未适配前明确返回空并记录日志。
- **未发现名称为「揽收超时」的订单状态值**；与揽收/发货超时相关的可见入口为「发货超时 TMOT」与「履约异常」视图。「去申请理赔」按钮只可能出现在符合理赔条件（48小时发货延必赔 / 揽收超时赔付等）订单的详情或列表项操作区，当前账号无此类订单，无法实测 DOM。**真实揽收超时订单相关 DOM 结构为真实页面依赖项，不得臆造。**
- 订单列表 URL 支持分页参数 `page` / `pageSize`。

## 2. 订单详情

- 新版详情（air.1688.com ctf trade-order-detail）：基础状态时间轴（待付款→待发货→待买家确认收货→交易成功）、订单信息/物流信息/交易方式三个 Tab、收货信息、卖家信息、货品表（含 7天无理由 / 极速退款 / 48小时发货 / 退货包运费 等保障标签）。
- 旧版页面（page.1688.com）已 404。
- 理赔入口不存在于普通已完成订单——符合预期。

## 3. 理赔（发起的理赔）

- 入口：买家工作台 → 退款维权管理 → **发起的理赔**：`https://work.1688.com/home/buyer.htm?_path_=buyer2017Base/2017buyerbase_trade/compensationBuyerList`
- 实际 iframe：`https://bao.1688.com/service/compensation/compensation_buyer_list.htm`
- 页面标题「我申请的理赔」；列结构：理赔编号 / 订单编号 / 申请时间 / 卖家 / 订单金额（元）/ 申请理赔金额（元）/ 放款方式 / 状态 / 操作；空状态「您暂无任何理赔」。
- （bao=保障/理赔子系统）

## 4. 商品详情页（detail.1688.com/offer/{id}.html）

- 页面为 SSR + React 应用，**所有 SKU 数据以内联 JSON 形式嵌在 `<script>` 中**（`window.contextPath` 开头的大段 JS，当前实测该内联脚本未被页面执行，`window.context` 为 undefined——疑似 CSP 阻止内联脚本）。
- 直接从 DOM 文本可提取关键模型（脚本文本本身即 JSON 拼装）：
  - `skuModel.skuProps`：规格维度数组，如 `[{"fid":404,"prop":"颜色","value":[{"name":"强磁塑胶黑色","imageUrl":"..."}, …]}]`（本例单维度 11 个值）
  - `skuModel.skuInfoMap`：键 = specAttrs（本例为单值名称如 `强磁塑胶黑色`；多维度商品大概率为逗号连接，需运行时按已知维度值拆分适配，**以真实多维度商品验证**）
    - 每个条目：`{ specId, skuId, specAttrs, price, discountPrice, canBookCount(库存件数), saleCount, isPromotionSku }`
- 渲染后的 DOM 中：SKU 行 `.expand-view-item`，标签 `.item-label`（title 为规格名），价格 `.item-price-stock`，库存为 `od-text[i18n="sku-stock"][data]`（data 为 JSON 数组如 `["99165", "件"]`）。
- **结论：采集器应优先解析内联 JSON（skuModel），DOM 行作为兜底/完整性校验。** 解析内联 JSON 不需要执行页面脚本，比依赖 `window.*` 更稳。
- 商品基本信息：标题在 `<title>`（含「 - 阿里巴巴」后缀）；1688 商品 ID = URL 中 offerId；公司名/主图等在 `window.context` 内联 JSON 的 `result.data.productPackInfo` / offer 字段中可解析。
- 风控页特征：baxia（`g.alicdn.com/sd/baxia/*`、`baxia-entry`、滑块 `baxia-dialog`）、被拦截时 `page.evaluate` 明显变慢/超时（实测遇到一次），可用于「风控/验证码」识别；成熟做法是同时扫描 DOM 关键词 + URL 特征 + 页面加载异常。
- 登录态判定：买家工作台/订单页能出现订单内容即为已登录；未登录会跳 `login.1688.com`。扩展可通过打开任一已登录页检查登录跳转来判断。

## 5. 对架构的影响

1. 一切采集走「后台标签页 + scripting.executeScript 读取页面（隔离世界即可读 DOM 与 script 文本）」，不走 SW 直接 fetch（避免签名/风控/CHIPS 分区 cookie 问题）。
2. 理赔扫描复用订单列表页；真实「揽收超时」入口 = 「待收货」下拉 →「揽收超时」（2026-11-15 截图确认），控件参数待真实订单验证。
3. 商品页 SKU 监控完全可行：内联 JSON 方案确定性高。

## 6. 真实环境验证记录（2026-11-15）

环境：用户 Chrome（已登录 1688 买家账号），扩展解压加载于 `/home/jerry/workspace/1688-helper/dist`（扩展 ID：`bjnbhbmdnhdnplflhmdbinflhdkfcine`）。

- **商品页**：`https://detail.1688.com/offer/991485897552.html`（强磁塑胶引磁片磁吸贴片magsafe无线充电宝伴侣手机壳磁吸引磁环）
- 首次扫描（10:56）：基准快照建立，11 个 SKU，`matchedBy: skuId` 解析路径生效，**不发通知**（符合首次只建基准规则）。
- 第二次扫描（10:58）：与基准对比，`changes: 0`，无变化，无通知（符合预期）。
- 连续失败计数验证：修复前因误判风控连续失败 2 次（UI 显示「2」）；修复后成功，计数清零（符合「成功后清零」规则）。
- 后台标签页机制验证：扫描时后台打开商品标签页 → 注入采集器 → 完成后自动关闭；用户当前标签页（买家工作台）全程未被抢占/刷新。

### 风控/验证码误判事故与修复

- 现象：所有商品扫描均失败，原因日志为「页面疑似风控/验证码拦截」。
- 根因：采集器把「页面 HTML 中出现 baxia 字样 + 存在 baxia 相关 DOM 节点」判定为风控；而 1688 商品页**始终**嵌入 baxia 反爬脚本与隐藏验证码容器，导致 100% 误判。
- 修复（src/pages/inject/sku-collector.ts）：只有**可见**的验证/拦截界面（`getBoundingClientRect` 有尺寸且非 display:none/visibility:hidden/opacity:0）、或 URL 为 punish/verify/captcha、或标题含「验证码/安全验证/滑块验证」时，才判定为风控。
- 验证：修复后同一商品扫描成功（见上）。**教训：风控识别必须基于「可见的拦截界面」，不能基于页面是否包含反爬脚本。**

## 7. 真实揽收超时订单实测（2026-11-15，另一买家账号）

环境：本机 Edge 浏览器（browse 扩展连接，账号已登录 1688 买家工作台，账号与用户 Chrome 不同）。页面操作均为**筛选与只读**；未点击任何提交/支付按钮。隐私（订单号、收货地址、手机号、支付宝交易号、金额）不写入本文档。

### 7.1 「揽收超时」入口 — 控件实测（2026-11-15 初识别 → 2026-11-16 实证复核）

- 位置：订单列表顶部「待收货 104」Tab（`.tab-sub-item`，Lit + shadow DOM）。
- **2026-11-16 实证**：「揽收超时」并不是点击「待收货」Tab 后的原地下拉，而是 `q-tooltip-content.tabs-tooltip`（常驻 DOM、`display:none`，quark hover tooltip）中的第二个 `.tooltip-tab`：`data-tracker` 尾缀 `_CTMO`，内含 `.tooltip-tab-text`=「揽收超时」+ `.tab-title-num`=计数（1）。另一项为「正常待收 N」（`_receiveGoodsNormal`）。
- **点击「揽收超时」会让订单列表 iframe 整页导航**到 `buyer-order-list.html?…&tradeStatus=CTMO&page=1&pageSize=…`——注入脚本的上下文随之销毁，**原地轮询必然失败**（2026-11-15/16 多轮扫描均报「未采集到任何 frame 结果」）。
- 扩展发现链（v0.5.0 重做）为**两阶段注入**：后台标签 → settle 12s → Phase A（`claim-finder.js`，所有 frame 注入）在列表 frame 里把 `tradeStatus` 参数置 `CTMO`、`page` 置 `1` 后 `location.assign`；Phase B（`claim-collector.js` 轮询，最多 ~18s）仅在 CTMO 视图提取，不做任何点击。非目标 frame 返回 `undefined`，跨进程传输后为 `null`，`injectIntoTab` 取「第一个非 null/undefined 的 frame 结果」。
- 渲染结构（筛选 CTMO 后，实测）：
  - 订单级：`.order-item-header`（`copy-to-clipboard` 元素 `text` 属性 = 订单号；`q-checkbox[data-tracker-args="orderId=..."]` 亦含订单号；`.order-time` 含下单时间）。
  - 商品级：`.order-item-entry`（`order-item-entry-product` 内商品链接 = 商品名；「颜色/尺码」叶子 = 规格；「理赔中」标记）。
  - 卖家：公司类后缀（有限公司/制衣厂…）链接文本，best-effort。
  - 页脚：「共 N 条」可与解析条数交叉校验；不一致即视为页面结构变更，**拒绝产出**。
- **列表渲染与计数交叉校验保留**：提取后页脚「共 N 条」与解析条数不一致即拒绝产出。CTMO 视图即「揽收超时」过滤结果，无需再与全量集合比对。
- 备注：AI 订单巡检横幅「N 笔揽收超时」（曾见 3 笔）与筛选 CTMO 结果数（1 笔）不一致，原因未确认；不以此数据做自动化决策。

### 7.2 理赔申请页（「去申请理赔 / 申请理赔」入口）

- 入口：订单详情页底部「48小时发货 订单承诺限时发货，延迟可理赔 **申请理赔**」，链接 `https://air.1688.com/app/ctf-page/compensation/service-compensation.html?orderId=<订单号>`。
- 该订单真实打开后页面文案（本次实测）：
  - 顶部提示条：「当前订单存在已申请（或系统自动判定产生）的理赔记录。点击查看」
  - 主区域：「未到承诺发货时间，暂不支持理赔」
  - 即**平台当前不受理手动申请**（48h 承诺时间未到），且该单已有理赔记录。
- 结论：`LiveClaimExecutor` 只做只读探测（has_record / not_yet / form_ready / blocked_unknown），一律映射为 `needs_human`；**绝不自动提交真实理赔**。

### 7.3 「我申请的理赔」列表（理赔结果回读数据源）

- 入口：work.1688.com `compensationBuyerList` → iframe `https://bao.1688.com/service/compensation/compensation_buyer_list.htm`（可直接打开，普通 `<table>`，9 列：理赔编号 | 订单编号 | 申请时间 | 卖家 | 订单金额（元） | 申请理赔金额（元） | 放款方式 | 状态 | 操作）。
- 状态列实测值：`理赔成功` / `理赔失败`（该订单 2026-11-15 申请、理赔失败、平台提示客服介入；同页另有 14 笔「理赔成功」）。
- 列表含 `订单金额` / `申请理赔金额`，可用于本地金额字段补缺（只补缺，不覆盖）。
- `resultSync.ts` 打开该页注入 `claim-result-list.js`，按 orderId 匹配本地记录更新 `resultStatus`：成功→`paid`，失败→`rejected`，处理/审核/介入→`processing`，未识别→`unknown`（绝不猜测）。

### 7.4 架构影响

1. 模块 A live 发现链 = **两阶段注入**（后台标签 → Phase A 导航 `tradeStatus=CTMO` → Phase B 轮询提取，非目标 frame 返回 null/空值被跳过）。其余 frame 不干活（返回空/风控壳）。
2. 验收口径：发现→去重→入队→executor 只读探测→`needs_human`/`rejected`→结果回读，全程不提交。**任何「真实提交」必须等平台可提交的真实场景 + 用户明确授权 + 单独评审。**
3. **端到端干跑已验证（2026-11-16，该 Edge + 1688-helper v0.5.0）**：扫描发现该笔揽收超时订单 → 去重入队（`claim.apply`）→ 只读探测 `has_record` → `needs_human`（禁止重复申请）→ 结果回读（「我申请的理赔」15 条中其一状态「理赔失败」→ `resultStatus=rejected`，`checked:15, updated:1`）→ 列表展示「平台驳回」；**再次扫描发现 0 笔、不重复入队**。全程未提交任何真实理赔。

---

## 8. 商品智能搜集相关页面实测（2026-11-29，用户 Chrome 登录态，只读浏览）

环境：用户 Chrome（已登录 1688 买家账号），browse 驱动，只开新标签页并只读浏览；未提交任何表单/订单，未改动用户原有标签页。仅记录页面结构与地区级别，不记录个人信息。

### 8.1 关键词搜索页（`s.1688.com/selloffer/offer_search.htm`）

- **编码**：搜索表单 `accept-charset="GBK"`，`keywords` 参数必须 GBK 编码（例「礼品」= `%C0%F1%C6%B7`；用 UTF-8 的 `%E7%A4%BC%E5%93%81` 会被读成乱码「绀煎搧」）。地区参数 `province` 用 UTF-8（例「浙江」= `%E6%B5%99%E6%B1%9F`）。
- **原生地区筛选**：`div[class*="areaFilter"]` → `div[class*="locationSelect"]`（显示「所在地区」）+ `div[class*="locationPanel"]`（默认 `display:none`）。面板两组：`div[class*="areaAll"]`（11 项：所有地区/江浙沪/华东区/华南区/华中区/华北区/海外/北京/上海/天津/重庆）+ `div[class*="provinceList"]`（30 项省级：广东/浙江/江苏/…/香港/澳门/台湾）。**实测只有这一层，没有省→市→区联动，也没有城市级选项**。点省级项（如 `provinceList > div:nth-child(2)`=浙江）后 URL 变为 `…&beginPage=1&province=<UTF-8>` 并刷新结果。
  - 影响：任务书「用户选择城市就按城市核对」在原生控件下无对应入口；适配层只能提供**省级/大区级**选择，发货地区核验按用户实际所选层级（省/大区）进行，详情可读到市级但不得据此宣称支持城市级筛选。不得自行硬编码省市数据。
- **原生起订量筛选**：`div[class*="quantityFilter"]` 输入框 + `a[class*="confirmBtnInner"]`（「确定」）→ URL 加 `quantityBegin=1`。**注意：开启后列表仍可见 `≥10个` 的档位文案**（`hoverPriceQty` 是最低价档位数量，不等于 MOQ），列表不能作为最终起购量依据。
- **结果卡片**：`div.gridCell[data-offer-grid-cell][data-offer-expose-id]` > `a[class*="offerCard"]`；offerId 在 `data-offer-expose-id` / `data-complete-offer-id`，也在 `data-aplus-report` 的 `object_id@`/`item_id@` 与 `area@<省份>`（列表初筛地区）。主图 `img[class*="mainImg"]`，标题在 `a` 文本，档位价 `div[class*="hoverPriceItem"]`（价 + `≥N个`），运费文本在卡片文本（如「运费3.5元」/「包邮」）。列表**没有** 48h 揽收率、小红书面单、发货地区（仅 `area@` 初筛）、图片相似度。
- **以图搜图入口**：搜索框旁 `div.image-input-button` → `input.image-file-reader-wrapper`（`accept=".jpg,.jpeg,.png,.bmp,.webp"`，`multiple`），文案「以图搜款」。上传后 `div.copy-image-container` 出现「搜索图片」按钮；点击后跳至 `air.1688.com/kapp/1688-search/pc-image-search/?tab=imageSearch&imageId=<id>&imageIdList=<id>&spm=…`。

### 8.2 以图搜图页（`air.1688.com/kapp/1688-search/pc-image-search/`）

- 结果卡：`div[data-tracker="offer"][class*="searchOfferWrapper"]`，`data-index`=平台原始排名，`data-renderkey` 尾部为 offerId；`data-aplus-report` 含 `object_id@<offerId>`、`price@<价格>`，以及 `sp_expo_data` 中的**真实相似度数值**：`aitheta_min_score`、`normalizationScore`（两者本例相同 0.1116…）、`cosScore`（0.944…）、`upSimScore`、`simPos`、`relevanceScores`。建议以 `normalizationScore`/`aitheta_min_score` 为平台相似度读数并保留原始字段名，不自行计算、不按排名伪造。
- 顶部模式 Tab：`nav[aria-label="图片搜索方式"]` → button「严格同款」/「找相似」（`data-aplus-report` 带 `tab_id=strict_same_style` 等）。平台原始顺序 = `data-index`。
- **一件代发**：`div[class*="bottomFilterOption"]`（第 3 项「一件代发」）点击后 URL 加 `&sortType=normal&offerTags=1988226`，控件类变 `selected--…` 且 `div.checkbox--…` 变 `checked--…`。另有「1件代发包邮」「包邮」「密文面单」等原生筛选，均应走平台控件。
- **小红书面单（图搜筛选器）**：`div[class*="configFilter"]`（「密文面单」）下拉含 抖音/快手/多多/**小红书**/淘宝/京东/微信小店面单；点「小红书面单」URL 加 `&tags=422978`。图搜卡片 `data-aplus-report` 不含该 tag（实测 60 卡 `swAbIds` 均无 422978），**列表卡无逐商品字段**。逐商品状态按用户 2026-11-29 指正改从**商品详情页的「密文代发」图标**读取（见 §8.3），不再依赖筛选集合推断。
- **翻页**：无限滚动，滚到底部由 60 条加载到 120 条（无「下一页」按钮）；以「滚动后卡片数不再增加」判定结果耗尽。
- 卡片可见字段：主图、标题、价格、MOQ 档位（如 `20+件 / 1件起批`）、运费文案（包邮/运费X元）、回头率、入驻年限、公司所在城市（列表初筛用）。**48h 揽收率与小红书面单均不在列表卡中**。

### 8.3 商品详情页字段（以 `detail.1688.com/offer/<id>.html` 为例）

- 页面结构：`window.context` 内联脚本在**主世界可读**（`window.context.result` 有 `data/global/hierarchy/…`）；但注入脚本按项目惯例仍优先解析脚本文本（隔离世界亦可），不依赖执行。
- 关键结构化路径（`result` 下）：
  - 起购量：`data.Root.fields.dataJson.orderParamModel.orderParam.beginNum`（实测 1）；`data.shippingServices.fields.startAmount`（1）；另有 `supportOnePieceRetail`（实测 false，语义待核，不单独据此判定）。
  - 单件有效价：`data.Root.fields.dataJson.skuModel.skuInfoMap[规格].price` / `discountPrice` / `priceAmount`（1），以及 `skuRangePrices`/`data.mainPrice.fields.priceModel.currentPrices` 的 `beginAmount`+`price`。页面显示的 `¥0.10~¥1.60` 是跨 SKU 区间，不能取最低数字当单件价。
  - 发货地区：`data.shippingServices.fields.location`（「浙江省金华市」）或 `freightInfo.location`；DOM `span.location`（「浙江金华」）。**详情页可达市级**。
  - 默认收货地址（仅地区）：`#shippingServices .cart-content a.recieve-address`（如「陕西西安」）；`freightInfo` 无成品运费数值，DOM `.service-item.split-border` 显示「运费¥1.8起」（「起」为起步价，需按本次核验实际展示记录，未知不得当 0）。
  - 48h 揽收率：**不在 window.context，在 DOM 表格**：`td.item-title`=「48h揽收率」的**下一个** `td.item-value`（如「100.00%」）；同表还有 24h 揽收率、近7天代发数量，勿混用。此值为商家代发指标（商品详情页实展示）。
  - **小红书面单（逐商品，2026-11-29 用户指正并实测确认）**：`div.od-consign-header` 内 `h1`=「密文代发」，`ul.consign-header-list > li > img[alt]` 列出平台图标，实测 alt 依次为 `淘宝(菜鸟)` / `拼多多` / **`小红书`** / `京东(无界面单)` / `抖音` / `快手`（见用户截图）。**有 `img[alt="小红书"]` 即支持小红书密文代发**；「密文代发」区块存在但无该图标 = 明确不支持；区块本身读取不到 = 未知。不要按商品标题/商家名推断。
  - **1 件价格（单件有效价）**：同一区块 `div.od-consign-content .od-consign-info .item-price.currency`（如 `¥16.80`，文案「1件价格」），比跨 SKU 价格区间（`¥14.85~¥54.45`）更贴近「一件购买实际适用价」；礼品搜集应优先采用此值并记录原始文本。
- 图片搜索结果的 48h 揽收率/小红书面单/1件价格**均不在图搜列表卡中**，需逐商品进详情页读取；仅图片相似度/排名/列表价/档位/包邮文案可从卡片获取。

### 8.4 对实施方案的约束

1. 关键词 `keywords` 用 GBK 编码；地区 `province`、一件代发 `offerTags=1988226`、小红书面单 `tags=422978`、`quantityBegin=1` 均走原生 URL 参数/控件。
2. 地区选择受原生控件限制：只能提供省级/大区级；市级核验在详情页做，但不得宣称支持城市级筛选。冲突已报告用户，按兼容方案处理。
3. 小红书面单逐商品状态从**详情页 `ul.consign-header-list img[alt="小红书"]`** 读取（有=支持；区块在但无该图标=不支持；读不到=未知）。图搜筛选器 `tags=422978` 只用于原生筛选，不用于逐商品判定。详见 §8.3。
4. 48h 揽收率需逐商品进详情页读 `td.item-title`=48h揽收率 的相邻 `td.item-value`；图搜列表无法提供，成本较高但正确性优先。
5. 后台标签上传本地图片的可行性需在实现阶段验证（本机 browse 用 CDP `DOM.setFileInputFiles` 等价能力上传成功；扩展侧拟用 MAIN world + DataTransfer/File 注入 `<input>` 并派发 change，需在真实页面复核）。
