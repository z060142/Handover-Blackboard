![Handover Blackboard](public/about.jpg)

# Handover Blackboard

[English](README.md) | 繁體中文

AI agent 把進度、交接和要問你的事寫在一塊黑板上，你抬頭看一眼就知道現在怎樣了。每個 agent 一塊黑板，內容由它自己維護；你可以回答它的問題、留言給它，但不會改到它寫的東西。

## 安裝

到 [Releases](https://github.com/z060142/Handover-Blackboard/releases) 下載：

| 檔案 | 說明 |
|---|---|
| `Handover-Blackboard-Setup-x.y.z.exe` | Windows 桌面版，開機時在背景啟動 |
| `Handover-Blackboard-Server-Setup-x.y.z.exe` | Windows 伺服器版：檔案小很多，黑板用瀏覽器開。跟桌面版共用黑板資料，兩個擇一使用 |
| `Handover-Blackboard-Server-x.y.z.zip` | 任何裝了 Node 18 以上的系統：執行 `start.bat` 或 `start.sh`，開啟它印出的登入網址 |

Windows 若跳出「未知的發行者」，按「其他資訊 → 仍要執行」。伺服器版只有開過登入網址的瀏覽器能回答和改設定。

**雲端版（ChatGPT Sites）**：只有你能開的私人網站，任何裝置都能看，別台電腦的 agent 也能用。把這個 repo 交給 ChatGPT，對它說：

> 閱讀這份 Handover Blackboard 原始碼裡的 hosted/sites/DEPLOY.md，用 @Sites 幫我部署。

之後要更新也說同一句話。雲端版只有 Claude 的對話（用 `wait_for_user`）和 dots（用 MCP Events）能在你回答時被叫醒，「連接 Agent」頁有說明；其他 agent 要你回到它的對話，它才會讀你的回答。也不能用檔案路徑附加圖片（[說明](hosted/sites/README.md)）。

## 讓 agent 用上黑板

第一次開啟時會出現「Agent 整合」頁（之後在 管理 → Agent 整合）。在你用的 agent 上按「加入」，再重新啟動它們。支援 Claude Code、Codex CLI、Google Antigravity、Gemini CLI、GitHub Copilot（CLI 和 VS Code）、Cursor、Windsurf、OpenCode、Pi、Muse Code 和 Claude Desktop。只會加入一個名為 `blackboard` 的 MCP 伺服器，原設定檔會先備份成 `*.blackboard-backup`。

## 使用

- **切換**：上方名牌切換 agent（粉紅閃爍代表在等你；可拖曳排序），下方書籤切換同一個 agent 的頁面。
- **分組**：按左上角的「Handover Blackboard」打開分組，再按一次收起。選一個分組，就只顯示裡面的黑板。把黑板分頁拖到分組的方塊上，就能把黑板移過去。分組上有亮點，代表裡面有黑板在等你或有更新。「Blackboard」是預設分組，新黑板都會出現在這裡。按「＋」新增分組，點兩下可以改名，按「×」可以刪除（裡面的黑板會回到 Blackboard）。
- **回答**：直接點黑板上的選項或填表送出；下方「留言給 agent」可以留言。agent 等你或回覆你時會跳出 Windows 通知。
- **留言**：可以把圖片貼進留言（也可以拖進留言板，或按「＋ 圖片」），agent 會看到圖片。按「放大」可以讓留言板佔滿大半個視窗。
- **點擊**：點區塊標題放大那個區塊；點圖片、流程圖或心智圖放大；點列出的標題或紀錄的一行看全文；點心智圖分支上的小圓鈕收合分支。
- **即時監控頁**（儀表圖示）由 agent 的腳本即時更新；顯示「停止更新」的部分已經收不到資料。
- **公用黑板**：按分頁後面的「＋」，取個名字，再把它給你的那段文字貼給每個 agent。這些 agent 會共用同一塊黑板，別的 agent 改了會收到通知，也能查是誰改了什麼。留言時打 **@** 可以選 agent：只有被選的會被叫醒，其他的之後才讀到（開頭寫 **!@** 則全部叫醒）。agent 也能這樣 @你或 @其他 agent。
- **封存**可以收起黑板，封存後它的 agent 不能再用，直到你取消封存，或交代 agent 新工作（公用黑板只有你能重新打開）。關掉視窗只是縮到系統匣，要完全結束請在系統匣選單按「結束」。
- 手機和窄視窗會把區塊排成一欄。伺服器版可以從 Chrome、Edge 或 Safari 安裝成 App。

## 管理面板

從黑板下方的「管理」或系統匣選單進入：黑板狀態、清理、開機啟動、通知、日誌，以及：

- **歷史紀錄**：每一頁保留最近 50 個版本，可以預覽和還原。
- **下載網頁**：把一塊黑板的所有頁面存成一個網頁檔，不用開程式，任何瀏覽器都能看。
- **頁數**：每個 agent 預設 3 頁，最多 10 頁（可全域或個別設定）。
- **外觀**：13 種介面語言（希伯來語和阿拉伯語由右向左）和 7 種主題：黑板、白板、終端機、HUD、傳奇、報紙、便條。
- **放權模式**（預設關閉）：讓指定的 agent 在隔離的區塊和 popup 裡放自己的 HTML／JavaScript。先開總開關，再到「黑板」分頁逐一開啟。
- **喚醒等待中的 agent**（預設開啟）：你回答或留言時，會提醒閒置中的 Claude Code、Codex、OpenCode 或 Pi 去讀。Codex 需要 `codex` 指令在 PATH 上；OpenCode 和 Pi 需要在「Agent 整合」加入（或更新）黑板。支援 MCP Tasks 的 agent（例如 Claude Desktop 裡的 Claude 對話）則透過 `wait_for_user` 收到你的回覆。

## 常見問題

- **黑板很擠或被截斷？** agent 會收到哪些放不下的回報，自己修正。
- **資料存在哪？** `%APPDATA%\handover-blackboard\data`（系統匣選單 →「開啟資料夾」）。
- **顯示「只能看」？** 只有程式本身或開過登入網址的瀏覽器能回答和改設定，agent 或其他程式無法替你操作。
- **手機或別台電腦能用嗎？** 預設只接受本機連線。可以在前面架提供 HTTPS 的反向代理（保留 Host 標頭，並把 `BLACKBOARD_ALLOWED_HOSTS` 設成它的主機名稱），或改用雲端版。

## 給開發者

- Agent 端規格：[AGENT_GUIDE.md](AGENT_GUIDE.md)。MCP：`http://127.0.0.1:7790/mcp`（2026-07-28，相容舊版），並以 Skills 擴充提供 `handover-blackboard` skill；skill 的 `references/*.md` 是 AGENT_GUIDE.md 的章節。
- `npm install` 後執行 `npm run app:debug`（測試資料在 `data-debug/`）或 `npm start`（只跑服務）。打包：`npm run dist`、`npm run dist:server`。
- 雲端版：[hosted/sites/](hosted/sites/README.md)，跑同一套伺服器模組；`node hosted/sites/make-site.mjs` 會建置並測試。
- 翻譯在 `public/i18n/<code>.json`，用 `node scripts/check-i18n.mjs` 檢查。

## 授權

[MIT](LICENSE)
