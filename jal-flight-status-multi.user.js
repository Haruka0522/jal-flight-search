// ==UserScript==
// @name         JAL 国内線 運航状況 複数空港まとめ検索
// @namespace    https://github.com/Haruka0522/JAL_Schedule
// @version      1.0.0
// @description  JAL国内線の運航状況を「羽田発→全空港」や複数空港の一括検索で表示する。出発・到着の片側を固定し、もう片側を複数選択／全選択できる。
// @author       Haruka
// @match        https://www.jal.co.jp/jp/ja/flight-status/dom/*
// @match        https://www.jal.co.jp/jp/ja/other/weather_info_dom/*
// @icon         https://www.jal.co.jp/favicon.ico
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // ====== 設定 ======
  const API = 'https://www.jal.co.jp/fltInfoWeb/flt/get'; // 同一オリジンなのでCORSなしで叩ける
  const CONCURRENCY = 5; // 同時リクエスト数（サーバ配慮のため控えめに）

  // 全空港リスト（ページの<select>から動的取得し、取れない場合はこのフォールバックを使用）
  const FALLBACK_AIRPORTS = [
    ['CTS', '札幌(新千歳)'], ['OKD', '札幌(丘珠)'], ['RIS', '利尻'], ['MMB', '女満別'],
    ['AKJ', '旭川'], ['SHB', '根室中標津'], ['KUH', '釧路'], ['OBO', '帯広'],
    ['HKD', '函館'], ['OIR', '奥尻'], ['AOJ', '青森'], ['MSJ', '三沢'],
    ['AXT', '秋田'], ['HNA', '花巻'], ['SDJ', '仙台'], ['GAJ', '山形'],
    ['HND', '東京(羽田)'], ['NRT', '東京(成田)'], ['KIJ', '新潟'], ['MMJ', '松本'],
    ['KMQ', '小松'], ['FSZ', '静岡'], ['NGO', '名古屋(中部)'], ['NKM', '名古屋(小牧)'],
    ['ITM', '大阪(伊丹)'], ['KIX', '大阪(関西)'], ['UKB', '大阪(神戸)'], ['SHM', '南紀白浜'],
    ['TJH', '但馬'], ['OKI', '隠岐'], ['OKJ', '岡山'], ['IZO', '出雲'],
    ['HIJ', '広島'], ['UBJ', '山口宇部'], ['TKS', '徳島'], ['TAK', '高松'],
    ['KCZ', '高知'], ['MYJ', '松山'], ['FUK', '福岡'], ['KKJ', '北九州'],
    ['OIT', '大分'], ['NGS', '長崎'], ['TSJ', '対馬'], ['IKI', '壱岐'],
    ['FUJ', '五島福江'], ['KMJ', '熊本'], ['AXJ', '天草'], ['KMI', '宮崎'],
    ['KOJ', '鹿児島'], ['TNE', '種子島'], ['KUM', '屋久島'], ['KKX', '喜界島'],
    ['ASJ', '奄美大島'], ['TKN', '徳之島'], ['OKE', '沖永良部'], ['RNJ', '与論'],
    ['OKA', '沖縄(那覇)'], ['KTD', '北大東'], ['MMD', '南大東'], ['UEO', '久米島'],
    ['MMY', '宮古'], ['TRA', '多良間'], ['ISG', '石垣'], ['OGN', '与那国'],
  ];

  // ページの<select id="dep">から空港リストを取得（区切り"---"と重複を除去）。失敗時はフォールバック。
  function getAirports() {
    const sel = document.querySelector('#dep, select[name="DPORT"]');
    if (sel && sel.options.length > 5) {
      const seen = new Set();
      const list = [];
      for (const o of sel.options) {
        const v = (o.value || '').trim();
        const t = (o.text || '').trim();
        if (!v || v === '123' || t === '---' || /^[0-9]+$/.test(v)) continue; // 区切りを除外
        if (v.length !== 3) continue; // 空港コードは3文字
        if (seen.has(v)) continue;
        seen.add(v);
        list.push([v, t]);
      }
      if (list.length > 10) return list;
    }
    return FALLBACK_AIRPORTS;
  }

  const AIRPORTS = getAirports();
  const NAME = Object.fromEntries(AIRPORTS.map(([v, t]) => [v, t]));
  const nameOf = (code) => NAME[code] || code;

  // ====== ユーティリティ ======
  // タイムスタンプ "2026-06-05-06.35.00.000000" → "06:35"
  function hm(ts) {
    if (!ts) return '';
    const m = String(ts).match(/-(\d{2})\.(\d{2})\.\d{2}/);
    return m ? `${m[1]}:${m[2]}` : '';
  }
  function ymd(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }
  function dateLabel(date) {
    const w = ['日', '月', '火', '水', '木', '金', '土'][date.getDay()];
    return `${date.getMonth() + 1}/${date.getDate()}(${w})`;
  }
  // 同時実行数を制限して全タスクを処理
  async function runPool(items, worker, concurrency) {
    const results = new Array(items.length);
    let idx = 0;
    async function next() {
      while (idx < items.length) {
        const cur = idx++;
        try { results[cur] = await worker(items[cur], cur); }
        catch (e) { results[cur] = { error: e }; }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, next));
    return results;
  }

  // ====== API呼び出し ======
  // 1区間ぶんの運航情報を取得して、表示用の行配列に変換
  async function fetchRoute(dep, arr, searchDate) {
    const url = `${API}?indSearch=R&depAirportCode=${dep}&arrAirportCode=${arr}&indDate=D&searchDate=${searchDate}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    const j = await res.json();
    if (j.resultCode !== '00' || !Array.isArray(j.seglegData)) return []; // 直行便なし等
    const rows = [];
    for (const seg of j.seglegData) {
      const legs = Array.isArray(seg.flightData) ? seg.flightData : [];
      // 出発が dep の区間（無ければ最初の区間）を採用
      const leg = legs.find((l) => l.depAptCd === dep) || legs[0];
      if (!leg) continue;
      const fltNo = `${seg.paxAirlineCd3 || seg.airlineCd || ''}${String(seg.fltSerNo || '').replace(/^0+/, '')}`;
      const cancelled = seg.paxNskFlg === '1' || leg.paxNskFlg === '1';
      const delayed = leg.paxDlyFlg === '1';
      const rmk = [leg.paxRmk1Jp, leg.paxRmk2Jp].filter(Boolean).join(' / ');
      rows.push({
        dep: leg.depAptCd || dep,
        arr: leg.arrAptCd || arr,
        fltNo,
        std: hm(leg.paxStdLocalTs),
        atd: hm(leg.paxAtdLocalTs) || hm(leg.paxEtdLocalTs),
        sta: hm(leg.paxStaLocalTs),
        ata: hm(leg.paxAtaLocalTs) || hm(leg.paxEtaLocalTs),
        depSts: leg.paxDepStsJp || '',
        arrSts: leg.paxArrStsJp || '',
        gate: (leg.paxDepGate || '').trim(),
        tml: (leg.paxDepTmlJp || '').trim(),
        cancelled,
        delayed,
        rmk,
        sortKey: hm(leg.paxStdLocalTs) || '99:99',
      });
    }
    return rows;
  }

  // ====== UI ======
  const css = `
  #jalmx { position: fixed; top: 12px; right: 12px; z-index: 999999; width: 360px;
    max-height: 92vh; overflow: auto; background: #fff; color: #222; border: 1px solid #c00;
    border-radius: 10px; box-shadow: 0 6px 24px rgba(0,0,0,.25); font-size: 13px;
    font-family: -apple-system, "Hiragino Kaku Gothic ProN", sans-serif; }
  #jalmx .hd { background: #c00; color: #fff; padding: 8px 12px; font-weight: bold;
    border-radius: 9px 9px 0 0; display: flex; justify-content: space-between; align-items: center;
    position: sticky; top: 0; cursor: move; }
  #jalmx .hd button { background: transparent; border: 1px solid #fff; color: #fff;
    border-radius: 4px; cursor: pointer; font-size: 12px; padding: 1px 6px; }
  #jalmx .bd { padding: 10px 12px; }
  #jalmx label.row { display: block; margin: 6px 0 2px; font-weight: bold; }
  #jalmx select, #jalmx .multi { width: 100%; box-sizing: border-box; }
  #jalmx .multi { border: 1px solid #ccc; border-radius: 6px; max-height: 150px; overflow: auto;
    padding: 4px; }
  #jalmx .multi label { display: inline-block; width: 48%; font-weight: normal; cursor: pointer;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #jalmx .btns { margin: 6px 0; display: flex; gap: 6px; flex-wrap: wrap; }
  #jalmx .btns button, #jalmx .go { font-size: 12px; padding: 3px 8px; border-radius: 6px;
    border: 1px solid #999; background: #f4f4f4; cursor: pointer; }
  #jalmx .go { background: #c00; color: #fff; border-color: #c00; font-weight: bold;
    width: 100%; padding: 8px; font-size: 14px; margin-top: 8px; }
  #jalmx .seg { display: flex; gap: 6px; align-items: center; }
  #jalmx .seg select { flex: 1; }
  #jalmx .swap { width: 36px; flex: 0 0 auto; }
  #jalmx .status { margin-top: 8px; color: #555; }
  /* 結果テーブル */
  #jalmx-result { position: fixed; left: 12px; right: 12px; bottom: 12px; top: 12px;
    z-index: 999998; background: #fff; color: #222; border-radius: 10px;
    box-shadow: 0 6px 30px rgba(0,0,0,.35); display: none; flex-direction: column;
    font-family: -apple-system, "Hiragino Kaku Gothic ProN", sans-serif; }
  #jalmx-result .rhd { background: #222; color: #fff; padding: 8px 14px; display: flex;
    justify-content: space-between; align-items: center; border-radius: 10px 10px 0 0; }
  #jalmx-result .rhd input { padding: 4px 8px; border-radius: 6px; border: none; width: 220px; }
  #jalmx-result .rbd { overflow: auto; padding: 0; flex: 1; }
  #jalmx-result table { border-collapse: collapse; width: 100%; font-size: 13px; }
  #jalmx-result th, #jalmx-result td { border: 1px solid #e0e0e0; padding: 5px 8px; text-align: left;
    white-space: nowrap; }
  #jalmx-result th { background: #f0f0f0; position: sticky; top: 0; cursor: pointer; z-index: 1; }
  #jalmx-result tr.delayed { background: #fff3cd; }
  #jalmx-result tr.cancelled { background: #f8d7da; text-decoration: line-through; }
  #jalmx-result .close { background: #c00; color: #fff; border: none; border-radius: 6px;
    padding: 5px 12px; cursor: pointer; }
  #jalmx-fab { position: fixed; bottom: 16px; right: 16px; z-index: 999997; background: #c00;
    color: #fff; border: none; border-radius: 24px; padding: 10px 16px; font-weight: bold;
    cursor: pointer; box-shadow: 0 4px 12px rgba(0,0,0,.3); }
  `;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  // パネル本体
  const panel = document.createElement('div');
  panel.id = 'jalmx';
  panel.innerHTML = `
    <div class="hd">複数空港まとめ検索<span><button id="jalmx-min">_</button></span></div>
    <div class="bd">
      <label class="row">日付</label>
      <select id="jalmx-date"></select>

      <label class="row">出発空港</label>
      <div class="seg">
        <select id="jalmx-dep-mode">
          <option value="single">1空港のみ</option>
          <option value="multi">複数選択</option>
          <option value="all">全空港</option>
        </select>
        <button class="swap" id="jalmx-swap" title="出発と到着を入れ替え">⇅</button>
      </div>
      <select id="jalmx-dep-single"></select>
      <div class="multi" id="jalmx-dep-multi" style="display:none"></div>

      <label class="row">到着空港</label>
      <select id="jalmx-arr-mode">
        <option value="all">全空港</option>
        <option value="multi">複数選択</option>
        <option value="single">1空港のみ</option>
      </select>
      <select id="jalmx-arr-single" style="display:none"></select>
      <div class="multi" id="jalmx-arr-multi"></div>

      <button class="go" id="jalmx-go">検索する</button>
      <div class="status" id="jalmx-status"></div>
    </div>
  `;
  document.body.appendChild(panel);

  // 結果パネル
  const resultBox = document.createElement('div');
  resultBox.id = 'jalmx-result';
  resultBox.innerHTML = `
    <div class="rhd">
      <span id="jalmx-result-title">検索結果</span>
      <span>
        <input id="jalmx-filter" placeholder="便名・空港で絞り込み" />
        <button class="close" id="jalmx-result-close">閉じる</button>
      </span>
    </div>
    <div class="rbd"><table id="jalmx-table"></table></div>
  `;
  document.body.appendChild(resultBox);

  // 再表示用フローティングボタン
  const fab = document.createElement('button');
  fab.id = 'jalmx-fab';
  fab.textContent = '✈ まとめ検索';
  fab.style.display = 'none';
  fab.onclick = () => { panel.style.display = ''; fab.style.display = 'none'; };
  document.body.appendChild(fab);

  // ---- セレクト類を空港で埋める ----
  const optionHtml = AIRPORTS.map(([v, t]) => `<option value="${v}">${t} (${v})</option>`).join('');
  const depSingle = panel.querySelector('#jalmx-dep-single');
  const arrSingle = panel.querySelector('#jalmx-arr-single');
  depSingle.innerHTML = optionHtml;
  arrSingle.innerHTML = optionHtml;
  depSingle.value = 'HND'; // デフォルト羽田発

  function buildMulti(container, defaultChecked) {
    container.innerHTML =
      `<div class="btns">
        <button type="button" data-act="all">全選択</button>
        <button type="button" data-act="none">全解除</button>
        <button type="button" data-act="major">主要空港</button>
      </div>` +
      AIRPORTS.map(([v, t]) =>
        `<label><input type="checkbox" value="${v}"${defaultChecked.includes(v) ? ' checked' : ''}> ${t}</label>`
      ).join('');
    container.querySelectorAll('button[data-act]').forEach((b) => {
      b.onclick = () => {
        const boxes = container.querySelectorAll('input[type=checkbox]');
        const major = ['CTS', 'HND', 'NGO', 'ITM', 'KIX', 'FUK', 'OKA', 'SDJ', 'HKD', 'KOJ', 'NGS', 'KMJ'];
        boxes.forEach((cb) => {
          if (b.dataset.act === 'all') cb.checked = true;
          else if (b.dataset.act === 'none') cb.checked = false;
          else if (b.dataset.act === 'major') cb.checked = major.includes(cb.value);
        });
      };
    });
  }
  buildMulti(panel.querySelector('#jalmx-dep-multi'), ['HND']);
  buildMulti(panel.querySelector('#jalmx-arr-multi'), []);

  // ---- 日付セレクト（前日・当日・翌日±数日） ----
  const dateSel = panel.querySelector('#jalmx-date');
  const today = new Date();
  for (let off = -1; off <= 3; off++) {
    const d = new Date(today);
    d.setDate(d.getDate() + off);
    const label = off === 0 ? `当日 ${dateLabel(d)}` : off === -1 ? `前日 ${dateLabel(d)}` : off === 1 ? `翌日 ${dateLabel(d)}` : dateLabel(d);
    const o = document.createElement('option');
    o.value = ymd(d);
    o.textContent = label;
    if (off === 0) o.selected = true;
    dateSel.appendChild(o);
  }

  // ---- モード切り替え（single/multi/all で表示を変える） ----
  function bindMode(modeSel, singleEl, multiEl) {
    const apply = () => {
      const m = modeSel.value;
      singleEl.style.display = m === 'single' ? '' : 'none';
      multiEl.style.display = m === 'multi' ? '' : 'none';
    };
    modeSel.onchange = apply;
    apply();
  }
  bindMode(panel.querySelector('#jalmx-dep-mode'), depSingle, panel.querySelector('#jalmx-dep-multi'));
  bindMode(panel.querySelector('#jalmx-arr-mode'), arrSingle, panel.querySelector('#jalmx-arr-multi'));

  // 選択中の空港コード配列を返す
  function pick(mode, singleEl, multiEl) {
    if (mode === 'all') return AIRPORTS.map(([v]) => v);
    if (mode === 'single') return [singleEl.value];
    return [...multiEl.querySelectorAll('input[type=checkbox]:checked')].map((cb) => cb.value);
  }

  // ---- 入れ替えボタン ----
  panel.querySelector('#jalmx-swap').onclick = () => {
    const depMode = panel.querySelector('#jalmx-dep-mode');
    const arrMode = panel.querySelector('#jalmx-arr-mode');
    const dm = depMode.value, am = arrMode.value;
    depMode.value = am; arrMode.value = dm;
    depMode.onchange(); arrMode.onchange();
    // single値も入れ替え
    const ds = depSingle.value; depSingle.value = arrSingle.value; arrSingle.value = ds;
  };

  // ---- 最小化 ----
  panel.querySelector('#jalmx-min').onclick = () => {
    panel.style.display = 'none';
    fab.style.display = '';
  };

  // ---- ヘッダドラッグ移動 ----
  (function makeDraggable(el, handle) {
    let sx, sy, ox, oy, dragging = false;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true;
      const r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      el.style.right = 'auto';
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      el.style.left = ox + (e.clientX - sx) + 'px';
      el.style.top = oy + (e.clientY - sy) + 'px';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
  })(panel, panel.querySelector('.hd'));

  // ====== 検索実行 ======
  let lastRows = [];
  panel.querySelector('#jalmx-go').onclick = async () => {
    const searchDate = dateSel.value;
    const deps = pick(panel.querySelector('#jalmx-dep-mode').value, depSingle, panel.querySelector('#jalmx-dep-multi'));
    const arrs = pick(panel.querySelector('#jalmx-arr-mode').value, arrSingle, panel.querySelector('#jalmx-arr-multi'));
    const statusEl = panel.querySelector('#jalmx-status');

    if (!deps.length || !arrs.length) {
      statusEl.textContent = '出発・到着をそれぞれ1つ以上選んでください。';
      return;
    }
    // 自分→自分 を除いた全組み合わせ
    const pairs = [];
    for (const d of deps) for (const a of arrs) if (d !== a) pairs.push([d, a]);

    statusEl.textContent = `${pairs.length} 区間を検索中… 0/${pairs.length}`;
    let done = 0;
    const results = await runPool(
      pairs,
      async ([d, a]) => {
        const rows = await fetchRoute(d, a, searchDate);
        done++;
        statusEl.textContent = `${pairs.length} 区間を検索中… ${done}/${pairs.length}`;
        return rows;
      },
      CONCURRENCY
    );

    lastRows = results.flat().filter((r) => r && !r.error);
    lastRows.sort((a, b) => (a.sortKey > b.sortKey ? 1 : a.sortKey < b.sortKey ? -1 : 0));
    statusEl.textContent = `完了：${lastRows.length} 便ヒット（${pairs.length} 区間中）`;
    renderTable(lastRows, searchDate);
  };

  // ====== 結果テーブル描画 ======
  const COLS = [
    ['fltNo', '便名'],
    ['route', '区間'],
    ['std', '出発予定'],
    ['atd', '出発実績'],
    ['depSts', '出発状況'],
    ['sta', '到着予定'],
    ['ata', '到着実績'],
    ['arrSts', '到着状況'],
    ['gate', '搭乗口'],
    ['tml', 'ターミナル'],
    ['rmk', '備考'],
  ];
  let sortCol = 'std', sortAsc = true;

  function renderTable(rows, searchDate) {
    const table = document.getElementById('jalmx-table');
    const filter = (document.getElementById('jalmx-filter').value || '').trim();
    let view = rows.map((r) => ({
      ...r,
      route: `${nameOf(r.dep)}→${nameOf(r.arr)}`,
    }));
    if (filter) {
      const f = filter.toUpperCase();
      view = view.filter((r) =>
        (r.fltNo + r.route + r.dep + r.arr).toUpperCase().includes(f)
      );
    }
    view.sort((a, b) => {
      const x = (a[sortCol] ?? '').toString();
      const y = (b[sortCol] ?? '').toString();
      return (x > y ? 1 : x < y ? -1 : 0) * (sortAsc ? 1 : -1);
    });

    const head = `<tr>${COLS.map(([k, t]) =>
      `<th data-col="${k}">${t}${sortCol === k ? (sortAsc ? ' ▲' : ' ▼') : ''}</th>`
    ).join('')}</tr>`;
    const body = view.map((r) => {
      const cls = r.cancelled ? 'cancelled' : r.delayed ? 'delayed' : '';
      return `<tr class="${cls}">${COLS.map(([k]) => `<td>${(r[k] ?? '') || ''}</td>`).join('')}</tr>`;
    }).join('');
    table.innerHTML = head + body;

    table.querySelectorAll('th').forEach((th) => {
      th.onclick = () => {
        const c = th.dataset.col;
        if (sortCol === c) sortAsc = !sortAsc; else { sortCol = c; sortAsc = true; }
        renderTable(lastRows, searchDate);
      };
    });

    document.getElementById('jalmx-result-title').textContent =
      `検索結果 ${view.length}便（${searchDate.slice(0,4)}/${searchDate.slice(4,6)}/${searchDate.slice(6,8)}）` +
      `　⚠黄=遅延 ／ 🟥赤=欠航`;
    resultBox.style.display = 'flex';
  }

  document.getElementById('jalmx-filter').oninput = () => renderTable(lastRows, dateSel.value);
  document.getElementById('jalmx-result-close').onclick = () => { resultBox.style.display = 'none'; };

  console.log('[JAL複数空港まとめ検索] 起動しました。空港数:', AIRPORTS.length);
})();
