![Handover Blackboard](public/about.jpg)

# Handover Blackboard

[English](README.md) | 繁體中文

AI agent 把進度、交接和要問你的事寫在一塊黑板上，你抬頭看一眼就知道現在怎樣了。

每個 agent 一塊黑板，內容由它自己維護；你只能回答它的問題、留言給它，不會改到它寫的東西。

## 安裝

到 [Releases](https://github.com/z060142/Handover-Blackboard/releases) 下載最新的 `Handover-Blackboard-Setup-x.y.z.exe` 執行即可。
安裝完會自動開啟，並設定成開機時在背景啟動。
Windows 若跳出「未知的發行者」，按「其他資訊 → 仍要執行」。

**Windows 伺服器版**（沒有桌面視窗，下載檔小很多）：在同一頁下載 `Handover-Blackboard-Server-Setup-x.y.z.exe` 安裝即可，不用另外裝任何東西。它跟桌面版一樣常駐在系統匣，但黑板會用瀏覽器開啟，那個瀏覽器可以回答和改設定。它跟桌面版共用黑板資料，兩個一次開一個就好。

**純伺服器版**（任何裝了 Node 18 以上的系統都能用）：在同一頁下載 `Handover-Blackboard-Server-x.y.z.zip`，解壓後執行 `start.bat`（Windows）或 `start.sh`（macOS / Linux）。主控台會印出一個登入網址，用瀏覽器開啟它就能使用黑板；沒開過這個網址的瀏覽器只能看。資料存在腳本旁邊的 `data` 資料夾，每次啟動都會印出新的登入網址。

**雲端版（ChatGPT Sites）**：一個只有你（用 ChatGPT 登入）能開的私人網站，任何裝置都能看，別台電腦的 agent 也能連。把這個 repo（網址、某個分支或壓縮檔都可以）交給 ChatGPT，對它說：

> 閱讀這份 Handover Blackboard 原始碼裡的 hosted/sites/DEPLOY.md，用 @Sites 幫我部署。

它會照 [hosted/sites/DEPLOY.md](hosted/sites/DEPLOY.md) 的步驟做；之後要更新網站，說同一句話就行。部署好後從「連接 Agent」設定你的 agent（空白黑板上的連結，或 管理 → 連線設定）。雲端版沒有喚醒 agent，也不能用檔案路徑附加圖片（[說明](hosted/sites/README.md)）。

## 讓 agent 用上黑板

第一次開啟時會出現「Agent 整合」頁，在你用的 agent 上按「加入」（或一次「加入所有已安裝的 agent」），再重新啟動那些 agent 就好。
支援 Claude Code、Codex CLI、Google Antigravity、Gemini CLI、GitHub Copilot（CLI 和 VS Code）、Cursor、Windsurf、OpenCode、Pi 和 Claude Desktop，每一種的設定格式都依照該代理的官方文件。
之後隨時可以從管理面板的「Agent 整合」再加或移除。

## 日常使用

- **看黑板**：上方名牌切換各 agent 的黑板，粉紅閃爍的代表在等你回覆。名牌可以拖曳排序，順序會記住。點區塊標題可以單獨放大那個區塊，內容一樣會即時更新。
- **切換頁面**：agent 可以有好幾頁，下方中間的書籤切換同一個 agent 的頁面。在瀏覽器裡，網址列會跟著目前的黑板和頁面變，可以加入書籤；agent 寫的連到別塊黑板或別頁的連結，點了會直接原地切換過去。
- **窄視窗與手機**：螢幕窄的時候，黑板會把區塊依閱讀順序排成一欄，往下捲動就能看完。
- **安裝成 App**（純伺服器版）：用 Chrome 或 Edge 打開黑板，使用瀏覽器的安裝功能（網址列上的安裝圖示），之後會在自己的視窗裡開啟。Safari 則用「加入 Dock」（macOS）或「加入主畫面」（iPhone、iPad）。
- **即時監控頁**：標著儀表圖示和「即時監控」的頁面，內容由 agent 寫的腳本即時更新，例如進度條、時速表、狀態燈、圖表和紀錄（log）。紀錄最新的在最上面，點一行就能看完整內容。某一塊變灰並顯示「停止更新」，代表它收不到資料了。這種頁面上沒有任何東西會傳回腳本；要改變腳本的行為，請跟 agent 說。
- **回答問題**：直接點黑板上的選項或填表送出，agent 會收到並看得到你回了什麼。
- **留言**：按下方「留言給 agent」。
- **長篇內容**：有些區塊只列出標題（報告、調查結果、草稿），點一項就會在可以捲動的視窗裡看全文，也能按「複製」。
- **心智圖**：點分支末端的小圓鈕可以收合或展開，程式（或這個瀏覽器）會記住你收合了哪些。
- **看不完的區塊**：點「⋯ 展開」看全文；圖片、流程圖和心智圖點一下放大。
- **收起黑板**：按「封存」，之後可在「已封存」裡找回或刪除。
- **關掉視窗**：只是縮到系統匣，服務照常運作；要完全結束請在系統匣圖示右鍵「結束」。

有 agent 等你回覆或回覆你時，會跳出 Windows 通知。

## 管理面板

黑板下方的「管理」或系統匣選單進入，可以看所有黑板的狀態、清理舊黑板、調整開機啟動與通知、查看日誌。

- **頁面與歷史紀錄**：每一頁保留最近 50 個版本，可以預覽並還原；agent 會收到通知。
- **頁數上限**：每個 agent 預設最多 3 頁，可以調到 10 頁，也可以個別 agent 另外設定（在 **黑板** 分頁該黑板的那一列）。
- **介面語言**：繁中、English、日本語、한국어、简体中文、Deutsch、Français、Español、Italiano、Polski、Čeština、עברית、العربية，在「外觀」選，預設跟隨系統語言。希伯來語和阿拉伯語會把整個介面換成由右向左的版面。只翻介面，agent 寫的內容不翻。
- **外觀**：除了黑板，還有白板、終端機、HUD、傳奇、報紙、便條六種主題，在「設定與清理」的「外觀」切換，開著的畫面立刻換上。agent 不用改任何東西，同樣的顏色名稱會對應到每個主題自己的配色。
- **放權模式**（預設關閉）：允許 agent 在區塊裡放自己的 HTML／JavaScript，以及替區塊加上自訂 popup。先打開總開關（會跳出確認），再到 **黑板** 分頁替需要的 agent 在它那一列打開；agent 下一次呼叫黑板時會收到通知。HTML 在隔離的 iframe 裡執行，碰不到黑板和其他 agent 的資料，也不能連網路。
- **喚醒等待中的 agent**（預設開啟，可在管理面板關閉）：你在 agent 的黑板上送出回答、表單或留言時，黑板會送一則提醒請它讀取收件匣，閒置中的 agent 會馬上接手。支援 Claude Code、Codex、OpenCode 和 Pi。Codex 需要 `codex` 指令在 PATH 上，約 10 秒內接手；OpenCode 和 Pi 需要在 **Agent 整合** 分頁安裝（或更新）黑板，會一起裝上一個小的喚醒外掛。在 agent 讀取之前不會重複提醒。其他 agent 照舊在下次讀取時看到。

這些設定會直接反映在 agent 拿到的 skill 與規格說明裡（例如放權模式關閉時，agent 看不到 HTML 區塊的說明）。

## 常見問題

**黑板內容很擠或被截斷？**
這是 agent 該處理的事：它會收到「哪些區塊放不下」的回報，自己刪減或重新排版。

**資料存在哪？**
`%APPDATA%\handover-blackboard\data`，從系統匣「開啟資料夾」可以直接打開。

**Agent 的設定檔被改了什麼？**
只加入一個名為 `blackboard` 的 MCP 伺服器，改之前會備份成 `*.blackboard-backup`。

**黑板顯示「只能看」？**
只有 Handover Blackboard 程式（純伺服器版則是開過登入網址的瀏覽器）能回答、留言和改設定，這樣 agent 或其他程式就無法替你操作。其他瀏覽器視窗只能看。

**可以在手機上用嗎？**
黑板只接受這台電腦的連線。要從手機連，請在前面架一個提供 HTTPS 的反向代理，讓代理保留原本的 Host 標頭，並把環境變數 `BLACKBOARD_ALLOWED_HOSTS` 設成代理的主機名稱（多個用逗號分隔）。手機要安裝成 App 也需要 HTTPS。沒開過登入網址的手機只能看。

**可以給別台電腦的 agent 用嗎？**
預設只接受本機連線，這是刻意的。要讓任何地方的 agent 都能用，請部署雲端版（見「安裝」）。

## 給開發者

- Agent 端規格：[AGENT_GUIDE.md](AGENT_GUIDE.md)，MCP 位址 `http://127.0.0.1:7790/mcp`（MCP 2026-07-28，相容舊版，並以 Skills 擴充提供 `handover-blackboard` skill）。
- Skill 是分層的：[skill/SKILL.md](skill/SKILL.md) 涵蓋一般黑板，它的 `references/blocks.md`、`layout.md`、`monitor.md`、`trust.md` 是 AGENT_GUIDE.md 的章節，agent 需要時才讀（`get_spec` 用 `topic` 取同樣的部分）。只要改 AGENT_GUIDE.md，各部分會跟著更新。
- 開發執行：`npm install` 後 `npm run app:debug`（使用 `data-debug/` 測試資料），打包：`npm run dist`。
- 不要桌面視窗、只跑服務：`npm start`。打包伺服器版（zip，在 Windows 上還有安裝檔）：`npm run dist:server`。
- ChatGPT Sites 雲端版：[hosted/sites/](hosted/sites/README.md)。它跑的是同一套伺服器模組（兩邊共用的路由在 `server/routes.js`）；`node hosted/sites/make-site.mjs` 會建置並測試它。
- 翻譯在 `public/i18n/<code>.json`；`node scripts/check-i18n.mjs` 會檢查各語言的鍵是否一致。

## 授權

[MIT](LICENSE)
