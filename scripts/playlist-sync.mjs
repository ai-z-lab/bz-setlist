#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { loadBzData, playlistSignature, saveBzData, validateBzData } from "./lib/bz-data.mjs";
import { buildPlaylistPlan } from "./playlist-plan.mjs";
import { ARTIST_ALIASES, artistCandidates, isQuotaError, refreshYouTubeAccessToken, resumePlan } from "./lib/youtube.mjs";

const PROVIDERS = new Set(["spotify", "youtubeMusic"]);

function argValue(name, fallback = "") {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function normalize(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/official\s*(music\s*)?(video|audio)|lyrics?|mv|pv|hd|remaster(ed)?|full/gi, "")
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

function artistForShow(show) {
  if (show.tour === "TMG SAYONARA") return "TMG";
  if (show.tour === "INABA/SALAS 2025") return "INABA/SALAS";
  if (show.tour === "enV" || show.tour === "1CHANCE FESTIVAL 2026" || show.tour === "RADIO CRAZY 2026" || show.tour === "COUNTDOWN JAPAN 26/27") return "稲葉浩志";
  if (["FYOP+", "FYOP naked", "FYOP", "FYOD", "SHOWCASE", "ULTRA MISSION", "UNITE #01", "UNITE #02", "LIVE FRIENDS"].includes(show.tour)) return "B'z";
  return "";
}

function artistForTrack(show, song) {
  if (show.tour !== "TMG SAYONARA") return artistForShow(show);
  const covers = {
    "Wild World": "Mr. Big",
    "To Be With You": "Mr. Big",
    "(You Can Still) Rock in America": "Night Ranger",
  };
  return covers[song] || "TMG";
}

function artistAliases(artist) {
  return ARTIST_ALIASES[artist] || [artist];
}

function mapKey(artist, song) {
  return `${artist}\u0000${song}`;
}

function playlistTitle(show) {
  return `${show.tour} ${show.date} ${show.venue} セットリスト`.slice(0, 140);
}

function playlistDescription(show) {
  // 配信がなく代用・除外した曲は説明欄に書く。検索に使う識別子(marker)が切れないよう、注記側を削る
  const tail = marker(show);
  const notes = show.playlistNotes?.length ? `注：${show.playlistNotes.join("／")}。` : "";
  const head = `B'z Live Setlist DB 自動生成。${show.date} ${show.venue}。${notes}`;
  return `${head.slice(0, Math.max(0, 290 - tail.length))}${tail}`;
}

// 配信がなく除外した曲・別音源で代用した曲(track-mapの note)を、プレイリスト説明用の文にする
function trackNote(entry, song) {
  if (entry.skip) return `「${song}」は配信がないため除外`;
  return entry.note || "";
}

// ゲスト用は別の名前空間(bz-guest:)にして、本編の bz-setlist:<showId> と部分一致しないようにする
function marker(show) {
  return show.id.endsWith("::guest") ? `bz-guest:${show.id.slice(0, -"::guest".length)}` : `bz-setlist:${show.id}`;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 500) }; }
  if (!response.ok) throw new Error(`${options.method || "GET"} ${url} failed (${response.status}): ${JSON.stringify(body)}`);
  return body;
}

async function refreshSpotifyToken() {
  const required = ["SPOTIFY_CLIENT_ID", "SPOTIFY_REFRESH_TOKEN"];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Spotify credentials are not configured: ${missing.join(", ")}`);
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: process.env.SPOTIFY_REFRESH_TOKEN, client_id: process.env.SPOTIFY_CLIENT_ID });
  const result = await fetchJson("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  return result.access_token;
}

class SpotifyAdapter {
  constructor(token) { this.token = token; }
  headers(extra = {}) { return { Authorization: `Bearer ${this.token}`, ...extra }; }

  async resolve(song, artist, options = {}) {
    const aliases = artistAliases(artist).map(normalize);
    const wanted = normalize(song);
    const matches = (track) => {
      const name = normalize(track.name);
      const nameOk = name === wanted || (options.matchPrefix && wanted.length >= 4 && name.startsWith(wanted));
      return nameOk && track.artists?.some((item) => aliases.includes(normalize(item.name)));
    };
    // 短い曲名(例: Hi)は同名曲に埋もれるため、検索語を変えて複数ページ探す
    const queries = [`track:${song} artist:${artist}`, `${song} ${artist}`, `${song}`];
    for (const raw of queries) {
      for (const offset of [0, 10, 20]) {
        const body = await fetchJson(`https://api.spotify.com/v1/search?q=${encodeURIComponent(raw)}&type=track&limit=10&offset=${offset}&market=JP`, { headers: this.headers() });
        const items = body.tracks?.items || [];
        const found = items.filter(matches).sort((left, right) => (right.popularity || 0) - (left.popularity || 0))[0];
        if (found) return found.uri;
        if (items.length < 10) break;
      }
    }
    return "";
  }

  async findByMarker(value) {
    let url = "https://api.spotify.com/v1/me/playlists?limit=50";
    while (url) {
      const body = await fetchJson(url, { headers: this.headers() });
      const found = (body.items || []).find((item) => item.description?.includes(value));
      if (found) return { id: found.id, url: found.external_urls.spotify };
      url = body.next || "";
    }
    return null;
  }

  async listItems(id) {
    const uris = [];
    let url = `https://api.spotify.com/v1/playlists/${id}/items?limit=100`;
    while (url) {
      const body = await fetchJson(url, { headers: this.headers() });
      for (const item of body.items || []) { const uri = item.item?.uri || item.track?.uri; if (uri) uris.push(uri); }
      url = body.next || "";
    }
    return uris;
  }

  async create(show, uris) {
    let playlist = await this.findByMarker(marker(show));
    if (playlist) {
      const existing = await this.listItems(playlist.id);
      if (JSON.stringify(existing) !== JSON.stringify(uris)) await this.replaceItems(playlist.id, uris);
      // 代用・除外の注記を説明欄に反映する(注記がある場合だけ)
      if (show.playlistNotes?.length) await this.updateDescription(playlist.id, playlistDescription(show));
      return playlist.url;
    }
    const body = await fetchJson("https://api.spotify.com/v1/me/playlists", {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ name: playlistTitle(show), public: true, description: playlistDescription(show) }),
    });
    await this.addItems(body.id, uris);
    return body.external_urls.spotify;
  }

  async updateDescription(id, description) {
    await fetchJson(`https://api.spotify.com/v1/playlists/${id}`, {
      method: "PUT",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ description }),
    });
  }

  async addItems(id, uris) {
    for (let index = 0; index < uris.length; index += 100) {
      await fetchJson(`https://api.spotify.com/v1/playlists/${id}/items`, {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ uris: uris.slice(index, index + 100) }),
      });
    }
  }

  async replaceItems(id, uris) {
    await fetchJson(`https://api.spotify.com/v1/playlists/${id}/items`, {
      method: "PUT",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ uris: uris.slice(0, 100) }),
    });
    if (uris.length > 100) await this.addItems(id, uris.slice(100));
  }

  async replaceByUrl(url, uris, description = "") {
    const id = String(url).match(/playlist\/([A-Za-z0-9]+)/)?.[1];
    if (!id) throw new Error(`Invalid Spotify playlist URL: ${url}`);
    await this.replaceItems(id, uris);
    // 代用・除外の注記がある場合は、既存リンクの修復でも説明欄を更新する
    if (description) await this.updateDescription(id, description);
    return `https://open.spotify.com/playlist/${id}`;
  }
}

class YouTubeAdapter {
  constructor(token) { this.token = token; }
  headers(extra = {}) { return { Authorization: `Bearer ${this.token}`, ...extra }; }

  async resolve(song, artist) {
    if (process.env.YOUTUBE_AUTO_MATCH !== "true") return "";
    const query = encodeURIComponent(`${artist} ${song} official audio`);
    const body = await fetchJson(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=10&q=${query}`, { headers: this.headers() });
    const aliases = artistAliases(artist).map(normalize);
    const candidates = (body.items || []).filter((item) => {
      const title = normalize(item.snippet?.title);
      const channel = normalize(item.snippet?.channelTitle);
      return title.includes(normalize(song)) && aliases.some((alias) => title.includes(alias) || channel.includes(alias));
    });
    return candidates[0]?.id.videoId || "";
  }

  async findByMarker(value) {
    if (!this.playlists) {
      this.playlists = [];
      let pageToken = "";
      do {
        const tokenPart = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
        const body = await fetchJson(`https://www.googleapis.com/youtube/v3/playlists?part=snippet&mine=true&maxResults=50${tokenPart}`, { headers: this.headers() });
        this.playlists.push(...(body.items || []));
        pageToken = body.nextPageToken || "";
      } while (pageToken);
    }
    const found = this.playlists.find((item) => item.snippet?.description?.includes(value));
    return found ? { id: found.id, url: `https://music.youtube.com/playlist?list=${found.id}` } : null;
  }

  async listItems(id) {
    const ids = [];
    let pageToken = "";
    do {
      const tokenPart = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
      const body = await fetchJson(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(id)}&maxResults=50${tokenPart}`, { headers: this.headers() });
      for (const item of body.items || []) if (item.contentDetails?.videoId) ids.push(item.contentDetails.videoId);
      pageToken = body.nextPageToken || "";
    } while (pageToken);
    return ids;
  }

  // 途中で停止したプレイリストは不足分だけ追記し、曲順が異なる場合は触らない
  async create(show, videoIds) {
    let playlist = await this.findByMarker(marker(show));
    let existing = null;
    if (!playlist) {
      const body = await fetchJson("https://www.googleapis.com/youtube/v3/playlists?part=snippet,status", {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ snippet: { title: playlistTitle(show), description: playlistDescription(show) }, status: { privacyStatus: "public" } }),
      });
      this.playlists.push(body);
      playlist = { id: body.id, url: `https://music.youtube.com/playlist?list=${body.id}` };
      existing = [];
    }
    // 409/5xxなどの一時エラーは、一覧を読み直して実際の追加位置から再開する
    for (let attempt = 0; ; attempt += 1) {
      const plan = resumePlan(existing || await this.listItems(playlist.id), videoIds);
      existing = null;
      if (plan.action === "conflict") throw new Error(`YouTube marker exists with different contents: ${marker(show)}`);
      if (plan.action === "complete") break;
      try {
        await this.addItems(playlist.id, videoIds, plan.start);
        break;
      } catch (error) {
        if (attempt >= 3 || isQuotaError(error) || !/\((409|500|503)\)/.test(error.message)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
    let final = [];
    // 作成直後は一覧APIへの反映が遅れ404や件数不足になるため、少し待って再確認する
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try { final = await this.listItems(playlist.id); } catch (error) { if (!/\(404\)/.test(error.message)) throw error; }
      if (JSON.stringify(final) === JSON.stringify(videoIds)) break;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    if (JSON.stringify(final) !== JSON.stringify(videoIds)) throw new Error(`YouTube playlist verification failed: ${marker(show)}`);
    return playlist.url;
  }

  async addItems(id, videoIds, start = 0) {
    for (let position = start; position < videoIds.length; position += 1) {
      await fetchJson("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ snippet: { playlistId: id, position, resourceId: { kind: "youtube#video", videoId: videoIds[position] } } }),
      });
    }
  }
}

async function loadTrackMap(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return { version: 1, tracks: {} }; throw error; }
}

function playlistIdFromUrl(provider, url) {
  return provider === "spotify" ? String(url).match(/playlist\/([A-Za-z0-9]+)/)?.[1] : new URL(url).searchParams.get("list");
}

// 同じアーティスト・同じ曲順の公演で、既存プレイリストの中身（曲数・曲順・音源ID）が完全一致すれば共用する
async function findSharedPlaylist(data, provider, show, ids, adapter) {
  const signature = playlistSignature(data, show.id);
  const checked = new Set();
  for (const other of data.shows) {
    const url = other.playlists?.[provider];
    if (!url || other.id === show.id || checked.has(url) || artistForShow(other) !== artistForShow(show) || playlistSignature(data, other.id) !== signature) continue;
    checked.add(url);
    if (!adapter) return url;
    const items = await adapter.listItems(playlistIdFromUrl(provider, url));
    if (items.length === ids.length && items.every((id, index) => id === ids[index])) return url;
  }
  return "";
}

function applyLink(data, showIds, provider, url, { replace = false } = {}) {
  let changed = 0;
  data.shows = data.shows.map((show) => {
    if (!showIds.includes(show.id) || (show.playlists?.[provider] && !replace)) return show;
    changed += 1;
    return { ...show, playlists: { ...(show.playlists || {}), [provider]: url } };
  });
  return changed;
}

const indexFile = argValue("index", "index.html");
const mapFile = argValue("map", "data/playlist-track-map.json");
const reportFile = argValue("report", "playlist-sync-report.json");
const providerArg = argValue("provider", "both");
const providers = providerArg === "both" ? ["spotify", "youtubeMusic"] : [providerArg];
if (providers.some((provider) => !PROVIDERS.has(provider))) throw new Error(`Unsupported provider: ${providerArg}`);

const apply = hasFlag("apply");
const repairExisting = hasFlag("repair-existing");
const showIds = argValue("show-ids").split(",").map((value) => value.trim()).filter(Boolean);
const document = await loadBzData(indexFile);
const plan = buildPlaylistPlan(document.data, { tour: argValue("tour"), showIds, includeComplete: repairExisting });
const trackMap = await loadTrackMap(mapFile);
const adapters = {};
if (apply && providers.includes("spotify")) adapters.spotify = new SpotifyAdapter(await refreshSpotifyToken());
if (apply && providers.includes("youtubeMusic")) adapters.youtubeMusic = new YouTubeAdapter(await refreshYouTubeAccessToken());

// ゲスト付きの対バン公演のYouTube Music: 当日の演奏順（ゲスト → B'z）で1本のリストを作る。
// 通常の同期（定期実行・手動実行）からも呼ぶので、上限で止まった分は次回の実行で同じ内容のまま再開できる。
async function createCombinedYoutube(show, report) {
  if (!show?.guest?.songs?.length || show.playlists?.youtubeMusic || show.guest.playlists?.youtubeMusic) return;
  try {
    const mainSongs = document.data.setlists.filter((row) => row.showId === show.id).sort((a, b) => a.order - b.order).map((row) => row.song);
    const wanted = [
      ...[...show.guest.songs].sort((a, b) => a.order - b.order).map((row) => ({ artist: show.guest.artist, song: row.song })),
      ...mainSongs.map((song) => ({ artist: artistForShow(show), song })),
    ];
    const ids = [];
    const missing = [];
    for (const { artist, song } of wanted) {
      const id = trackMap.tracks[mapKey(artist, song)]?.youtubeVideoId;
      if (id) ids.push(id); else missing.push(`${artist} ${song}`);
    }
    if (missing.length) { report.unresolved.push({ showId: show.id, provider: "youtubeMusic", tracks: missing }); return; }
    if (!apply) { report.created.push({ showId: show.id, provider: "youtubeMusic", dryRun: true, tracks: ids.length }); return; }
    const url = await adapters.youtubeMusic.create({ ...show, tour: `B'z Presents ${show.tour} ${show.guest.artist}×B'z（当日の演奏順）` }, ids);
    show.playlists = { ...(show.playlists || {}), youtubeMusic: url };
    report.created.push({ showId: show.id, provider: "youtubeMusic", url, tracks: ids.length });
  } catch (error) {
    if (isQuotaError(error)) report.unresolved.push({ showId: show.id, provider: "youtubeMusic", reason: "YouTube APIの上限に達しました。上限が戻ってから再実行します", message: error.message });
    else report.errors.push({ showId: show.id, provider: "youtubeMusic", message: error.message });
  }
}

// 対バン公演: ゲストの曲とB'zの曲を、その日の演奏順（ゲスト → B'z）で1本のプレイリストにまとめる。
// 既存の本編リストの先頭にゲストの曲を足し、アプリのリンクを各サービス1つにする（ゲスト用リンクは外す）。
const batchForMerge = await readFile("data/playlist-batch.json", "utf8").then((text) => JSON.parse(text)).catch(() => ({}));
// data/playlist-batch.json の mergeGuest が true のときも同じ処理を行う（ワークフローを変えずに起動できるようにするため）
if (hasFlag("merge-guest") || (batchForMerge.mergeGuest === true && process.env.GITHUB_EVENT_NAME === "push")) {
  const mergeIds = showIds;
  if (!mergeIds.length) throw new Error("--merge-guest には --show-ids が必要です");
  const mergeReport = { created: [], reused: [], unresolved: [], merged: [], skipped: [], errors: [] };
  for (const showId of mergeIds) {
    const show = document.data.shows.find((item) => item.id === showId);
    const guestUrl = show?.guest?.playlists?.spotify;
    const mainUrl = show?.playlists?.spotify;
    if (!show?.guest) { mergeReport.skipped.push({ showId, reason: "ゲストの情報がありません" }); continue; }
    // Spotify: 本編リストの先頭にゲストの曲を足す
    if (providers.includes("spotify") && guestUrl && mainUrl) {
      try {
        const guestId = playlistIdFromUrl("spotify", guestUrl);
        const mainId = playlistIdFromUrl("spotify", mainUrl);
        const guestItems = apply ? await adapters.spotify.listItems(guestId) : [];
        const mainItems = apply ? await adapters.spotify.listItems(mainId) : [];
        // 読み取りが空のまま書き込むとリストが空になるため、どちらかが空なら中止する
        if (apply && (!guestItems.length || !mainItems.length)) throw new Error(`曲を読み取れないため中止しました（ゲスト${guestItems.length}曲・本編${mainItems.length}曲）。Spotifyは変更していません`);
        const alreadyMerged = guestItems.length && mainItems.slice(0, guestItems.length).join() === guestItems.join();
        if (apply && !alreadyMerged) {
          await adapters.spotify.replaceItems(mainId, [...guestItems, ...mainItems]);
          await adapters.spotify.updateDescription(mainId, `${playlistDescription(show)} 当日の演奏順（ゲスト ${show.guest.artist} → B'z）で1本にまとめています。`);
        }
        const ytm = show.guest.playlists?.youtubeMusic;
        if (apply) {
          show.playlists = { ...(show.playlists || {}), ...(ytm ? { youtubeMusic: ytm } : {}) };
          delete show.guest.playlists;
        }
        mergeReport.merged.push({ showId, provider: "spotify", guestTracks: guestItems.length, mainTracks: mainItems.length, alreadyMerged: Boolean(alreadyMerged), youtubeMusic: Boolean(ytm) });
      } catch (error) { mergeReport.errors.push({ showId, provider: "spotify", message: error.message }); }
    } else if (providers.includes("spotify") && !show.playlists?.spotify) {
      mergeReport.skipped.push({ showId, provider: "spotify", reason: "Spotifyのゲスト用または本編のリンクがありません" });
    }
    // YouTube Music: 当日の演奏順（ゲスト → B'z）で、最初から1本のリストを作る（既存のリンクがある公演は触らない）
    if (providers.includes("youtubeMusic")) await createCombinedYoutube(show, mergeReport);
  }
  if (apply && (mergeReport.merged.length || mergeReport.created.length)) {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    document.data.updated = today;
    document.data.updateHistory.unshift({ date: today, title: "対バン公演のプレイリストを1本に統一", items: [`ゲストとB'zの曲を当日の演奏順で通して聴けるよう、${new Set([...mergeReport.merged, ...mergeReport.created].map((item) => item.showId)).size}公演のプレイリストを1本にしました`] });
    validateBzData(document.data);
    await saveBzData(document, document.data);
  }
  await writeFile(reportFile, `${JSON.stringify({ generatedAt: new Date().toISOString(), apply, mode: "merge-guest", ...mergeReport }, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify({ apply, mode: "merge-guest", ...mergeReport }, null, 2)}\n`);
  process.exit(mergeReport.errors.length ? 1 : 0);
}

const report = { generatedAt: new Date().toISOString(), apply, provider: providerArg, tour: argValue("tour") || null, created: [], reused: [], unresolved: [], errors: [] };
let linkedShows = 0;
let quotaStopped = false;

for (const group of plan.groups) {
  const representative = group.shows[0];
  for (const provider of providers) {
    // ゲストが出る対バン公演のYouTube Musicは、ゲスト→B'zの1本を merge-guest モードで作る。ここでB'zだけのリストを作らない
    const targets = group.shows.filter((show) => (!show.playlists?.[provider] || repairExisting) && !(provider === "youtubeMusic" && document.data.shows.find((item) => item.id === show.id)?.guest?.songs?.length));
    if (!targets.length) continue;
    if (quotaStopped && provider === "youtubeMusic") {
      report.unresolved.push({ provider, group: group.id, shows: targets.map((show) => show.id), reason: "YouTube API quota exceeded; rerun after quota reset" });
      continue;
    }
    try {
      if (!artistForShow(representative)) {
        report.unresolved.push({ provider, group: group.id, shows: targets.map((show) => show.id), reason: "artist is not configured", tracks: group.tracks.map((track) => track.song) });
        continue;
      }
      const ids = [];
      const unresolvedSongs = [];
      const skippedSongs = [];
      const playlistNotes = [];
      for (const track of group.tracks) {
        const lookupArtist = artistForTrack(representative, track.song);
        const key = mapKey(artistForShow(representative), track.song);
        trackMap.tracks[key] ||= { artist: artistForShow(representative), lookupArtist, song: track.song };
        const entry = trackMap.tracks[key];
        const note = trackNote(entry, track.song);
        if (note) playlistNotes.push(note);
        // 音源が配信されていない曲は skip:true で除外する(プレイリストは配信されている曲だけで作る)
        if (entry.skip) { skippedSongs.push(track.song); continue; }
        const field = provider === "spotify" ? "spotifyUri" : "youtubeVideoId";
        let id = entry[field] || "";
        // 曲名の注記(共演・演出メモなど)や表記ゆれは lookupSong / lookupArtist で検索語だけ上書きする
        const searchSong = entry.lookupSong || track.song;
        const searchArtist = entry.lookupArtist || lookupArtist;
        // 本人名義の音源を優先し、見つからない場合だけ原曲アーティスト版を使う
        for (const candidate of id || !apply ? [] : artistCandidates(artistForShow(representative), searchArtist)) {
          id = await adapters[provider].resolve(searchSong, candidate, { matchPrefix: Boolean(entry.matchPrefix) });
          if (id) { trackMap.tracks[key][field] = id; break; }
        }
        if (id) ids.push(id); else unresolvedSongs.push(track.song);
      }
      if (skippedSongs.length) report.skipped = [...(report.skipped || []), { provider, group: group.id, songs: skippedSongs }];
      if (unresolvedSongs.length) {
        report.unresolved.push({ provider, group: group.id, shows: targets.map((show) => show.id), artist: artistForShow(representative), tracks: unresolvedSongs });
        console.log(`UNRESOLVED ${provider} ${group.id}: ${unresolvedSongs.join(" / ")}`);
        continue;
      }
      for (const targetShow of targets) {
        const show = playlistNotes.length ? { ...targetShow, playlistNotes } : targetShow;
        if (!apply) {
          const shared = show.playlists?.[provider] ? "" : await findSharedPlaylist(document.data, provider, show, ids);
          if (shared) report.reused.push({ provider, group: group.id, shows: [show.id], url: shared, dryRun: true, reason: "same setlist; shares the playlist after verifying its tracks" });
          else report.created.push({ provider, group: group.id, shows: [show.id], dryRun: true, repair: Boolean(show.playlists?.[provider]), tracks: ids.length });
          continue;
        }
        let url;
        if (show.playlists?.[provider] && provider === "spotify") {
          url = await adapters.spotify.replaceByUrl(show.playlists.spotify, ids, show.playlistNotes?.length ? playlistDescription(show) : "");
          applyLink(document.data, [show.id], provider, url, { replace: true });
        } else if (show.playlists?.[provider]) {
          report.reused.push({ provider, group: group.id, shows: [show.id], url: show.playlists[provider], reason: "existing playlist was not modified" });
          continue;
        } else {
          const shared = await findSharedPlaylist(document.data, provider, show, ids, adapters[provider]);
          if (shared) {
            linkedShows += applyLink(document.data, [show.id], provider, shared);
            report.reused.push({ provider, group: group.id, shows: [show.id], url: shared, reason: "identical tracks; shared existing playlist" });
            continue;
          }
          url = await adapters[provider].create(show, ids);
          linkedShows += applyLink(document.data, [show.id], provider, url);
        }
        report.created.push({ provider, group: group.id, shows: [show.id], url, repair: Boolean(show.playlists?.[provider]), tracks: ids.length });
      }
    } catch (error) {
      if (provider === "youtubeMusic" && isQuotaError(error)) {
        quotaStopped = true;
        report.unresolved.push({ provider, group: group.id, shows: targets.filter((show) => !report.created.some((item) => item.shows.includes(show.id) && item.provider === provider)).map((show) => show.id), reason: "YouTube API quota exceeded; rerun after quota reset", message: error.message });
        continue;
      }
      report.errors.push({ provider, group: group.id, shows: targets.map((show) => show.id), message: error.message });
    }
  }
}

// ゲスト付きの対バン公演のYouTube Music（B'zだけのリストは作らず、ゲスト→B'zの1本を作る）。対象は、同期の対象になった公演だけ
if (providers.includes("youtubeMusic") && !quotaStopped) {
  const planned = new Set(plan.groups.flatMap((group) => group.shows.map((show) => show.id)));
  const combinedReport = { created: report.created, unresolved: report.unresolved, errors: report.errors };
  for (const show of document.data.shows) {
    if (planned.has(show.id) && show.guest?.songs?.length) {
      await createCombinedYoutube(show, combinedReport);
      if (show.playlists?.youtubeMusic) linkedShows += 1;
    }
  }
}

// ゲスト出演分: show.guest {artist, songs, playlists}。同じツアー・同じゲストの公演は1本を共用する
const batchFile = await readFile("data/playlist-batch.json", "utf8").then((text) => JSON.parse(text)).catch(() => ({}));
const sameAsBatchShows = JSON.stringify([...showIds].sort()) === JSON.stringify([...(batchFile.showIds || [])].sort());
// 明示指定が無いとき、バッチのゲスト対象は「フィルタ無し」または「バッチ自身の showIds と同じ指定(pushで自動実行)」の場合だけ使う
const defaultGuestIds = !showIds.length || sameAsBatchShows ? batchFile.guestShowIds || [] : [];
const requestedGuestIds = (argValue("guest-show-ids") ? argValue("guest-show-ids").split(",") : defaultGuestIds).map((value) => value.trim()).filter(Boolean);
const tourFilter = argValue("tour");
const guestIds = requestedGuestIds.filter((id) => !tourFilter || document.data.shows.find((show) => show.id === id)?.tour === tourFilter);
const guestCreated = {};
for (const provider of guestIds.length ? providers : []) {
  for (const showId of guestIds) {
    const show = document.data.shows.find((item) => item.id === showId);
    const guest = show?.guest;
    if (!guest || guest.playlists?.[provider]) continue;
    if (quotaStopped && provider === "youtubeMusic") {
      report.unresolved.push({ provider, group: `guest:${showId}`, shows: [showId], reason: "YouTube API quota exceeded; rerun after quota reset" });
      continue;
    }
    const groupKey = `${show.tour}\u0000${guest.artist}\u0000${provider}`;
    try {
      let url = guestCreated[groupKey];
      if (!url) {
        const field = provider === "spotify" ? "spotifyUri" : "youtubeVideoId";
        const ids = [];
        const unresolvedSongs = [];
        const playlistNotes = [];
        for (const track of guest.songs) {
          const key = mapKey(guest.artist, track.song);
          trackMap.tracks[key] ||= { artist: guest.artist, lookupArtist: guest.artist, song: track.song };
          const entry = trackMap.tracks[key];
          const note = trackNote(entry, track.song);
          if (note) playlistNotes.push(note);
          if (entry.skip) continue;
          let id = entry[field] || "";
          if (!id && apply) {
            for (const candidate of artistCandidates(guest.artist, entry.lookupArtist || guest.artist)) {
              id = await adapters[provider].resolve(entry.lookupSong || track.song, candidate, { matchPrefix: Boolean(entry.matchPrefix) });
              if (id) { entry[field] = id; break; }
            }
          }
          if (id) ids.push(id); else unresolvedSongs.push(track.song);
        }
        if (unresolvedSongs.length) {
          report.unresolved.push({ provider, group: `guest:${showId}`, shows: [showId], artist: guest.artist, tracks: unresolvedSongs });
          console.log(`UNRESOLVED guest ${provider} ${showId}: ${unresolvedSongs.join(" / ")}`);
          continue;
        }
        if (!apply) { report.created.push({ provider, group: `guest:${showId}`, shows: [showId], dryRun: true, tracks: ids.length }); continue; }
        url = await adapters[provider].create({ ...show, id: `${show.id}::guest`, tour: `${show.tour} ゲスト ${guest.artist}`, playlistNotes }, ids);
        guestCreated[groupKey] = url;
        report.created.push({ provider, group: `guest:${showId}`, shows: [showId], url, tracks: ids.length });
      }
      if (url && apply) {
        guest.playlists = { ...(guest.playlists || {}), [provider]: url };
        linkedShows += 1;
      }
    } catch (error) {
      if (provider === "youtubeMusic" && isQuotaError(error)) {
        quotaStopped = true;
        report.unresolved.push({ provider, group: `guest:${showId}`, shows: [showId], reason: "YouTube API quota exceeded; rerun after quota reset", message: error.message });
        continue;
      }
      report.errors.push({ provider, group: `guest:${showId}`, shows: [showId], message: error.message });
    }
  }
}

if (apply) {
  await writeFile(mapFile, `${JSON.stringify(trackMap, null, 2)}\n`, "utf8");
  if (linkedShows) {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    document.data.updated = today;
    // showIds：アプリのお知らせで「押すとその公演へ飛ぶ」ために使う（本文に公演名が無いため）
    const linkedShowIds = [...new Set([...report.created, ...report.reused].filter((r) => r.url && !r.dryRun && r.reason !== "existing playlist was not modified").flatMap((r) => r.shows || []))].filter((id) => document.data.shows.some((show) => show.id === id));
    document.data.updateHistory.unshift({ date: today, title: "プレイリスト更新", items: [`${{ spotify: "Spotify", youtubeMusic: "YouTube Music" }[providerArg] || "Spotify / YouTube Music"} のプレイリストリンクを${linkedShows}公演分追加`], ...(linkedShowIds.length ? { showIds: linkedShowIds } : {}) });
    validateBzData(document.data);
    await saveBzData(document, document.data);
  }
}

report.linkedShows = linkedShows;
await writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
process.stdout.write(`${JSON.stringify({ apply, plan: plan.summary, linkedShows, created: report.created.length, reused: report.reused.length, unresolved: report.unresolved.length, errors: report.errors.length }, null, 2)}\n`);
if (report.errors.length) process.exitCode = 1;
