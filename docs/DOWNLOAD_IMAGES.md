# 铺货资料下载（popup「下载铺货资料」）

2026-11-29 新增。入口：1688 商品详情页 → 点击扩展图标 → 商品卡片第三个按钮。
把当前商品的**高清原图**打包成一个 ZIP 下载到浏览器下载目录：

```
下载/1688-<offerId>-铺货资料.zip
├─ 主图01.JPG … 主图NN.JPG        （按商品主图顺序）
├─ 详情图01.JPG … 详情图NN.JPG    （按详情内容出现顺序）
└─ SKU图01.JPG … SKU图NN.JPG      （按 SKU 规格顺序）
```

- 条目名格式 `图片类型+顺序号+大写扩展名`，如 `主图01.JPG`；序号从 01 起，与商品内顺序一致。
- 扩展名取图片真实格式（`.JPG` / `.PNG` / `.WEBP` / `.GIF`）；原图 ≤3MiB 时**不再二次压缩**（字节即 CDN 返回的最高清那一份、原格式）直接入包。超 3MiB 的主图/SKU 图压缩时**优先保留原格式**：PNG 先无损重编码、再逐步降尺寸保持 PNG，仍放不下才退回 JPEG（改名 `.JPG`）；JPEG 源按「保分辨率降质量→降尺寸」。详见下方「压缩与打包规则」与「PNG 高清原图可达性」。
- 同类 URL 保序去重；重名 ZIP 由 `conflictAction:'uniquify'` 自动加序号，不覆盖旧文件。

## 数据来源（真实页面实测，docs/1688_PAGES.md §4 / §8.3）

注入脚本 `src/pages/inject/download-images.ts` 在 **MAIN world** 读取 `window.context`：

| 类别 | 来源 | 高清字段 |
| --- | --- | --- |
| 主图 | `result.data.Root.fields.dataJson.images[]`，另有 `global.globalData.model.offerDetail.mainImageList[] / imageList[]` | `fullPathImageURI`（原图）；相对路径 `imageURI` 补 `cbu01.alicdn.com` |
| SKU 图 | `result.data.Root.fields.dataJson.skuModel.skuProps[].value[].imageUrl`，另有 `offerDetail.skuProps[]` | `imageUrl` 本身即原图 |
| 详情图 | `result.data.description.fields.detailUrl` → `var offer_details={"content":"<img src=...>"}` | `<img>` 的 `data-src`/`data-lazy-src`/`data-ks-lazyload` 优先、`src` 兜底；过滤 1×1 占位图 |

**明确剔除预览图**：`size220x220ImageURI`、`size310x310ImageURI`、`searchImageURI`、`summImageURI` 一律不取。
`toHighResUrl()` 还会去掉 `.220x220` / `_60x60q90` / `.search` / `.summ` 等已知预览后缀，`//` 协议相对地址补 `https://`；非 `alicdn.com` 域名或非图片扩展名丢弃并计入告警（不静默缺图）。

## 压缩与打包规则

- 阈值 `3 * 1024 * 1024` 字节（3 MiB）。**仅主图 / SKU 图** `>3MiB` 才压缩，详情图永不压缩。
- offscreen 文档在扩展自身上下文 `fetch(..., {credentials:'omit'})` 取字节（不受 1688 页面 CSP 约束），超限时用 DOM canvas 重编码：PNG 源优先保 PNG（原样/降尺寸），仍超限再退回 JPEG；JPEG 源先保持原始分辨率逐步降质量（0.92 → 0.5），仍超限再逐步降尺寸（0.85/0.72/0.6/0.5/0.42）。
- 必须压到 ≤3MiB 才收录；所有档位都达不到则跳过该图并在 popup 进度里给出明确失败原因，**不会把超尺寸图原样放进 ZIP**。
- `src/modules/downloadImages/zip.ts` 用 STORE 方式打包（图片本身已压缩，ZIP 层再压缩收益极小）：自实现 CRC32 + 本地头/中央目录/EOCD，UTF-8 中文名标志位，无第三方依赖。offscreen 生成 blob URL 交 SW 用 `chrome.downloads` 下载单个 ZIP——避免 data URL 在 MV3 SW 下载 API 上被截断的风险；下载启动后清理 blob URL 并关闭 offscreen 文档。
- 单张失败不影响整包：收录成功的图继续打完 ZIP，失败数与原因反映在 popup 进度里；全部失败则不下载。

## PNG 高清原图可达性（2026-11-29 研究）

- **能不能下载到 PNG 高清原图：能，但前提是卖家上传的就是 PNG。** `fullPathImageURI` 指向 `.png` 时即 PNG，`Content-Type: image/png`，我们**不再二次处理、原字节入包、命名 `.PNG`**。**不能从 JPEG 原图「变出」PNG 高清原图**——CDN 不做格式转换（实测：对 `.jpg` 原图追加 `.png`/`.webp` → 404；`?x-oss-process=image/format,png` → 被忽略仍返回 image/jpeg；`x-oss-process=image/format,jpg` 对 PNG 也无效）。
- **你在 1688 上看到的，不一定是原图。** 页面渲染的是 CDN 派生的缩略图/压缩图；即便是 `fullPathImageURI`，也是阿里云处理/重编码过的最高清那一份，**不保证与卖家上传的裸原始文件字节一致**。**请求更大尺寸不会放大**（`.2400x2400` → 1px 占位）。我们下载的是「CDN 上可得的最高清原图」，不是卖家硬盘里的未处理文件。（见下方真实商品实测。）
- **预览图不是原图**：`.220x220` / `.310x310` / `.search` / `.summ` 都是 CDN 派生缩略图；去掉这些后缀才是最高清那一份。剔除逻辑见 `toHighResUrl()`。
- **三个条件不可兼得（本商品 JPEG、但这是原理层面结论）**：PNG（无损）+ 高清原始分辨率 + 文件 ≤3MiB，在「高频噪声/超大 PNG」时无法同时满足。原因：PNG 无有损质量参数，要降体积只能降尺寸（丢「高清」）；保全分辨率则可能仍 >3MiB。现实中 1688 商品主图绝大多数本就是 JPEG，更少见 >3MiB PNG 主图。
- **实测（合成 3000×3000 8-bit 纯噪声 PNG，27MB，worst case）**：原样重编码 PNG 仍 ~31MB；降尺寸到 ~786×786 才 ≤3MiB（非高清）；转 JPEG 全分辨率 ~9MB，需降质量才 ≤3MiB。
- **真实商品实测（2026-11-29，curl + 登录态 Chrome 只读）**：
  - `detail.1688.com/offer/1099316833668.html`：商品图全 **JPEG**，主图原图 **800×800**（实测多张）；无 `.png`/`.webp` ibank 图。
  - `detail.1688.com/offer/991485897552.html`：商品图全 **JPEG**，主图原图 **1600×1600**，`fullPathImageURI` 无尺寸后缀；`gallery.fields.offerImgList` 为原图高清数组。同一张图五档对比：**原图 1600×1600/408KB**；`.310x310`→310²；`.220x220`→220²；`.search`→150²；`.summ`→100²。`.2400x2400` → 1px 占位；`.800x800` → 800² 可降尺寸。无 `.png`/`.webp` ibank 图。
  - 搜索页在**未登录 curl** 下被 `_____tmd_____/punish` 风控拦截；按项目红线**不做绕过**。**已改用登录态 Chrome（browse 只读开新标签）再跑 6 个商品**（搜索「礼品」取 1688 真实结果；不动用户原标签页）：`827117666422`（主图 7/SKU 2）、`1069404383285`（6/1）、`732090622530`（23/18）、`1054333331963`（46/41）、`903044652774`（13/11）、`1016408712506`（5/1）——**全部商品图与 SKU 图均为 JPEG，无 `.png`/`.webp`**；`fullPathImageURI` 均无尺寸后缀；详情图 `<img src>` 均 JPEG（部分带 `?__r__=` 时间戳，已确认 `.jpg` 判定不受影响）。`1054333331963` 主图原图 **1920×1920/718,883B**，`.310x310`→310²/45,506B。**累计 8 个真实商品，未发现任何 PNG 原图商品图**；「能下 PNG」仍以卖家是否真的上传 PNG 为准。
- **本项目的取舍**：先保格式/分辨率，再保体积。≤3MiB 的 PNG 原图始终以 PNG 下载；超 3MiB 的 PNG 主图/SKU **先试 PNG（保 PNG 但可能降尺寸），放不下才退回 JPEG 全分辨率降质量**。两条硬规则不变：主图/SKU 图最终文件 ≤3MiB；详情图不压缩。若你需要「PNG 高清原图」，最稳妥的是让卖家提供 ≤3MiB 的 PNG 原图。

## 进度

- 启动后 SW 立即回消息；offscreen 每处理完一张图回报一次，进度写入 `chrome.storage.session['downloadImages.progress']`，popup 存活时显示「打包中 N/M」。
- popup 关闭不影响打包与下载；**下载完成不再发桌面/Webhook 通知，也不再写日志**（用户要求），结束状态写入 `chrome.storage.session` 供 popup 显示。
- 防重：60 秒内重复点击被拒绝；若进度 `updatedAt` 超过 60 秒无进展（如 SW 被回收）则允许新任务抢占。详情接口错误与非 alicdn 丢弃数会进入 popup 进度（`progress.errors`）。
- offscreen 文档的 module script 是异步加载的：`createDocument()` resolve 后还要 `downloadImages.ping` 等到监听器注册（最多 3 秒），再发打包任务；打包消息无响应时重试 3 次。若仍失败，popup 进度会带上第一条具体错误原因（如 `offscreen 文档未就绪` / `HTTP 403` / `Could not establish connection`），便于定位。

## 权限变更

- `manifest.json` 新增 `downloads`（写文件）、`offscreen`（创建隐藏 DOM 页面）权限，以及 `*://*.alicdn.com/*`（取图片字节；`fetch` 一律 `credentials:'omit'`）。
- **坑（2026-11-29 实测）**：`chrome.offscreen` 必须在 manifest 声明 `offscreen` 权限，否则 SW 里是 `undefined`，调用即报 `Cannot read properties of undefined (reading 'hasDocument')` → 全部图片失败。另外 `chrome.offscreen.hasDocument()` 仅 Chrome 150+，本项目最低支持 120，统一改走 `chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})`（116+）。
- 无需页面声明式 content script：沿用项目约定，由 popup 按需 `executeScript` 注入（Edge 重载会重置站点授权，声明式注入不可靠）。

## 验证状态（2026-11-29）

- 本地：`npm run typecheck` 通过；`npm test` 全部通过（新增 17 例，含 ZIP 结构/CRC32/中文名解析）；`npm run build` 成功，注入与 offscreen 产物非空。
- **真实商品 `https://detail.1688.com/offer/1099316833668.html` 端到端（本地 Node 走同一套 pure/zip 代码 + 真实网络图片）**：主图 31 张、详情图 11 张、SKU 图 26 张全部 200 取回并成功打包；ZIP 共 68 条，`unzip -t` 无错误，Python `zipfile` 验证中文名与顺序正确（`主图01.JPG`…`主图31.JPG`、`详情图01.JPG`…`详情图11.JPG`、`SKU图01.JPG`…`SKU图26.JPG`），最大单图 446,882 字节（该商品无 >3MiB 图，压缩分支未被触发）。ZIP 保存在 `/tmp/opencode/1688-1099316833668-铺货资料.zip`。
- **扩展真实浏览器 E2E（headless Chromium + 解压加载本 dist）**：通过 popup 页直接发 `downloadImages.start`（payload 为上面真实商品数据），68/68 收录、`status=done`、`errors=[]`，无异常；修复前复现出的错误正是缺少 `offscreen` 权限导致的 `Cannot read properties of undefined (reading 'hasDocument')`。脚本在 `/tmp/opencode/e2e-extension.cjs`。
- **未验证（需用户重载扩展后实机点按）**：用户浏览器里 ZIP 文件的最终落盘位置、>3MiB 图的实际 canvas 压缩结果、Edge 授权重置后的注入。Agent 未代替用户重载扩展（会重置 1688 站点授权）。
- 版本号保持 `0.5.2`（未发布）；发版时需同步递增 `package.json` 与 `manifest.json`。
