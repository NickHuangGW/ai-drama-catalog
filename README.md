# AI 短劇目錄

整理 YouTube 上的 AI 短劇，可以搜尋、篩選和收藏，點選後到 YouTube 觀看。
它由兩部分組成：

- **資料管線**（`pipeline/`，Node.js）：透過 YouTube Data API v3 與頻道 RSS 整理出「劇 → 集」，輸出 `data/catalog.json`。
- **PWA 前端**（`web/`）：純靜態網頁，以手機版面為主，可以加到 Android 主畫面。收藏和觀看紀錄只存在手機上。

GitHub Actions 每天跑一次管線，再把網站部署到 GitHub Pages。API Key 只放在 GitHub Secrets，不會出現在程式碼或網頁裡。

> 為什麼用 Node.js 而不是 Python：開發用的電腦沒有安裝 Python，但已經有 Node.js 20，GitHub Actions 也內建，所以兩邊用同一套工具。

---

## 目前採用的預設

| 項目 | 預設 | 修改方式 |
|---|---|---|
| 形式 | PWA 網頁，之後可以併入小說 App（讀同一份 `catalog.json`） | — |
| 語言 | 只收中文（繁、簡） | `seeds.json` 的 `includeLanguages`；英文關鍵字已預先寫好，把 `enabled` 改成 `true` 即可 |
| 收錄範圍 | 所有看得出是劇情的短劇（集數、短劇、漫劇、全集等）；有 AI 訊號的會標上「AI」，介面可篩選 | `seeds.json` 的 `requireAI`；規則在 `pipeline/classify.mjs` |
| 觀看 | 點了跳到 YouTube App 或網頁播放，有播放清單的劇會自動連播 | — |
| 年齡限制內容 | 預設隱藏，可在「設定」打開 | App 內設定 |
| 使用對象 | 個人使用 | — |
| 每次執行的配額上限 | 3,000 units（每日免費額度 10,000） | `seeds.json` 的 `quotaBudget` |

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
4. **第一次執行**：**Actions → 每日更新目錄 → Run workflow**，模式選 `online`。執行完成後，在「本次結果」步驟可以看到配額用量。
5. **手機安裝**：用 Android 的 Chrome 打開 `https://<你的帳號>.github.io/<repo 名稱>/`，點選單裡的「**加到主畫面**」或「安裝應用程式」。

之後每天台灣時間 17:00 會自動更新。修改 `web/`、`pipeline/` 或 `seeds.json` 並推送時，會用上次的資料重建網站，不會消耗 API 配額。

> GitHub 規定：公開 repo 連續 60 天沒有任何活動，排程會自動暫停。收到 GitHub 通知時，到 Actions 頁面重新啟用即可。

---

## 三、`seeds.json` 設定

| 欄位 | 說明 |
|---|---|
| `quotaBudget` | 單次執行最多使用多少 units（預設 8,000，每日免費額度 10,000），到上限就停，已取得的資料照常輸出 |
| `maxSearchCalls` | 每次最多搜尋幾個關鍵字（每次 100 units） |
| `keywords` | 搜尋關鍵字。`enabled: false` 代表不搜尋 |
| `firstRunLookbackDays` | 第一次執行時搜尋最近幾天的熱門影片 |
| `promoteMinVideos` | 一個頻道有幾支影片被判定為 AI 劇，就開始追蹤（之後用免費的 RSS 偵測新片） |
| `maxTrackedChannels` | 最多追蹤幾個頻道 |
| `seedChannels` | 一定要追蹤的頻道。可以填頻道 ID 或 YouTube 網址裡的 @代號，例如 `{"handle": "@YunqueDrama", "seedAi": true}`。`seedAi: true` 代表這個頻道全是 AI 作品，標題沒寫 AI 也收錄 |
| `requireAI` | `false`（預設）＝所有短劇都收錄，有 AI 訊號的標上「AI」；`true`＝只收 AI 短劇 |
| `aiImpliedWords` | 標題出現就視為 AI 作品的字詞（預設：漫劇、動態漫） |
| `deepSearch…` | 每隔幾天依觀看數往前翻幾頁搜尋，挖出較舊的熱門作品與新頻道 |
| `backfillPagesPerRun` | 每次最多往回抓幾頁追蹤頻道的上傳清單（每頁 50 支、1 unit），幾天內會把整個頻道補齊 |
| `blockedChannels` / `blockedWords` | 黑名單：頻道 ID，以及標題含有就排除的字詞 |
| `includeLanguages` | 收錄的語言：`zh-Hant`、`zh-Hans`、`zh`（無法判斷繁簡）、`en`、`ja`、`ko` |
| `refreshAfterDays` | 影片資料超過幾天就重新取得（YouTube 開發者政策要求 30 天內刷新或刪除） |

每次執行的配額大約是：平日搜尋 18 × 100 ＝ 1,800，加上回填、播放清單和影片細節約 500–800，合計約 2,500；每週一次的深度搜尋日再多約 2,400。

---

## 四、資料怎麼整理

1. **找新內容**：用 `keywords` 搜尋最近的新影片（最花配額的部分）。
2. **追蹤頻道**：一個頻道有 2 支以上 AI 劇就開始追蹤。新片用 RSS 偵測（免配額），播放清單每天檢查一次，集數有變才重抓。
3. **組成「劇」**：
   - 看起來是一部劇的播放清單：整份清單＝一部劇，清單順序＝集數。
   - 標題寫著「全集／一口氣看完」而且超過 20 分鐘：自成一部「合輯」。
   - 其他影片：從標題解析劇名和集數（`《劇名》第12集`、`EP12`、`(12/80)`、`第十二集`…），同頻道、同劇名的影片歸成一部。
4. **過濾**：排除教學、評測、新聞、reaction、太短的片段、預告和黑名單。
5. **去重**：每支影片只屬於一部劇。不同頻道的同名劇會互相標示「其他頻道的同名作品」。
6. **30 天刷新**：超過 25 天的資料會重新取得；已刪除或轉成私人的影片會從目錄移除。

## 五、合規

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
