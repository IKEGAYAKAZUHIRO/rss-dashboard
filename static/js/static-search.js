// 公開版 (GitHub Pages) のタブ③検索: 書き出し済みの search/manifest.json + 日別シャードを
// 取得してブラウザ内で正規表現照合する。対象は記事タイトルのみ (要約は公開しない方針)。
// 動的版 tab3_feeds.search_articles と同じ返却形 {ok, error, total, groups}。
window.APPSearch = (function () {
  "use strict";
  var MAX_PER_FEED = 800;   // 動的版 _SEARCH_MAX と同じ
  var loading = null;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // manifest: {generated_at, days:[{date, file, n}], feeds:[[name, url], ...]}
  // shard (取得日ごと): [[title, url, feedIdx, "YYYY-MM-DD HH:MM"], ...]
  function load() {
    if (loading) return loading;
    var base = window.APP.BASE + "search/";
    loading = fetch(base + "manifest.json").then(function (r) { return r.json(); }).then(function (m) {
      return Promise.all(m.days.map(function (d) {
        return fetch(base + d.file).then(function (r) { return r.json(); });
      })).then(function (shards) {
        var rows = [];
        shards.forEach(function (s) { rows.push.apply(rows, s); });
        // シャードは取得日ごとなので、記事の日時 (新しい順) で並べ直す (動的版と同じ並び)
        rows.sort(function (a, b) { return a[3] < b[3] ? 1 : a[3] > b[3] ? -1 : 0; });
        return { manifest: m, rows: rows };
      });
    });
    loading.catch(function () { loading = null; });
    return loading;
  }

  function run(q) {
    q = (q || "").trim();
    if (!q) return Promise.resolve({ ok: false, error: "検索語が空です", total: 0, groups: [] });
    var rx;
    try { rx = new RegExp(q, "iu"); }
    catch (e) { return Promise.resolve({ ok: false, error: "正規表現エラー: " + e.message, total: 0, groups: [] }); }
    return load().then(function (db) {
      var feeds = db.manifest.feeds, byFeed = {}, total = 0;
      db.rows.forEach(function (r) {
        if (!rx.test(r[0] || "")) return;
        total++;
        var f = feeds[r[2]] || ["—", ""];
        var key = f[1] || f[0];
        var g = byFeed[key] || (byFeed[key] = { feed_name: f[0] || f[1] || "—", feed_url: f[1] || "", n: 0, articles: [] });
        g.n++;
        if (g.articles.length < MAX_PER_FEED) g.articles.push({ title: r[0], url: r[1], published_at_jst: r[3] });
      });
      var groups = Object.keys(byFeed).map(function (k) { return byFeed[k]; })
        .sort(function (a, b) { return b.n - a.n || (a.feed_name < b.feed_name ? -1 : 1); });
      return { ok: true, error: null, total: total, groups: groups, manifest: db.manifest };
    }, function () {
      return { ok: false, error: "検索データの読み込みに失敗しました", total: 0, groups: [] };
    });
  }

  return { run: run, load: load, esc: esc };
})();
