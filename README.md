# AI 短劇目錄

整理 YouTube 上的 AI 短劇，可以搜尋、篩選和收藏，點選後到 YouTube 觀看。
它由兩部分組成：

- **資料管線**（`pipeline/`，Node.js）：透過 YouTube Data API v3 與頻道 RSS 整理出「劇 → 集」，輸出完整的 `data/catalog.json.gz`（給其他程式用，gzip 解壓後是一般 JSON），以及網頁用的分片：`data/top.json`（首屏，約 25 KB）、`data/index.json`（全部劇的列表欄位，背景載入）、`data/search.json`（搜尋補充，第一次搜尋才載入）、`data/d/<n>.json`（集數與說明，進入劇集頁才載入）。格式見 `pipeline/shards.mjs`。
- **PWA 前端**（`web/`）：純靜態網頁，以手機版面為主，可以加到 Android 主畫面。收藏和觀看紀錄只存在手機上。

GitHub Actions 每天跑一次管線，再把網站部署到 GitHub Pages。API Key 只放在 GitHub Secrets，不會出現在程式碼或網頁裡。

> 為什麼用 Node.js 而不是 Python：開發用的電腦沒有安裝 Python，但已經有 Node.js 20，GitHub Actions 也內建，所以兩邊用同一套工具。

---

## 目前採用的預設

| 項目 | 預設 | 修改方式 |
|---|---|---|
| 形式 | PWA 網頁，之後可以併入小說 App（讀同一份 `catalog.json.gz`） | — |
| 語言 | 只收中文（繁、簡） | `seeds.json` 的 `includeLanguages`；英文關鍵字已預先寫好，把 `enabled` 改成 `true` 即可 |
| 收錄範圍 | 所有看得出是劇情的短劇（集數、短劇、漫劇、全集等）；有 AI 訊號的會標上「AI」，介面可篩選 | `seeds.json` 的 `requireAI`；規則在 `pipeline/classify.mjs` |
| 觀看 | 點了跳到 YouTube App 或網頁播放，有播放清單的劇會自動連播 | — |
| 年齡限制內容 | 預設隱藏，可在「設定」打開 | App 內設定 |
| 使用對象 | 個人使用 | — |
| 每日配額預算 | 4,500 units（免費額度 10,000，與財經／旅行／時事目錄共用同一把金鑰）；搜尋最多佔 15% | `seeds.json` 的 `quotaBudget`、`searchBudgetShare` |
| 追蹤頻道 | `channels/` 資料夾的清單＋自動發現的頻道 | 見「頻道清單」 |

---

## 一、在電腦上試跑（Windows PowerShell）

先進到專案資料夾，然後執行：

```powershell
npm install
```

```powershell
npm test
```

### 用示範資料看畫面（不需要金鑰、不耗配額）

```powershell
npm run demo
```

```powershell
npm run serve
```

再用瀏覽器打開 http://127.0.0.1:8080/ 。

### 用真的 YouTube 資料試跑（會用到你的配額）

1. 在**你自己的** PowerShell 視窗輸入下面這行，再貼上 API Key。金鑰只存在這個視窗裡，關掉就消失，也不會寫進任何檔案：

   ```powershell
   $env:YT_API_KEY = Read-Host "請貼上 YouTube API Key"
   ```

2. 先用小額度試跑（上限 300 units＝2 次搜尋加上少量細節查詢）：

   ```powershell
   npm run build -- --budget 300
   ```

3. 執行完會顯示「配額用量」和收錄了幾部劇，然後用 `npm run serve` 預覽。

> 不要把金鑰貼進聊天、程式碼或任何檔案。如果不小心外洩，到 Google Cloud Console 刪除金鑰，再重新建立一把。
> 建議在 Cloud Console 的「憑證 → 編輯 API 金鑰 → API 限制」只勾選 **YouTube Data API v3**。

---

## 二、部署到 GitHub Pages（每日自動更新）

> ⚠️ 免費帳號的 GitHub Pages 需要**公開（public）repo**，而且網站網址任何人都能開啟（目錄內容是 YouTube 的公開資訊，金鑰放在 Secrets 不會公開）。如果想用私人 repo，可以改用 Cloudflare Pages（需要另外註冊 Cloudflare 帳號）。

1. **建立 repo**：在 GitHub 新增一個 repo（例如 `ai-drama-catalog`），把這個資料夾推上去（`main` 分支）。
2. **新增金鑰**：repo 的 **Settings → Secrets and variables → Actions → New repository secret**
   - Name：`YT_API_KEY`
   - Secret：貼上你的 API Key
3. **開啟 Pages**：**Settings → Pages → Build and deployment → Source** 選 **GitHub Actions**。
4. **第一次執行**：**Actions → 每日更新目錄 → Run workflow**，模式選 `online`，並勾選 `first_run`（之後都不用勾；找不到舊資料時預設會停下，避免清空目錄）。執行完成後，在「本次結果」步驟可以看到配額用量。
5. **手機安裝**：用 Android 的 Chrome 打開 `https://<你的帳號>.github.io/<repo 名稱>/`，點選單裡的「**加到主畫面**」或「安裝應用程式」。

之後每天台灣時間 17:00 會自動更新。修改 `web/`、`pipeline/` 或 `seeds.json` 並推送時，會用上次的資料重建網站，不會消耗 API 配額。

> GitHub 規定：公開 repo 連續 60 天沒有任何活動，排程會自動暫停。收到 GitHub 通知時，到 Actions 頁面重新啟用即可。

---

## 三、`seeds.json` 設定

| 欄位 | 說明 |
|---|---|
| `quotaBudget` | **每天**（太平洋時間，YouTube 額度重置的時區）最多用多少 units，同一天跑好幾次會合計（預設 4,500；免費額度 10,000 由短劇 4,500、旅行 2,500、財經 1,000、時事 1,500 分用） |
| `searchBudgetShare` | 搜尋最多佔當天額度的比例（預設 0.15＝1,200 units＝12 次搜尋）。搜尋只用來找新頻道，追新片靠免費的 RSS |
| `maxSearchCalls` | 每天最多搜尋幾次（每次 100 units）。關鍵字每天輪替，不會每個都搜 |
| `reserveUnits` | 每一步都先保留這麼多額度；不夠就略過該步（下次再補），不會讓更新失敗 |
| `rssCatchUpPages` | 某頻道 RSS 的 15 支全是新片時，最多用上傳清單往回補幾頁（每頁 50 支、1 unit） |
| `keywords` | 搜尋關鍵字。`enabled: false` 代表不搜尋 |
| `firstRunLookbackDays` | 第一次執行時搜尋最近幾天的熱門影片 |
| `promoteMinVideos` | 一個頻道有幾支影片被收錄，就開始追蹤（之後用免費的 RSS 偵測新片） |
| `maxTrackedChannels` | 最多追蹤幾個頻道 |
| `seedChannels` | 一定要追蹤的頻道。可以填頻道 ID 或 YouTube 網址裡的 @代號，例如 `{"handle": "@YunqueDrama", "seedAi": true}`。`seedAi: true` 代表這個頻道全是 AI 作品，標題沒寫 AI 也收錄 |
| `requireAI` | `false`（預設）＝所有短劇都收錄，有 AI 訊號的標上「AI」；`true`＝只收 AI 短劇 |
| `aiImpliedWords` | 標題出現就視為 AI 作品的字詞（預設：漫劇、動態漫） |
| `deepSearch…` | 每隔幾天依觀看數往前翻幾頁搜尋，挖出較舊的熱門作品與新頻道 |
| `backfillPagesPerRun` | 每次最多往回抓幾頁追蹤頻道的上傳清單（每頁 50 支、1 unit），幾天內會把整個頻道補齊 |
| `blockedChannels` / `blockedWords` | 黑名單：頻道 ID，以及標題含有就排除的字詞 |
| `includeLanguages` | 收錄的語言：`zh-Hant`、`zh-Hans`、`zh`（無法判斷繁簡）、`en`、`ja`、`ko` |
| `refreshAfterDays` | 影片資料超過幾天就重新取得（YouTube 開發者政策要求 30 天內刷新或刪除） |

每天的額度分配大約是：搜尋 ≤ 1,200（新頻道來源）；RSS 檢查所有追蹤頻道 0；新頻道回填上傳清單與影片細節（每 50 支約 2 units）用掉其餘大部分；30 天刷新每天約 40–200。每次執行的 `data/meta.json` 會列出 `bySteps`（各步驟用量），state 裡的 `quotaHistory` 保留最近 30 次明細。

**暫時性錯誤會自動重試**（斷線、逾時、HTTP 5xx／429）：每個呼叫最多 4 次（搜尋 2 次），間隔約 2、4、8 秒，整次更新花在重試上的時間最多約 10 分鐘。每試一次都計入每日預算。額度用完、金鑰錯誤不重試。仍失敗就略過那一筆，連續 3 筆失敗則提早結束；已抓到的資料、翻頁進度和還沒取得細節的影片（state 的 `pending`）都會留到下次接著補。規則在 `pipeline/retry.mjs`，可用 `seeds.json` 的 `retry` 調整。

**存放方式**：Pages 每個網站上限 1 GB。網頁用不到的大檔以 gzip 存放：`data/state.jsonl.gz`（下次更新要用的狀態，一行一筆）與 `data/catalog.json.gz`。管線也讀得懂 2026-12-26 以前的 `data/state.json`。**不要把管線還原到這之前的版本**：舊版只認得 `state.json`，會找不到資料。

---

## 四、資料怎麼整理

1. **30 天刷新**：先做，確保符合開發者政策。
2. **追新片**：所有追蹤中的頻道用官方 RSS 偵測（免配額）；若某頻道的 15 支全是新片，才用上傳清單往回補。
3. **找新頻道**：少量關鍵字搜尋（每天輪替，最多佔額度 15%）。有影片被收錄的頻道就加入追蹤。
4. **補舊片**：新追蹤的頻道逐頁回填上傳清單（指定頻道、清單頻道優先）。影片細節用 videos.list 一次補 50 支。
5. **播放清單**：每 7 天檢查一次，集數有變才重抓。
6. **組成「劇」**：
   - 看起來是一部劇的播放清單：整份清單＝一部劇，清單順序＝集數。
   - 標題寫著「全集／一口氣看完」而且超過 20 分鐘：自成一部「合輯」。
   - 其他影片：從標題解析劇名和集數（`《劇名》第12集`、`EP12`、`(12/80)`、`第十二集`…），同頻道、同劇名的影片歸成一部。
7. **過濾**：排除教學、評測、新聞、reaction、太短的片段、預告和黑名單。
8. **去重**：每支影片只屬於一部劇。不同頻道的同名劇會互相標示「其他頻道的同名作品」。同名超過 30 部時視為通用字（例如 FULL、爆剧），不互相標示。
9. **刪除**：刷新時已刪除或轉成私人的影片會從目錄移除。

## 五、頻道清單（`channels/` 資料夾）

這個資料夾裡的頻道一律追蹤：每天用 RSS 看新片（免配額），第一次會往回補齊舊片。下次每日更新（台灣時間 17:00）生效。

**手機上加頻道**（GitHub App 或瀏覽器開 repo）：

1. 打開 `channels/manual.txt` → 右上角鉛筆（Edit）。
2. 一行貼一個頻道網址，例如 `https://www.youtube.com/@YunqueDrama`；也可以是頻道 ID（`UC` 開頭）。`#` 後面可寫備註。
3. 按 **Commit changes**。

**匯入訂閱清單（subscriptions.csv）**：

1. 用一個專門的 Google 帳號，在 YouTube 訂閱想追的短劇頻道。
2. 到 takeout.google.com → 只勾「YouTube 和 YouTube Music」→「所有 YouTube 資料」裡只勾「訂閱內容」→ 匯出，下載後解壓縮，找到 `subscriptions.csv`。
3. 到 repo 的 `channels` 資料夾 → **Add file → Upload files** → 上傳這個檔案（可改名，例如 `subs-2026-12.csv`）→ Commit。

> 這個 repo 是公開的，上傳的清單任何人都看得到，所以建議用專門的帳號，不要用自己的主帳號。

電腦上可以先檢查清單內容：`npm run channels`（列出解析到幾個頻道）、`npm run channels -- add <網址或ID>`（加到 manual.txt）。

## 六、合規

- 只透過官方 YouTube Data API 與 RSS 取得**公開的中繼資料**。不下載、不轉存影片，縮圖直接引用 YouTube 的網址。
- 影片一律在 YouTube 播放。設定頁附有 YouTube 服務條款與 Google 隱私權政策的連結。
- 不使用 yt-dlp 或爬蟲。

## 檔案結構

```
pipeline/   text.mjs（簡繁折疊、標題解析）  classify.mjs（分類規則）  assemble.mjs（組劇）
            update.mjs（每日更新流程）  youtube.mjs（API 用戶端、配額）  mock.mjs（示範資料）  run.mjs（命令列）
web/        index.html  app.js  style.css  sw.js  manifest.webmanifest  icons/
test/       單元測試（node --test）
seeds.json  關鍵字與設定
.github/workflows/daily.yml  每日排程＋部署
```
