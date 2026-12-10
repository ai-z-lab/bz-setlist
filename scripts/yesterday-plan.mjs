// 「前日分を朝までに確定させる」ための段取りを決める。
// GitHub の定時実行は 1〜15時間ほど遅れて動く(2026-12 実測)。夜中0時ちょうどを狙った定時実行は
// 朝に間に合わないので、日中の定時実行で起動し、日本時間0時(UTC 15:00)を過ぎるまで待ってから取る。
// 使い方: node scripts/yesterday-plan.mjs  → {"day":"YYYY-MM-DD","waitSeconds":N,"skip":false} を出す
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const MAX_WAIT_SECONDS = 5 * 3600 + 40 * 60; // ジョブの上限(6時間)に収める

function jstDate(d) {
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// now の時点で「確定させる日」と「あと何秒待てば日本時間でその日が終わるか」
export function planYesterday(now = new Date()) {
  const jstHourNow = new Date(now.getTime() + 9 * 3600 * 1000);
  const today = jstDate(now);
  // 日本時間の日付が変わった直後〜昼(12時)までは「昨日」を取る。昼以降は「今日」が終わるのを待つ。
  if (jstHourNow.getUTCHours() < 12) {
    return { day: jstDate(new Date(now.getTime() - 24 * 3600 * 1000)), waitSeconds: 0, skip: false };
  }
  const end = new Date(`${today}T00:00:00+09:00`).getTime() + 24 * 3600 * 1000 + 2 * 60 * 1000; // 翌0:02
  const waitSeconds = Math.ceil((end - now.getTime()) / 1000);
  return { day: today, waitSeconds, skip: waitSeconds > MAX_WAIT_SECONDS };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(planYesterday()));
}
