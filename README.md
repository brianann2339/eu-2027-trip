# 德奧北義冬季行程規劃器（2026/12/23–2027/01/06）

純靜態互動式自由行規劃網頁（HTML + CSS + ES Modules，零建置依賴、系統字體瞬載），用於 **13 晚住宿｜15 個日曆日** 的兩人冬季行程自選、即時衝突檢查與餐廳訂位管理。

- **線上網址**：https://brianann2339.github.io/eu-2027-trip/
- **資料查核基準**：
  - 飯店房價與空房：`2026-12-28`（Hilton、GHA DISCOVERY、Booking.com、Villa dei Cedri、Comano 實測）
  - 懸崖教堂 `Santuario Madonna della Corona` 與冬季接駁規則：`2026-12-28`（ATV Linea 499 冬季時刻表）
  - 餐廳即時訂位空位：`2026-12-20`（2 位成人；OpenTable、TheFork、SevenRooms、Zenchef、ResDiary、Tablex Pro、MyRestoo、ATM 官網實測）
- **架構（主線 × Codex CLI × Claude CLI 討論收斂）**：
  - 3 視圖＋1 餐廳索引：`待辦與訂位`、`每日行程`、`餐廳索引`、`行程方案`
  - 常駐 15 格路線走廊條（換城日斜切雙色、交通軌、`12/27` 決策點、歐洲當地今日線）
  - 狀態分離：歷史快照（`12/20 實測` 線框標籤）與個人進度（實心膠囊：`未訂`／`已寄信`／`已訂妥`／`免訂`／`不去`）完全獨立儲存
  - 旅伴分享：`#plan=<Base64URL>` 僅編碼選項 ID（排除個人備註），匯入前必先顯示差異預覽
  - 人工訂位輔助：一鍵複製德文／義大利文雙人訂位信、`mailto:`、`tel:` 與外連回頁即問
  - 完整離線列印／存 PDF 樣式（`@media print`）

## 本地預覽

```bash
python3 -m http.server 8000
# 開啟 http://localhost:8000
```

## 檔案結構

- `index.html`：頁面骨架、路線走廊條、導覽與 Modal
- `styles.css`：莫蘭迪 × 展覽手冊色票、響應式與列印樣式
- `data.js`：唯讀原始事實庫（飯店、範本、15 日行程、27 筆餐廳卡片［24 家目標餐廳含兩處分館拆列＋1 家同頁附帶發現］、聖誕杯、12 地下古蹟、莫蘭迪四館、ZTL 車庫、待辦與未選取捨）
- `rules.js`：純函式規則引擎（歐洲時區判斷、快照天數、餐廳營業衝突、德／義文詢位信產生器）
- `store.js`：版本化 `localStorage`、安全套用範本與復原、URL hash 編解碼、JSON／Markdown 匯出
- `app.js`：渲染層與互動事件綁定

> 所有價格與空位均為指定查核日快照，實際金額、庫存與節慶營業時間以各官方訂位系統最終確認頁為準。
