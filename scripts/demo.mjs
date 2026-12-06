// Populate two demo boards through the REST agent API.
// Usage: node scripts/demo.mjs [baseUrl]
const BASE = process.argv[2] || 'http://127.0.0.1:7790';

async function call(path, method, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(data, null, 1)}`);
  return data;
}

const a = await call('/api/agent/register', 'POST', { session_id: 'demo-catalyst-0001', name: 'Claude · 觸媒實驗' });
await call('/api/agent/board', 'PUT', {
  title: '新型觸媒的合成實驗',
  subtitle: '第 3 輪：合成完成，等你決定下一步 · {pink:※ 爆炸注意!!}',
  status: 'waiting',
  layout: {
    areas: [
      'summary summary ask',
      'todo    stats   ask',
      'todo    prog    links',
    ],
    cols: ['1.3fr', '1fr', '1.2fr'],
    rows: ['auto', '1fr', '1fr'],
  },
  blocks: [
    { id: 'summary', type: 'callout', icon: '!', tone: 'yellow', md: '反應在 **82°C** 時產率最高，但第 2 批出現 ==劇烈放熱==。今晚前需要你決定 **是否加大批量**。剩餘時間 ((3 天))' },
    { id: 'todo', type: 'tasks', title: 'TODO', items: [
      { text: '試藥的訂購', state: 'done' },
      { text: '實驗報告', state: 'done' },
      { text: '燒杯清洗', state: 'doing', note: '剩 4 個' },
      { text: '跟教授的解釋', state: 'blocked', note: '等你提供說法' },
      { text: '放大到 50g 批量', state: 'todo' },
    ] },
    { id: 'stats', type: 'stats', title: '本輪結果', items: [
      { label: '產率', value: '71%', tone: 'green' },
      { label: '純度', value: '96.4%' },
      { label: '剩餘', value: '3 天', tone: 'pink', circle: true },
    ] },
    { id: 'prog', type: 'progress', title: '進度', items: [
      { label: '合成', value: 100, tone: 'green' },
      { label: '純化', value: 60, tone: 'yellow' },
      { label: '報告撰寫', value: 2, max: 5 },
    ] },
    { id: 'ask', type: 'choice', title: '今晚的晚餐投票', question: '順便決定一下，今晚吃什麼？', options: [
      { id: 'curry', label: '咖哩', desc: '正正一' },
      { id: 'ramen', label: '拉麵', desc: '正一' },
      { id: 'omurice', label: '蛋包飯', desc: '下' },
    ], allow_other: true },
    { id: 'links', type: 'links', title: '參考', items: [
      { label: '實驗紀錄 notebook', url: 'https://example.com/notebook', desc: '第 3 輪原始數據' },
      { label: '安全規範', url: 'https://example.com/safety' },
    ] },
  ],
}, a.token);

const b = await call('/api/agent/register', 'POST', { session_id: 'demo-refactor-0002', name: 'Codex · API 重構' });
await call('/api/agent/board', 'PUT', {
  title: 'Payment API 重構交接',
  subtitle: '已完成主要搬遷，以下是交接重點',
  status: 'working',
  layout: {
    areas: ['notes timeline', 'notes form', 'code form'],
    cols: ['1.4fr', '1fr'],
  },
  blocks: [
    { id: 'notes', type: 'text', title: '交接筆記', md: '## 做了什麼\n- 把 `PaymentService` 拆成 `Charge` / `Refund` 兩個模組\n- [x] 單元測試全綠（214 個）\n- [ ] 整合測試還差 webhook 部分\n\n## 要注意\n> 舊的 `/v1/pay` 端點仍保留，**下個月**才能移除。\n\n細節見 [設計文件](https://example.com/design)。' },
    { id: 'timeline', type: 'timeline', title: '今天', items: [
      { time: '09:10', text: '開始拆分模組' },
      { time: '11:40', text: '測試全綠', tone: 'green' },
      { time: '14:05', text: 'webhook 測試卡住', tone: 'red' },
    ] },
    { id: 'form', type: 'form', title: '需要你填', intro: '部署前請確認：', fields: [
      { id: 'env', label: '部署環境', type: 'select', options: ['staging', 'production'], required: true },
      { id: 'date', label: '預計日期', type: 'date' },
      { id: 'notify', label: '通知客服團隊', type: 'checkbox', default: true },
      { id: 'memo', label: '備註', type: 'textarea', placeholder: '有什麼要我注意的？' },
    ], submit_label: '確認' },
    { id: 'code', type: 'code', lang: 'bash', code: 'pnpm test -- --filter payment\npnpm run migrate:dry' },
  ],
}, b.token);

console.log('demo boards ready:', BASE);
