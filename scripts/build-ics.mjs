// 購読用のICSファイル(bz-*.ics)を index.html のデータから生成する。
// 使い方: node scripts/build-ics.mjs   (データを変えたら実行してコミットする。tests/ics-feeds.test.mjs が古さを検出する)
process.env.TZ = "Asia/Tokyo";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const FEEDS = [
  // アプリのカレンダーの分類タブ（calendarEventCategory）と同じ分け方にする
  { file: "bz-live.ics", name: "B'z ライブ日程", category: "live" },
  // チケットには入金期限を入れない（予定が増えすぎないように。入金期限は別のボタンで入れる。Issue #429、2026-12-29）
  { file: "bz-ticket.ics", name: "B'z チケット", category: "ticket", excludeTypes: ["payment_deadline"] },
  { file: "bz-payment.ics", name: "B'z 入金期限", types: ["payment_deadline"] },
  { file: "bz-goods.ics", name: "B'z グッズ", category: "goods" },
  { file: "bz-all.ics", name: "B'z すべて", category: null }
];

export function buildFeeds(htmlPath = path.join(root, "index.html")) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const m = html.match(/window\.BZ_DATA = (\{.*\});/);
  if (!m) throw new Error("window.BZ_DATA が見つかりません");
  const BZ = JSON.parse(m[1]);
  const a = html.indexOf("const CALENDAR_TYPE_LABELS");
  const b = html.indexOf("function calendarIcsExportableEvents");
  if (a < 0 || b < 0) throw new Error("ICS生成の関数が見つかりません");
  const api = new Function("data", html.slice(a, b) + ";return {calendarEvents, calendarIcsTiming, buildCalendarIcs, calendarEventCategory};")(BZ);
  const dtstamp = `${String(BZ.updated || "2026-01-01").replace(/-/g, "")}T000000Z`;
  // 購読で古い予定が散らからないよう、データの更新日の30日前以降のものだけ入れる(実行日に依存しない)
  const cutoff = new Date(`${BZ.updated || "2026-01-01"}T00:00:00+09:00`);
  cutoff.setDate(cutoff.getDate() - 30);
  const cutoffStr = cutoff.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const all = api.calendarEvents().filter(e => api.calendarIcsTiming(e) && (e.endDate || e.date) >= cutoffStr);
  const out = {};
  for (const f of FEEDS) {
    let events = f.category ? all.filter(e => api.calendarEventCategory(e) === f.category) : all;
    if (f.types) events = events.filter(e => f.types.includes(e.type));
    if (f.excludeTypes) events = events.filter(e => !f.excludeTypes.includes(e.type));
    out[f.file] = api.buildCalendarIcs(events, { name: f.name, dtstamp });
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const feeds = buildFeeds();
  for (const [file, text] of Object.entries(feeds)) {
    fs.writeFileSync(path.join(root, file), text);
    console.log(file, (text.match(/BEGIN:VEVENT/g) || []).length + "件");
  }
}
