// 新施設マップ: #bubble-data (配信パーシャル内) を読み、日本地図 SVG の周囲(海域)に
// 地方別フキダシをレール状に並べ、地方アンカーへ引き出し線で結ぶ。
// htmx でスライダー/絞り込み差し替えのたびに再描画する。
(function () {
  "use strict";

  var MAX_BUBBLES = 2;   // 1地方あたり地図に出すフキダシ上限 (残りは左リストへ / +N)

  // レール振り分け。左(日本海・西側)の先頭に北寄りの東北を入れ、上左の空きを埋める。
  var RAIL = {
    "北海道": "r", "関東": "r", "中部": "r", "四国": "r",
    "東北": "l", "近畿": "l", "中国": "l", "九州・沖縄": "l",
  };
  // レール: 右はコンテナ右端 / 左は左端にフキダシの端を固定し、海側へ伸ばす。
  // (中心固定だと幅広フキダシがコンテナを溢れるため端固定にする)
  var RAIL_X   = { r: 0.98, l: 0.02 };   // フキダシの端を固定する x (右=右端 / 左=左端)
  var LEADER_X = { r: 0.82, l: 0.18 };   // 引き出し線の地図側端 (見出しチップの内側付近)

  // 縦レイアウト (px)。レール内の押し下げ衝突解消に使う。
  var HEADER_H = 22, BUBBLE_H = 26, ROW_GAP = 4, GROUP_GAP = 14, MORE_H = 18;
  var MARGIN_Y = 8;

  function clamp(s, n) {
    if (!s) return "";
    return s.length > n ? s.slice(0, n) + "…" : s;
  }
  function shortDate(s) {        // "2026-05-30" -> "5/30"
    if (!s || s === "—") return "";
    var m = /^\d{4}-(\d{2})-(\d{2})/.exec(s);
    return m ? (parseInt(m[1], 10) + "/" + parseInt(m[2], 10)) : "";
  }

  function readData() {
    var el = document.getElementById("bubble-data");
    if (!el) return null;
    try { return JSON.parse(el.textContent); } catch (e) { return null; }
  }

  function currentDays() {
    var s = document.getElementById("days-slider");
    return s ? s.value : "3";
  }

  // 現在の絞り込み状態 (スライダーの hx-vals も参照する)。
  // opts に region/type を渡すとその軸だけ更新、未指定軸は現状維持。null/"" でクリア。
  function navigate(opts) {
    if (typeof htmx === "undefined") return;
    var st = window.__mapState || {};
    var region = ("region" in opts) ? (opts.region || "") : (st.region || "");
    var type   = ("type"   in opts) ? (opts.type   || "") : (st.type   || "");
    // 公開版 (静的): 地方の絞り込みは書き出し済みパーシャルをブラウザ側で絞るだけ (再取得しない)。
    if (isStatic() && type === (st.type || "")) {
      window.__mapRegion = region;
      render();
      return;
    }
    var url = "/map/topics?days=" + encodeURIComponent(currentDays());
    if (region) url += "&region=" + encodeURIComponent(region);
    if (type)   url += "&type="   + encodeURIComponent(type);
    htmx.ajax("GET", url, { target: "#map-pane", swap: "innerHTML" });
  }

  function colorRegions(regions, max, selected) {
    var svg = document.getElementById("japan-svg");
    if (!svg) return;
    var counts = {};
    (regions || []).forEach(function (r) { counts[r.region] = r.items.length; });
    svg.querySelectorAll("[data-region]").forEach(function (p) {
      var rg = p.getAttribute("data-region");
      var c = counts[rg] || 0;
      // 背景=原画 PNG。overlay polygon は白の半透明シェード。
      // 件数 0 → 0.55 (フェード強)、件数最大 → 0 (素のまま) で
      // 「活動の多い地方ほどはっきり見える」表現。
      var op = c === 0 ? 0.55 : Math.max(0, 0.35 - 0.35 * (max ? c / max : 0));
      p.setAttribute("fill-opacity", op.toFixed(2));
      p.classList.toggle("has-data", c > 0);
      p.classList.toggle("selected", !!selected && rg === selected);
    });
  }

  // 1地方ぶんの「グループ高さ」(見出し + フキダシ + 余り表示) を px で返す。
  function groupHeight(n) {
    var shown = Math.min(MAX_BUBBLES, n);
    var h = HEADER_H + shown * (ROW_GAP + BUBBLE_H);
    if (n > shown) h += ROW_GAP + MORE_H;
    return h;
  }

  function placeBubbles(regions) {
    var svg = document.getElementById("japan-svg");
    var layer = document.getElementById("bubble-layer");
    var leaders = document.getElementById("leader-layer");
    if (!svg || !layer) return;
    layer.innerHTML = "";
    if (leaders) leaders.innerHTML = "";

    var vb = (svg.getAttribute("viewBox") || "0 0 420 560").split(/\s+/).map(Number);
    var vbW = vb[2] || 420, vbH = vb[3] || 560;
    var H = layer.clientHeight || 1;

    // アンカー座標を引く小ヘルパ。
    function anchorOf(region) {
      var g = svg.querySelector('[data-region="' + region + '"]');
      if (!g) return null;
      return { cx: parseFloat(g.getAttribute("data-cx")),
               cy: parseFloat(g.getAttribute("data-cy")) };
    }

    // レールごとに、地方を cy 昇順 (北→南) に並べ、押し下げで重なりを解消して縦配置。
    ["l", "r"].forEach(function (side) {
      var groups = (regions || [])
        .filter(function (r) { return RAIL[r.region] === side && r.items.length; })
        .map(function (r) { return { r: r, a: anchorOf(r.region) }; })
        .filter(function (g) { return g.a; })
        .sort(function (a, b) { return a.a.cy - b.a.cy; });

      // クラスタを利用可能高さいっぱいに均等割り (justify)。先頭が必ず最上部に来て
      // 上左/上右が埋まる。cy 昇順なので引き出し線は交差しない。
      var n = groups.length;
      if (!n) return;
      var ghs = groups.map(function (g) { return groupHeight(g.r.items.length); });
      var sumH = ghs.reduce(function (a, b) { return a + b; }, 0);
      var avail = H - 2 * MARGIN_Y;
      var gap = Math.max(GROUP_GAP, (avail - sumH) / (n + 1));
      var top = MARGIN_Y + gap;
      groups.forEach(function (g, idx) {
        if (top + ghs[idx] > H - MARGIN_Y) top = H - MARGIN_Y - ghs[idx];  // 溢れ防止
        renderGroup(side, g.r, g.a, top, layer, leaders, H, vbW, vbH);
        top += ghs[idx] + gap;
      });
    });
  }

  function renderGroup(side, r, anchor, top, layer, leaders, H, vbW, vbH) {
    var railPct = RAIL_X[side] * 100;
    var rowY = top;

    // 地方見出しチップ (クリックでその地方に絞り込み)。引き出し線の着地点。
    var head = document.createElement("button");
    head.className = "map-region-head rail-" + side;
    head.setAttribute("data-region", r.region);
    head.title = r.region + " " + r.items.length + "件 — クリックで絞り込み";
    head.innerHTML = '📍' + r.region + ' <b>' + r.items.length + '</b>';
    head.style.left = railPct + "%";
    head.style.top = ((rowY + HEADER_H / 2) / H * 100) + "%";
    layer.appendChild(head);

    // 地方アンカー点 (引き出し線の根元 / クリックで絞り込み)。
    if (anchor) {
      var dot = document.createElement("button");
      dot.className = "map-anchor";
      dot.setAttribute("data-region", r.region);
      dot.title = r.region + " " + r.items.length + "件 — クリックで絞り込み";
      dot.style.left = (anchor.cx / vbW * 100) + "%";
      dot.style.top = (anchor.cy / vbH * 100) + "%";
      layer.appendChild(dot);
    }

    // 引き出し線: アンカー (cx,cy) → 見出しチップ内側端。leader-layer は
    // preserveAspectRatio="none" なので viewBox 座標が % と線形一致する。
    if (leaders && anchor) {
      var ln = document.createElementNS("http://www.w3.org/2000/svg", "line");
      ln.setAttribute("x1", anchor.cx);
      ln.setAttribute("y1", anchor.cy);
      ln.setAttribute("x2", LEADER_X[side] * vbW);
      ln.setAttribute("y2", (rowY + HEADER_H / 2) / H * vbH);
      ln.setAttribute("class", "leader-line");
      ln.setAttribute("vector-effect", "non-scaling-stroke");
      leaders.appendChild(ln);
    }

    rowY += HEADER_H + ROW_GAP;
    var shown = Math.min(MAX_BUBBLES, r.items.length);
    for (var i = 0; i < shown; i++) {
      var it = r.items[i];
      var b = document.createElement("a");
      b.className = "map-bubble rail-" + side;
      b.href = it.url || "#";
      b.target = "_blank";
      b.rel = "noopener";
      b.title = it.title || "";
      var d = shortDate(it.published_date);
      b.innerHTML = '<span class="be">' + (it.type_emoji || "·") + "</span>" +
                    '<span class="bt">' + clamp(it.title || "", 18) + "</span>" +
                    (d ? '<span class="bd">' + d + "</span>" : "");
      b.style.left = railPct + "%";
      b.style.top = ((rowY + BUBBLE_H / 2) / H * 100) + "%";
      layer.appendChild(b);
      rowY += BUBBLE_H + ROW_GAP;
    }

    if (r.items.length > shown) {
      var more = document.createElement("button");
      more.className = "map-more rail-" + side;
      more.textContent = "+" + (r.items.length - shown) + " 件";
      more.title = r.region + " の残り " + (r.items.length - shown) + "件";
      more.setAttribute("data-region", r.region);
      more.style.left = railPct + "%";
      more.style.top = ((rowY + MORE_H / 2) / H * 100) + "%";
      layer.appendChild(more);
    }
  }

  function fillOverflow(overflow) {
    var box = document.getElementById("overflow-box");
    if (!box) return;
    var items = (overflow && overflow[0] && overflow[0].items) || [];
    if (!items.length) { box.innerHTML = ""; box.style.display = "none"; return; }
    box.style.display = "";
    var html = '<button class="overflow-head" data-region="全国・その他">' +
               '🗾 全国・その他 <b>' + items.length + "</b>件</button>";
    html += '<ul class="overflow-list">';
    items.slice(0, 10).forEach(function (it) {
      html += '<li><a href="' + (it.url || "#") + '" target="_blank" rel="noopener">' +
              (it.type_emoji || "·") + " " + clamp(it.title || "", 26) + "</a></li>";
    });
    if (items.length > 10) html += '<li class="more">…他 ' + (items.length - 10) + "件</li>";
    html += "</ul>";
    box.innerHTML = html;
  }

  function isStatic() { return !!(window.APP && window.APP.STATIC); }

  // 公開版 (静的) 用: サーバ側 region 絞り込み (fetch_topics の list 側) をブラウザで再現する。
  // パーシャルは常に全地方入りで書き出してあり、ここで .region-group の表示を切り替え件数を直す。
  function applyRegionFilter(region) {
    var pane = document.getElementById("map-pane");
    if (!pane) return;
    var n = 0, hit = false;
    pane.querySelectorAll(".region-group").forEach(function (g) {
      var on = !region || g.getAttribute("data-jump") === region;
      g.style.display = on ? "" : "none";
      if (on) {
        hit = hit || !!region;
        var c = g.querySelector(".region-n");
        n += c ? (parseInt(c.textContent, 10) || 0) : 0;
      }
    });
    var head = pane.querySelector(".dist-count b");
    if (head) head.textContent = n;
    pane.querySelectorAll(".js-region").forEach(function (el) { el.remove(); });
    var jump = pane.querySelector(".dist-region-jump");
    if (jump) jump.style.display = region ? "none" : "";
    if (!region) return;
    if (head && head.nextSibling) {
      var f = document.createElement("span");
      f.className = "dist-filter js-region";
      f.textContent = " ／ 📍" + region + " で絞り込み中";
      head.parentNode.insertBefore(f, head.nextSibling.nextSibling);
    }
    var dh = pane.querySelector(".dist-head");
    if (dh) {
      var a = document.createElement("a");
      a.className = "dist-reset js-region";
      a.href = "#";
      a.textContent = "✕ 全て表示";
      a.addEventListener("click", function (e) { e.preventDefault(); navigate({ region: "" }); });
      dh.appendChild(a);
    }
    if (!hit) {
      var sc = pane.querySelector(".dist-scroll");
      if (sc) {
        var em = document.createElement("div");
        em.className = "dist-empty js-region";
        em.textContent = region + "にはこの期間に配信された話題はありません。";
        sc.insertBefore(em, sc.firstChild);
      }
    }
  }

  function render() {
    var data = readData();
    if (!data) return;
    if (isStatic()) {
      data.selected = window.__mapRegion || null;
      applyRegionFilter(data.selected);
    }
    // スライダーの hx-vals / 各操作のために現在の絞り込み状態を保持。
    window.__mapState = { region: data.selected || "", type: data.selected_type || "" };
    colorRegions(data.regions, data.max_region, data.selected);
    placeBubbles(data.regions);
    fillOverflow(data.overflow);
  }

  // クリック: 用途チップ (data-type) → 用途絞り込み / 地方系 (data-region) → 地方絞り込み。
  document.addEventListener("click", function (e) {
    var typeEl = e.target.closest("[data-type]");
    if (typeEl) {
      e.preventDefault();
      navigate({ type: typeEl.getAttribute("data-type") });  // "" でクリア
      return;
    }
    var t = e.target.closest("[data-region]");
    if (!t) return;
    if (t.tagName === "A") return;           // 記事リンクは除外
    var rg = t.getAttribute("data-region");
    if (rg) { e.preventDefault(); navigate({ region: rg }); }  // type は維持
  });

  // htmx 差し替え後 (#map-pane に bubble-data が入る) と初期ロードで描画。
  // レール配置はレイヤ高さに依存するので、リサイズ時も引き直す。
  document.body.addEventListener("htmx:afterSwap", function (e) {
    if (e.target && e.target.id === "map-pane") render();
  });
  window.addEventListener("resize", function () { render(); });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", render);
  } else {
    render();
  }
})();
