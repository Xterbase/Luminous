// web/assets/app.js — 대시보드 동작.
// 파일 구성은 페이지에 실려 오고(boot), 곡선·SAR·선량-반응·모델은 api.php → R(run.R)에서 받는다.
// R은 데이터만 주고 그리기는 여기서 한다.
'use strict';

const B = JSON.parse(document.getElementById('boot').textContent);
const I = B.inspect;
const SG = I.single_grain;
const MODE = SG ? 'single_grain' : 'single_aliquot';   // 측정 방식은 파일에서 자동 판별(GRAIN 번호 유무). 화면에서 바꾸지 않는다.

const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const C = {
  ink: css('--forest-ink'), pass: css('--pass'), fail: css('--fail'), fit: css('--muted-sage'), data: css('--emerald'),
  natural: css('--indigo-accent'), muted: css('--slate-smoke'), line: css('--lichen'), moss: css('--moss'), font: css('--font'),
};
// 기본 도구 막대는 숨긴다. 조작: 드래그 = 상자 확대, 더블클릭 = 원래대로, 도구는 그래프 상자 오른쪽 위의 크게 보기·PNG 저장뿐.
const PC = { responsive: true, displaylogo: false, displayModeBar: false, doubleClick: 'reset', showTips: false };
const AX = { gridcolor: C.line, griddash: 'dot', zeroline: false, linecolor: C.ink, linewidth: 0.5 };
// 축 이름: 눈금 숫자(12px)보다 1px 큰 13px 굵게, 눈금 숫자에서 4px만 띄운다(그래프 영역 우선).
// 왼쪽 여백은 automargin으로 y축 이름이 그래프 왼쪽 끝(제목 왼쪽 + 1px)에 오게 잡는다(plot()에서 고정).
const ax = o => ({ ...AX, ...o, ...(typeof o.title === 'string' ? { title: { text: o.title, standoff: 4, font: { size: 13, weight: 'bold' } } } : {}) });
const BASE = {
  margin: { l: 1, r: 18, t: 40, b: 42 }, font: { family: C.font, size: 12, color: C.ink },
  paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', legend: { orientation: 'h', y: -0.22 },
};
// 제목은 도구 버튼과 같은 줄(왼쪽 위). 길면 fitTitle()이 글자를 줄인다.
const title = text => ({ text, font: { size: 14 }, x: 0, xanchor: 'left', y: 1, yref: 'container', yanchor: 'top', pad: { t: 4 } });

const SIGMAB = { single_grain: 0.20, single_aliquot: 0.15 };  // 0.20: 문헌 근거, 0.15: 기존 기본값(미확인)
const MODE_LABEL = { single_grain: 'Single grain', single_aliquot: 'Single aliquot' };

const fmt = (v, d = 1) => v == null ? '—' : Number(v).toFixed(d);
const arr = v => v == null ? [] : [].concat(v);
const $ = id => document.getElementById(id);
function el(tag, text, cls) { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
const parseRange = s => { const m = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(s || ''); return m ? [+m[1], +m[2]] : null; };

// ---- R 호출. 대기 중인 요청이 있으면 왼쪽 아래 칩에 표시한다.
let pending = 0;
function busy(d) { pending += d; $('chip').textContent = 'R 계산 중'; $('chip').classList.toggle('show', pending > 0); }
async function api(action, args) {
  busy(1);
  try {
    const res = await fetch('api.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: B.id, action, args }) });
    let j;
    try { j = await res.json(); } catch { throw new Error(`서버 응답을 읽지 못함(HTTP ${res.status})`); }
    if (!j.ok) throw new Error(j.error || '알 수 없는 오류');
    return j;
  } finally { busy(-1); }
}
// 곡선·선량-반응은 같은 조건이면 결과가 같으므로 한 번만 부른다(실패하면 다시 부를 수 있게 지움).
const cache = new Map();
function cached(action, args) {
  const k = action + JSON.stringify(args);
  if (!cache.has(k)) cache.set(k, api(action, args).catch(e => { cache.delete(k); throw e; }));
  return cache.get(k);
}
function plotMessage(div, msg) {
  const d = $(div); if (window.Plotly) Plotly.purge(d);   // purge는 이벤트도 지우므로 다음 plot()에서 다시 붙인다
  d._events = false; hideAxes(d); d.replaceChildren(el('div', msg, 'empty'));
}

// ---- 그래프 공통: 모든 그리기는 plot()을 거친다. 새로 그리면 확대가 풀리므로 그때의 범위를 '전체 범위'로 기억한다.
const ICON = {
  save: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M4 17v3h16v-3"/></svg>',   // ↓ PNG 저장
  exp: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',   // ↗↙ 크게 보기
  shr: '<svg viewBox="0 0 24 24"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>',    // ↙↗ 원래 크기
};
const gdOf = d => typeof d === 'string' ? $(d) : d;
// 범례는 x축 이름 아래(축에서 46px)에 둔다. Plotly의 범례 위치는 그래프 높이 비율이라 높이에 따라 다시 계산한다.
// showlegend: 'big' = 크게 볼 때만 범례(작은 칸에서는 숨김).
function legendLayout(gd) {
  const on = gd._legend === 'big' ? gd.parentElement.classList.contains('big') : gd._legend, b = on ? 96 : BASE.margin.b, h = Math.max(120, (gd.clientHeight || 380) - BASE.margin.t - b);
  return { showlegend: on, 'margin.b': b, 'legend.y': -46 / h, 'legend.yanchor': 'top' };
}
// 대시보드의 작은 칸은 그래프 영역(축 안쪽)을 정사각형으로: 칸 높이 = 영역 폭 + 위·아래 여백. 크게 보기·다른 그래프는 CSS 높이 그대로.
function squareH(gd, l = gd._fullLayout.margin.l) {
  const small = gd.parentElement.parentElement.classList.contains('dash') && !gd.parentElement.classList.contains('big');
  gd.style.height = small ? Math.round(gd.clientWidth - l - BASE.margin.r + BASE.margin.t + legendLayout(gd)['margin.b']) + 'px' : '';
}
function plot(div, data, layout) {
  const gd = gdOf(div);
  gd._legend = layout.showlegend ?? true;
  const L = legendLayout(gd);
  Plotly.react(gd, data, { ...layout, showlegend: L.showlegend, margin: { ...BASE.margin, b: L['margin.b'] },
    yaxis: { ...layout.yaxis, automargin: true }, legend: { ...BASE.legend, y: L['legend.y'], yanchor: 'top' } }, PC);
  // 왼쪽 여백을 y축 이름이 제목(그래프 왼쪽 끝)보다 1px 안쪽에 오도록 재서 고정한다(automargin만으로는 ±1px 어긋남).
  // 고정하는 이유: 확대할 때마다 눈금 숫자 폭이 바뀌어 그래프가 좌우로 흔들리지 않게.
  // 화면 밖으로 나간 글자는 getBoundingClientRect가 0에서 잘리므로, -90° 회전 전 상자(getBBox)로 왼쪽 끝을 계산한다.
  const yt = gd.querySelector('.g-ytitle text'), dx = yt ? +yt.getAttribute('x') + yt.getBBox().y - +yt.getAttribute('y') : 1;
  const l = gd._fullLayout._size.l + 1 - dx;
  squareH(gd, l);
  const p = Plotly.relayout(gd, { 'margin.l': l, 'yaxis.automargin': false, autosize: true });
  gd._home = { x: [...gd._fullLayout.xaxis.range], y: [...gd._fullLayout.yaxis.range] };
  if (!gd._track) addTools(gd);
  if (!gd._events) {
    gd._events = true;
    gd.on('plotly_relayout', () => syncAxes(gd));
    // 크게 본 그래프의 더블클릭: 확대해 둔 상태면 확대만 풀고(Plotly 기본), 아니면 1행 5열로 돌아간다.
    gd.on('plotly_doubleclick', () => { if (gd.parentElement.classList.contains('big') && !gd._wasZoomed) toggleBig(gd.parentElement); });
    gd.on('plotly_afterplot', () => { fitTitle(gd); syncAxes(gd); });   // 크기 변경 뒤에도 눈금·축 이름 위치를 다시 잰다
  }
  fitTitle(gd); syncAxes(gd);
  return p;
}
const rangeOf = (gd, a) => [...gd._fullLayout[a + 'axis'].range];
const isZoomed = (gd, a) => { if (gd._fullLayout[a + 'axis'].autorange) return false;   // 자동 범위 = 확대 전
  const h = gd._home[a], c = rangeOf(gd, a), e = (h[1] - h[0]) * 1e-3; return c[0] > h[0] + e || c[1] < h[1] - e; };

// 도구 버튼(대시보드 다섯 칸에는 크게 보기, 모든 그래프에 PNG 저장)과 두 축의 확대 가이드를 그래프 상자에 한 번만 붙인다.
function addTools(gd) {
  const box = gd.parentElement, tools = el('div', null, 'ptools');
  const btn = (k, tip, fn) => { const b = el('button', null, k); b.type = 'button'; b.innerHTML = ICON[k]; b.title = tip; b.onclick = fn; tools.append(b); return b; };
  if (box.parentElement.classList.contains('dash')) {
    btn('exp', '크게 보기', () => toggleBig(box));
    // 더블클릭 직전의 확대 여부를 기억해 둔다(더블클릭 이벤트 때는 Plotly가 이미 범위를 되돌린 뒤라서). 쓰는 곳은 plot()의 plotly_doubleclick.
    box.addEventListener('mousedown', () => { gd._wasZoomed = !!gd._home && (isZoomed(gd, 'x') || isZoomed(gd, 'y')); }, true);
  }
  btn('save', 'PNG로 저장', () => savePng(gd));
  box.append(tools);
  gd._track = {};
  for (const a of ['x', 'y']) {
    const t = el('div', null, 'axtrack ' + a), th = el('div', null, 'axthumb'), tip = el('div', '끌어서 이동', 'axtip');
    t.append(th); box.append(t, tip);
    gd._track[a] = { t, th, tip };
    dragThumb(gd, a);
  }
}
// 제목이 오른쪽 위 도구 버튼에 닿으면(좁은 칸) 글자 크기를 줄여 버튼 왼쪽에 맞춘다(최소 10px).
function fitTitle(gd) {
  const t = gd.querySelector('.gtitle'), tools = gd.parentElement.querySelector('.ptools');
  if (!t || !tools) return;
  t.style.fontSize = '14px';
  const room = tools.getBoundingClientRect().left - 8 - t.getBoundingClientRect().left, w = t.getBoundingClientRect().width;
  if (w > room) t.style.fontSize = Math.max(10, 14 * room / w) + 'px';
}
function hideAxes(gd) { if (gd._track) Object.values(gd._track).forEach(({ t, tip }) => { t.classList.remove('show'); tip.classList.remove('show'); }); }

// 확대된 축에만 가이드(실선 + 점)를 띄운다. 점 = 전체 범위 중 지금 보이는 구간의 가운데.
// 선 위치 = 축 이름과 눈금 숫자 사이 틈의 가운데(그려진 글자 위치를 재서 정함).
function syncAxes(gd) {
  if (!gd._track) return;
  if (!gd._fullLayout || !gd._home || !gd.data) { hideAxes(gd); return; }
  const s = gd._fullLayout._size, ox = gd.offsetLeft, oy = gd.offsetTop, B = gd.parentElement.getBoundingClientRect();
  const rects = q => [...gd.querySelectorAll(q)].map(e => e.getBoundingClientRect()).filter(r => r.width);
  for (const a of ['x', 'y']) {
    // 자동 범위는 점 크기만큼 픽셀 여백을 둬서 칸 크기가 바뀌면 달라진다. 확대 전(autorange)이면 지금 범위가 곧 전체 범위.
    if (gd._fullLayout[a + 'axis'].autorange) gd._home[a] = rangeOf(gd, a);
    const { t, th, tip } = gd._track[a], z = isZoomed(gd, a), was = t.classList.contains('show');
    t.classList.toggle('show', z);
    if (!z) { tip.classList.remove('show'); continue; }
    const h = gd._home[a], c = rangeOf(gd, a), span = h[1] - h[0];
    const mid = (Math.max(0, (c[0] - h[0]) / span) + Math.min(1, (c[1] - h[0]) / span)) / 2;
    if (a === 'y') {
      const ticks = rects('.ytick text'), ttl = rects('.g-ytitle text')[0];
      const tickL = ticks.length ? Math.min(...ticks.map(r => r.left)) - B.left : ox + s.l - 30;
      const cx = ((ttl ? ttl.right - B.left : tickL - 24) + tickL) / 2;
      Object.assign(t.style, { left: cx - 8 + 'px', top: oy + s.t + 'px', width: '16px', height: s.h + 'px' });
      Object.assign(th.style, { left: '8px', top: (1 - mid) * s.h + 'px' });
      Object.assign(tip.style, { left: cx + 14 + 'px', top: oy + s.t + (1 - mid) * s.h - 11 + 'px' });
    } else {
      const ticks = rects('.xtick text'), ttl = rects('.g-xtitle text')[0];
      const tickB = ticks.length ? Math.max(...ticks.map(r => r.bottom)) - B.top : oy + s.t + s.h + 22;
      const cy = (tickB + (ttl ? ttl.top - B.top : tickB + 24)) / 2;
      Object.assign(t.style, { left: ox + s.l + 'px', top: cy - 8 + 'px', width: s.w + 'px', height: '16px' });
      Object.assign(th.style, { left: mid * s.w + 'px', top: '8px' });
      Object.assign(tip.style, { left: ox + s.l + mid * s.w - 30 + 'px', top: cy - 36 + 'px' });
    }
    if (!was && !gd._tipShown) { gd._tipShown = true; tip.classList.add('show'); setTimeout(() => tip.classList.remove('show'), 2600); }   // 처음 한 번만
  }
}

// 점을 끌면 그 축의 보이는 범위가 같은 폭으로 이동. 선의 다른 곳을 누르면 그 자리가 가운데로 오게 이동.
function dragThumb(gd, a) {
  const { t, th } = gd._track[a];
  const len = () => a === 'y' ? t.clientHeight : t.clientWidth;
  const clampTo = (h, lo, w) => { lo = Math.min(Math.max(lo, h[0]), h[1] - w); return [lo, lo + w]; };
  let start = null, raf = 0;
  th.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation(); th.setPointerCapture(e.pointerId); th.classList.add('drag');
    start = { p: a === 'y' ? e.clientY : e.clientX, r: rangeOf(gd, a) };
  });
  th.addEventListener('pointermove', e => {
    if (!start) return;
    const h = gd._home[a], d = ((a === 'y' ? start.p - e.clientY : e.clientX - start.p) / len()) * (h[1] - h[0]);
    const next = clampTo(h, start.r[0] + d, start.r[1] - start.r[0]);
    cancelAnimationFrame(raf); raf = requestAnimationFrame(() => Plotly.relayout(gd, { [a + 'axis.range']: next }));
  });
  const end = () => { start = null; th.classList.remove('drag'); };
  th.addEventListener('pointerup', end); th.addEventListener('pointercancel', end);
  t.addEventListener('pointerdown', e => {
    if (e.target !== t) return;
    const r = t.getBoundingClientRect(), f = a === 'y' ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    const h = gd._home[a], c = rangeOf(gd, a), w = c[1] - c[0];
    tween(gd, { [a]: clampTo(h, h[0] + f * (h[1] - h[0]) - w / 2, w) });
  });
}

// 범위를 부드럽게 바꾼다(ease-out 280ms).
function tween(gd, to) {
  const from = {}; for (const a in to) from[a] = rangeOf(gd, a);
  const t0 = performance.now(), ease = k => 1 - (1 - k) ** 3;
  const step = now => {
    const k = ease(Math.min(1, (now - t0) / 280)), u = {};
    for (const a in to) u[a + 'axis.range'] = [0, 1].map(i => from[a][i] + (to[a][i] - from[a][i]) * k);
    Plotly.relayout(gd, u);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// PNG 저장: 지금 보이는 범위·크기 그대로, 배경은 흰색(화면에서는 투명), 2배 해상도. 파일 이름 = 시료 파일_그래프 제목.
function savePng(gd) {
  if (!gd.data) return;
  const name = (B.file.replace(/\.[^.]+$/, '') + '_' + (gd.layout.title?.text || gd.id)).replace(/<[^>]+>/g, '').replace(/[^\w가-힣.-]+/g, '_');
  Plotly.downloadImage({ data: gd.data, layout: { ...gd.layout, paper_bgcolor: '#fff', plot_bgcolor: '#fff' } },
    { format: 'png', width: gd.clientWidth, height: gd.clientHeight, scale: 2, filename: name });
}

// 크게 보기: 나머지 넷은 위 1행 4열, 고른 그래프는 그 아래 전체 폭. 칸이 바뀌는 움직임은 FLIP으로 부드럽게.
function toggleBig(box) {
  const dash = box.parentElement, boxes = [...dash.querySelectorAll(':scope > .plotbox')];
  const first = boxes.map(b => b.getBoundingClientRect()), on = !box.classList.contains('big');
  boxes.forEach(b => b.classList.toggle('big', on && b === box));
  dash.classList.toggle('expanded', on);
  boxes.forEach(b => {
    const e = b.querySelector('.ptools .exp'), big = b.classList.contains('big');
    if (e) { e.innerHTML = ICON[big ? 'shr' : 'exp']; e.title = big ? '원래 크기' : '크게 보기'; }
    const gd = b.querySelector('.plot');
    if (gd.data) squareH(gd);
    if (gd.data) Plotly.Plots.resize(gd).then(() => Plotly.relayout(gd, legendLayout(gd)));   // 범례 위치는 새 높이로 그린 뒤에 계산
  });
  if (run) drawRadial(U()[sel]);   // 방사형 호는 영역 크기에 맞춰 다시 계산
  boxes.forEach((b, i) => {
    const l = b.getBoundingClientRect(), f = first[i], gd = b.querySelector('.plot');
    b.animate([{ transformOrigin: 'top left', transform: `translate(${f.left - l.left}px, ${f.top - l.top}px) scale(${f.width / l.width}, ${f.height / l.height})` },
               { transformOrigin: 'top left', transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.34, 1.2, .64, 1)' });
    gd.animate([{ opacity: .35 }, { opacity: 1 }], { duration: 480, easing: 'ease-out' }).finished.then(() => {
      syncAxes(gd);   // 움직이는 중에 잰 위치는 틀리므로 끝난 뒤 다시 잰다
      if (on && b === box) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });   // 아래에 뜬 큰 그래프가 보이게 살짝 내려감
    });
  });
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const b = document.querySelector('.plotbox.big'); if (b) toggleBig(b); } });

// 그래프 사용법 안내(머리글과 그래프 사이)
document.querySelectorAll('.howto').forEach(h => h.innerHTML =
  '<span><b>드래그</b> 그 구간 확대</span>' +
  '<span>확대 중에는 축 이름과 눈금 사이의 <span class="dotdemo"></span> 점을 끌어 이동</span>' +
  '<span><b>더블클릭</b> 원래대로</span>' +
  (h.nextElementSibling.classList.contains('dash') ? `<span>${ICON.exp} 크게 보기(고른 그래프가 아래에 크게 · 더블클릭 또는 Esc로 복귀)</span>` : '') +
  `<span>${ICON.save} PNG로 저장</span>`);

// ---- 파일 구성에서 바로 얻는 것
const byDisc = {};
I.grains.forEach(g => (byDisc[g.position] ??= []).push(g.grain));
// 레코드 표는 디스크 하나씩 api.php(records)로 받는다(단일 알갱이 파일은 수만 행이라 페이지에 싣지 않음).
// 예전 형식의 작은 샘플은 records가 페이지에 실려 있어 그것을 쓴다.
const discRecs = p => I.records ? Promise.resolve(I.records.filter(r => r.position == p))
  : cached('records', { position: +p }).then(j => arr(j.result));
const recsOf = async (p, g) => (await discRecs(p)).filter(r => r.grain == g);
const firstOsl = async (p, g) => (await recsOf(p, g)).find(r => r.ltype !== 'TL');   // SAR의 자연 신호(첫 OSL/IRSL 측정)
const NCH = I.n_channels ?? Math.max(...I.records.filter(r => r.ltype !== 'TL').map(r => r.npoints));
const N_RECORDS = I.n_records ?? I.records.length;
const FIELDS = new Set(arr(I.record_fields ?? Object.keys(I.records[0])));

// 마지막 De 계산: { mode, sig, bg, sar, dec, age, meta }. dec[i] = 단위 i의 최종 판정(true = Accept).
// 처음엔 자동 QC 판정을 그대로 쓰고, Accept/Reject 버튼으로 바꾼다. 다시 계산하면 새 자동 판정으로 초기화.
let run = null;
let sel = 0, selToken = 0;

// ---- 탭: 주소의 #이름으로 동작(뒤로 가기·링크 공유 가능). 하위 항목(#file, #sigcurve …)은 그 탭을 연 뒤 해당 위치로 스크롤.
const TABS = ['upload', 'calc', 'model'], OLD = { file: 'upload', dist: 'calc', signal: 'calc', dash: 'calc', sigrun: 'calc' };   // 예전 주소도 받는다
const tabItems = [...document.querySelectorAll('#tree > li[data-v]')];
let tab = null;
function go(id) {
  const target = id && !TABS.includes(id) && !OLD[id] ? document.getElementById(id) : null;
  const v = TABS.includes(id) ? id : OLD[id] || target?.closest('.view')?.id || 'upload';
  const i = TABS.indexOf(v);
  tabItems.forEach((li, k) => { li.classList.toggle('on', k === i); li.classList.toggle('done', k !== i && (k === 0 || (k === 1 && !!run))); });
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === v));
  document.querySelectorAll('.sub a').forEach(a => a.classList.toggle('cur', a.getAttribute('href') === '#' + id));
  if (v !== tab) {
    tab = v;
    requestAnimationFrame(() => document.querySelectorAll('#' + v + ' .plot').forEach(p => { if (window.Plotly && p.data) Plotly.Plots.resize(p); }));
    if (v === 'calc' && run) select(sel);   // 다른 탭에서 계산했으면 숨은 채(폭 0) 그려졌으므로 보이는 크기로 다시 그린다
  }
  placePill();
  // 'SAR 분석'(#dresult)은 De 계산 전에는 숨겨져 있으므로 De 계산 버튼으로 간다.
  if (target) { if (target.offsetParent) target.scrollIntoView({ behavior: 'smooth', block: 'start' }); else $('runRow').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}
// 선택 박스: 선택한 탭의 위치와 폭에 맞춘다
function placePill() {
  const li = tabItems[TABS.indexOf(tab)] ?? tabItems.find(x => x.classList.contains('on'));
  if (!li) return;
  $('pill').style.transform = `translateX(${li.offsetLeft}px)`;
  $('pill').style.width = li.offsetWidth + 'px';
}
window.addEventListener('hashchange', () => go(location.hash.slice(1)));

// ---- 분석조건 카드(상단 고정): 버튼·Esc로 여닫음. 버튼의 작은 글씨 = 계산 진행 또는 '변경됨'(어느 탭에서든 보이게)
function setDock(open) { $('dock').classList.toggle('open', open); $('dockBtn').setAttribute('aria-expanded', open); }
$('dockBtn').onclick = () => setDock(!$('dock').classList.contains('open'));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('dock').classList.contains('open')) { setDock(false); $('dockBtn').focus(); } });

// ---- 상단 분석 조건(결과가 어떤 조건에서 나왔는지 항상 보이게)
function renderContext() {
  const m = run ? run.meta : B.meta, box = $('context'); box.replaceChildren();
  [['시료 파일', B.file], ['측정 방식', MODE_LABEL[MODE]],
   ['신호 구간', run ? run.sig + '번 채널' : '—'], ['배경 구간', run ? run.bg + '번 채널' : '—'],
   ['적합식', run ? run.opt.fit_method : '—'], ['De 오차', run ? DE_ERR_LABEL[run.opt.de_error] : '—'],
   ['sigmab', run ? SIGMAB[run.mode] : '—'], ['분석 소요', run ? run.secs + '초' : '—'], ['단위', '초(s) · 선량률 미입력'],
   ['분석 패키지', `Luminescence ${m.luminescence_version} · R ${m.r_version}`]]
    .forEach(([k, v]) => { const s = el('span', k + ' '); s.append(el('b', v)); box.append(s); });
}

// ---- 01 파일
function renderFile() {
  // 1행 7열
  const facts = [[B.file, '파일'], [SG ? 'single-grain' : 'single-aliquot', '측정 방식'], [NCH, '채널 수(OSL)'],
    [I.n_positions, '디스크'], [SG ? I.grains.length : '—', '알갱이'], [N_RECORDS, '레코드'], [arr(I.record_types).join(', '), '레코드 종류']];
  facts.forEach(([v, k]) => { const d = el('div'); d.append(el('span', k), el('b', v)); $('facts').append(d); });
  $('reupBtn').onclick = () => { $('upForm').hidden = false; $('reupBtn').hidden = true; };   // 끌어다 놓기 영역을 처음 상태로 다시 보임
  if (arr(I.ignored_objects).length) $('facts').append(el('p', `RDA 안의 다른 객체 ${arr(I.ignored_objects).join(', ')}는 사용하지 않음.`, 'note'));

  // Analyst처럼 표시할 열을 아래 상자에서 골라 레코드 표에 붙인다. 파일에 없는 필드(예전 inspect.json)는 목록에서 뺀다.
  const pick = $('cols'), on = new Set(['position', 'grain']);
  COLS.filter(([k]) => FIELDS.has(k) && (SG || k !== 'grain')).forEach(([k, name]) => {
    const c = el('input'), l = el('label'); c.type = 'checkbox'; c.checked = on.has(k); c.dataset.k = k;
    c.onchange = () => { c.checked ? on.add(k) : on.delete(k); drawRecs(); };
    l.append(c, name); pick.append(l);
  });
  $('colsNone').onclick = () => { on.clear(); pick.querySelectorAll('input').forEach(c => { c.checked = false; }); drawRecs(); };
  // 고른 디스크의 레코드만 그린다(단일 알갱이 디스크 하나 = 약 1,200행). Rec.#는 그 디스크 안의 순번.
  arr(I.positions).forEach(p => $('recPos').append(new Option(p, p)));
  let recToken = 0;
  async function drawRecs() {
    const token = ++recToken, p = $('recPos').value, t = $('discs');
    let recs;
    try { recs = await discRecs(p); } catch (e) { if (token === recToken) $('recNote').textContent = '레코드를 불러오지 못함: ' + e.message; return; }
    if (token !== recToken) return;
    const cols = [['position', 'Position'], ...COLS.filter(([k]) => on.has(k) && k !== 'position')], h = el('tr');
    h.append(el('th', 'Rec.#')); cols.forEach(([, name]) => h.append(el('th', name))); t.replaceChildren(h);
    recs.forEach((rec, i) => { const r = el('tr'); r.append(el('td', i + 1)); cols.forEach(([k]) => r.append(el('td', rec[k] ?? '—'))); t.append(r); });
    $('recNote').textContent = `디스크 ${p}의 레코드 ${recs.length.toLocaleString()}개 · 전체 ${N_RECORDS.toLocaleString()}개`;
  }
  $('recPos').onchange = drawRecs;
  drawRecs();
}
// 표에 붙일 수 있는 열: Analyst의 Display Information 목록과 같은 이름·순서. 값은 inspect records의 BIN 필드(read_BIN2R) 그대로.
// Integral 1–4는 read_BIN2R이 읽지 않는 필드라 빠짐. 파일 버전에 없는 필드는 renderFile()에서 목록에서 뺀다.
const COLS = [['position', 'Position'], ['grain', 'Grain number'], ['run', 'Run Number'], ['set', 'Set Number'], ['dtype', 'Data Type'],
  ['irr_time', 'Irrad. Time'], ['npoints', 'Num. Points'], ['ltype', 'Lumin. Type'], ['low', 'Low'], ['high', 'High'], ['rate', 'Rate'],
  ['temperature', 'Temperature'], ['xcoord', 'X Coordinate'], ['ycoord', 'Y Coordinate'], ['toldelay', 'Chn. Delay'], ['tolon', 'Chn. On'],
  ['toloff', 'Chn. off'], ['sample', 'Sample'], ['comment', 'Comment'], ['lightsource', 'Light Source'], ['lpower', 'Light Power'],
  ['version', 'Version'], ['length', 'Length'], ['previous', 'Previous'], ['time', 'Time'], ['date', 'Date'], ['sequence', 'Sequence'],
  ['user', 'User'], ['systemid', 'System ID'], ['irr_type', 'Irrad. Type'], ['irr_doserate', 'Irrad. Dose Rate'], ['bl_time', 'Bleach Time'],
  ['bl_unit', 'Bleach Unit'], ['an_temp', 'Anneal Temp'], ['an_time', 'Anneal Time'], ['norm1', 'Normal. 1'], ['norm2', 'Normal. 2'],
  ['norm3', 'Normal. 3'], ['bg', 'Background'], ['shift', 'Shift'], ['curveno', 'Curve No'], ['timetick', 'TimeTick'], ['ontime', 'On time'],
  ['stimperiod', 'Stimulation Period'], ['gate_start', 'Gating start'], ['gate_stop', 'Gating end'], ['ptenabled', 'Photon Timer enabled'],
  ['gate_enabled', 'PMT gating enabled'], ['timesinceirr', 'Time since Irr.'], ['deadtime', 'PMT dead time'],
  ['maxlpower', 'Max. absolute stim. light power'], ['xrf_acqtime', 'XRF acquisition time'], ['xrf_hv', 'XRF X-ray high voltage'],
  ['xrf_curr', 'XRF X-ray current'], ['xrf_deadtimef', 'XRF dead time fraction'], ['dtenabled', 'Dead time correction enabled'],
  ['irr_doserateerr', 'Irrad. Dose Rate error'], ['detector_id', 'Detection unit'], ['lowerfilter_id', 'Filter 1'], ['upperfilter_id', 'Filter 2'],
  ['enoisefactor', 'Excess noise factor'], ['markpos_x1', 'Marker 1 X'], ['markpos_y1', 'Marker 1 Y'], ['markpos_x2', 'Marker 2 X'],
  ['markpos_y2', 'Marker 2 Y'], ['markpos_x3', 'Marker 3 X'], ['markpos_y3', 'Marker 3 Y'], ['rectype', 'Record type'],
  ['extr_start', 'Extraction start'], ['extr_end', 'Extraction end']];

// ---- 공통: 곡선 그리기(신호 구간은 모스 초록, 배경 구간은 회색 띠)
function drawCurve(div, c, text, sig, bg) {
  const x = c.x, dx = x.length > 1 ? (x[1] - x[0]) / 2 : 0.5, shapes = [], annotations = [];
  // 신호 띠 안쪽 위는 감쇠 곡선의 피크 자리라 글자가 곡선에 겹친다. 신호 라벨은 띠 오른쪽 바깥(곡선이 떨어진 곳)에 둔다.
  const band = (r, color, name, outside) => {
    if (!r || r[0] < 1 || r[1] > x.length || r[0] > r[1]) return;
    const x0 = x[r[0] - 1] - dx, x1 = x[r[1] - 1] + dx, font = { size: 11, color: C.ink };
    shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0, x1, y0: 0, y1: 1, fillcolor: color, opacity: 0.3, line: { width: 0 },
      ...(outside ? {} : { label: { text: name, textposition: 'top right', font } }) });   // 띠가 글자보다 좁아도 그래프 밖으로 잘리지 않게 오른쪽 끝에 맞춤
    if (outside) annotations.push({ xref: 'x', yref: 'paper', x: x1, y: 1, xanchor: 'left', yanchor: 'top', xshift: 4, text: name, showarrow: false, font });
  };
  band(sig, C.moss, '신호', true); band(bg, C.muted, '배경');
  const tl = /^TL/.test(c.record_type);
  plot(div, [{ x, y: c.y, customdata: x.map((_, i) => i + 1), mode: 'lines', line: { color: C.ink, width: 1.5 },
    hovertemplate: `채널 %{customdata} · %{x:.2f} ${tl ? '°C' : 's'}<br>%{y} counts<extra></extra>` }],
  { ...BASE, title: title(text), xaxis: ax({ title: tl ? '온도 (°C)' : '자극 시간 (s)' }), yaxis: ax({ title: '계수 (counts)' }), shapes, annotations, showlegend: false }, PC);
}

// ---- 02 신호: 레코드 곡선 보기
const selPos = $('selPos'), selGrain = $('selGrain'), selRec = $('selRec');
let sigCurve = null, sigToken = 0;
Object.keys(byDisc).forEach(p => selPos.append(new Option(p, p)));
$('grainLabel').hidden = !SG;
function fillGrains() { selGrain.replaceChildren(); byDisc[selPos.value].forEach(g => selGrain.append(new Option(g, g))); fillRecs(); }
let fillToken = 0;
async function fillRecs() {
  const token = ++fillToken, p = selPos.value, g = selGrain.value;
  let recs;
  try { recs = await recsOf(p, g); } catch (e) { if (token === fillToken) plotMessage('curvePlot', '레코드를 불러오지 못함: ' + e.message); return; }
  if (token !== fillToken) return;
  selRec.replaceChildren();
  recs.forEach(r => selRec.append(new Option(`#${r.record_index} ${r.ltype} · ${r.dtype} · 선량 ${r.irr_time} s`, r.record_index)));
  const f = recs.find(r => r.ltype !== 'TL'); if (f) selRec.value = f.record_index;
  showSignal();
}
async function showSignal() {
  const token = ++sigToken, p = +selPos.value, g = +selGrain.value, i = +selRec.value;
  try {
    const rec = (await recsOf(p, g)).find(r => r.record_index === i);
    const c = (await cached('curve', { position: p, record_index: i, ...(SG ? { grain: g } : {}) })).result;
    if (token !== sigToken) return;
    sigCurve = { c, text: `Disc ${p}` + (SG ? ` · Grain ${g}` : '') + ` · #${i} ${rec.ltype}` };
    drawSignal();
    $('curveInfo').textContent = `측정 온도 ${rec.temperature}°C · 재생 선량 ${rec.irr_time} s · 채널 ${c.x.length}개. 곡선에 마우스를 올리면 채널 번호 표시.`;
  } catch (e) { if (token === sigToken) plotMessage('curvePlot', '곡선을 불러오지 못함: ' + e.message); }
}
// 입력 중인 적분 구간을 곡선 위 색 띠로 바로 보여 준다.
// 구간 입력은 숫자 두 칸(시작 · 끝). R에는 예전처럼 "시작:끝" 문자열로 넘긴다.
const rangeVal = id => $(id + '1').value + ':' + $(id + '2').value;
function drawSignal() { if (sigCurve) drawCurve('curvePlot', sigCurve.c, sigCurve.text, parseRange(rangeVal('sig')), parseRange(rangeVal('bg'))); }
// 결과가 보이는 채로 구간을 바꾸면, 아래 결과는 이전 구간 기준임을 알린다.
function markStale() {
  const rangeStale = !!run && (rangeVal('sig') !== run.sig || rangeVal('bg') !== run.bg);
  const optStale = !!run && JSON.stringify(readOpts()) !== JSON.stringify(run.opt);
  $('staleNote').hidden = !(rangeStale || optStale);
  if (!$('runBtn').disabled) $('dockNote').textContent = rangeStale || optStale ? '변경됨 · 재계산 필요' : '';
  if (rangeStale) $('staleNote').textContent = `적분 구간이 바뀜 · 아래 결과는 이전 구간(신호 ${run.sig}, 배경 ${run.bg}) 기준 · De 계산을 다시 누르면 갱신`;
  else if (optStale) $('staleNote').textContent = 'SAR 설정(적합식·기준·오차)이 바뀜 · 아래 결과는 이전 설정 기준 · De 계산을 다시 누르면 갱신';
}

// ---- SAR 설정(Analyst의 Curve Fitting 메뉴 + Parameters · Error Calculations · Acceptance Criteria)
// R(03_sar.R의 .SAR_OPTION_DEFAULTS)로 그대로 넘긴다. 기준을 끄면 null(= R에서 NA, 판정 안 함).
const OPT_DEFAULT = { fit_method: 'EXP', fit_weighting: 'luminescence', force_origin: false, include_repeated: true, use_prev_bg: false,
  measurement_error: 0, de_error: 'mc', n_mc: 100, fit_error: true, consider_uncertainties: false,
  recycling_ratio: 10, testdose_error: 10, palaeodose_error: 10, recuperation_rate: 10, recuperation_reference: 'natural',
  exceed_max_regpoint: true, tn_3sigma: false };
// 기준 = [켜기 체크박스, 값 입력]
const CRIT = { recycling_ratio: ['onRecycling', 'optRecycling'], testdose_error: ['onTestdose', 'optTestdose'],
  palaeodose_error: ['onPalaeo', 'optPalaeo'], recuperation_rate: ['onRecup', 'optRecup'] };
const FLAGS = { force_origin: 'optOrigin', include_repeated: 'optRepeated', use_prev_bg: 'optPrevBg', fit_error: 'optFitErr',
  consider_uncertainties: 'optUseErr', tn_3sigma: 'optTn3', exceed_max_regpoint: 'optExceed' };
const numOr = (id, d) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : d; };
function readOpts() {
  const o = { fit_method: $('optFit').value, fit_weighting: $('optWeight').value, measurement_error: numOr('optMeasErr', 0),
    de_error: document.querySelector('input[name=optDeErr]:checked').value, n_mc: Math.round(numOr('optNmc', 100)),
    recuperation_reference: $('optRecupRef').value };
  Object.entries(FLAGS).forEach(([k, id]) => { o[k] = $(id).checked; });
  Object.entries(CRIT).forEach(([k, [on, id]]) => { o[k] = $(on).checked ? numOr(id, OPT_DEFAULT[k]) : null; });
  return o;
}
function writeOpts(o) {
  $('optFit').value = o.fit_method; $('optWeight').value = o.fit_weighting; $('optMeasErr').value = o.measurement_error; $('optNmc').value = o.n_mc;
  $('optRecupRef').value = o.recuperation_reference;
  document.querySelectorAll('input[name=optDeErr]').forEach(r => { r.checked = r.value === o.de_error; });
  Object.entries(FLAGS).forEach(([k, id]) => { $(id).checked = o[k]; });
  Object.entries(CRIT).forEach(([k, [on, id]]) => { $(on).checked = o[k] != null; if (o[k] != null) $(id).value = o[k]; });
  syncOpts();
}
// 끈 기준의 값 칸, Monte Carlo가 아닐 때의 반복 횟수, Monte Carlo일 때의 적합 오차 옵션은 흐리게
function syncOpts() {
  Object.values(CRIT).forEach(([on, id]) => { $(id).disabled = !$(on).checked; });
  $('optRecupRef').disabled = !$('onRecup').checked;
  const mc = document.querySelector('input[name=optDeErr]:checked').value === 'mc';
  $('optNmc').disabled = !mc; $('optFitErr').disabled = mc;
}
const DE_ERR_LABEL = { mc: 'Monte Carlo', interpolate: 'Ln/Tn ± 오차 보간' };
const RECUP_LABEL = { natural: '% of N', largest: '% of largest R' };
// 결과에 쓴 설정을 한 줄로(결과 아래에 남긴다)
function optSummary(o) {
  const crit = [['Recycling', o.recycling_ratio], ['Test dose error', o.testdose_error], ['Palaeodose error', o.palaeodose_error],
    [`Recup. (${RECUP_LABEL[o.recuperation_reference]})`, o.recuperation_rate]]
    .map(([k, v]) => `${k} ${v == null ? '끔' : v + '%'}`);
  return [`적합 ${o.fit_method}` + (o.fit_weighting === 'analyst' ? '(1/σ²)' : '') + (o.force_origin ? '(원점 통과)' : '') + (o.include_repeated ? '' : ' · 반복점 제외') + (o.use_prev_bg ? ' · Prev. BG' : ''),
    `De 오차 ${DE_ERR_LABEL[o.de_error]}` + (o.de_error === 'mc' ? ` ${o.n_mc}회` : (o.fit_error ? ' + 적합 오차' : '')),
    `Measurement error ${o.measurement_error}%`, ...crit,
    o.consider_uncertainties ? 'Use errors 켬' : 'Use errors 끔', o.tn_3sigma ? 'Tn 3σ 켬' : 'Tn 3σ 끔',
    o.exceed_max_regpoint ? 'De > 최대 재생 선량 탈락' : 'De > 최대 재생 선량 허용'].join(' · ');
}
document.querySelectorAll('#sarset input, #sarset select').forEach(e => e.addEventListener('change', () => { syncOpts(); markStale(); }));
$('optReset').onclick = () => { writeOpts(OPT_DEFAULT); markStale(); $('runStatus').textContent = 'SAR 설정을 기본값으로 되돌림(적분 구간은 그대로).'; };
syncOpts();
selPos.onchange = fillGrains; selGrain.onchange = fillRecs; selRec.onchange = showSignal;
['sig1', 'sig2', 'bg1', 'bg2'].forEach((id, k, ids) => {
  const inp = $(id); inp.max = NCH; inp.oninput = () => { drawSignal(); markStale(); };
  // 습관대로 ':'(또는 스페이스)를 치면 끝 칸으로 넘어감
  if (k % 2 === 0) inp.onkeydown = e => { if (e.key === ':' || e.key === ' ') { e.preventDefault(); $(ids[k + 1]).focus(); } };
});

// ---- 02 분석 조건: 적분 구간 → SAR(De 계산) → 연령 모델
$('modeVal').textContent = MODE_LABEL[MODE] + ' · 파일에서 자동 판별';
$('runHint').textContent = `채널 1–${NCH}. 시작·끝 채널 번호만 입력(예: 6 : 10). 입력하면 신호 곡선에 색 띠로 표시됨. `
  + (SG ? '알갱이마다 De 하나.' : '디스크마다 De 하나.');

// 연령 모델: 최종 판정이 Accept인 De만 쓴다. 단위별 자동·최종 판정도 함께 보내 결과 파일(age_model.json)에 남긴다.
async function ageModel() {
  const units = U(), acc = units.filter((_, i) => run.dec[i]);
  const selection = units.map((u, i) => ({ position: u.position, grain: u.grain ?? null,
    auto: AUTO(u) ? 'accept' : 'reject', final: run.dec[i] ? 'accept' : 'reject' }));
  try {
    return { ok: true, ...(await api('age_model', { de: acc.map(u => u.de), de_error: acc.map(u => u.de_error), sigmab: SIGMAB[run.mode], selection })).result };
  } catch (err) { return { ok: false, error: err.message }; }
}
// 판정을 바꿀 때마다 부르면 연달아 누를 때 R이 여러 번 뜨므로, 마지막 변경 뒤 0.6초에 한 번만 다시 계산한다.
let ageTimer = 0, ageToken = 0;
function refreshAge() {
  clearTimeout(ageTimer);
  const token = ++ageToken;
  ageTimer = setTimeout(async () => {
    const age = await ageModel();
    if (token !== ageToken) return;
    run.age = age; renderModel(); drawRadial(U()[sel]);
  }, 600);
}

// 빈 칸·범위 밖 값이 있으면 접힌 카드 안이라 브라우저 안내가 보이지 않으므로, 카드를 펼친 뒤 그 칸을 알려 준다.
$('runBtn').onclick = e => {
  if ($('runForm').checkValidity()) return;
  e.preventDefault(); setDock(true);
  $('runStatus').textContent = '분석조건 설정에서 입력값을 확인해야 함.';
  setTimeout(() => $('runForm').reportValidity(), 480);
};
$('runForm').onsubmit = async e => {
  e.preventDefault();
  const sig = rangeVal('sig'), bg = rangeVal('bg'), mode = MODE, opt = readOpts();
  const bad = [parseRange(sig), parseRange(bg)].some(r => !r || r[0] < 1 || r[1] > NCH || r[0] > r[1]);
  if (bad) { setDock(true); $('runStatus').textContent = `구간은 1–${NCH} 안이고 시작이 끝보다 크지 않아야 함.`; return; }

  setDock(false);   // 진행 상황은 De 계산 버튼 옆과 카드 버튼에 보임
  $('runBtn').disabled = true;
  clearTimeout(ageTimer); ageToken++;   // 이전 결과의 판정 변경으로 대기 중인 모델 계산은 버린다
  const t0 = Date.now(), prog = { done: 0, total: null };
  const tick = setInterval(() => {
    const secs = Math.round((Date.now() - t0) / 1000);
    $('runStatus').textContent = prog.total ? `De 계산 중 · ${prog.done.toLocaleString()} / ${prog.total.toLocaleString()} 단위 · ${secs}초`
      : `De 계산 중 · ${secs}초`;
    $('runProg').value = prog.total ? prog.done / prog.total : 0;
    $('dockNote').textContent = prog.total ? `계산 중 ${Math.floor(100 * prog.done / prog.total)}%` : '계산 중';
  }, 500);
  $('runProg').hidden = false;
  try {
    const s = await runSar({ positions: arr(I.positions), signal_integral: sig, background_integral: bg, mode, options: opt }, prog);
    const dec = s.result.units.map(AUTO);
    run = { mode, sig, bg, opt, sar: s.result, dec, age: null, meta: s.meta };
    run.age = await ageModel();
    // 소요 시간: 버튼을 누른 때부터 SAR + 연령 모델 응답까지(서버의 R 기동 시간 포함, 사용자가 기다린 시간)
    run.secs = ((Date.now() - t0) / 1000).toFixed(1);
    $('runStatus').textContent = `완료 · ${s.result.n_success}/${s.result.n_requested} 분석, QC 통과 ${dec.filter(Boolean).length} · ${run.secs}초`;
    renderRun();
    // 계산 중에 다른 탭으로 옮겼으면 그 탭에 둔다.
    if (tab === 'calc') $('dresult').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    $('runStatus').textContent = 'De 계산 실패: ' + err.message;
  } finally { clearInterval(tick); $('runBtn').disabled = false; $('runProg').hidden = true; markStale(); }
};

// 전체 SAR은 서버 뒤에서 돈다(api.php sar_start). 2초마다 sar_status로 진행(prog.done/total)을 받고, 끝나면 run.R 출력을 돌려준다.
// 진행 확인이 한두 번 실패해도(일시적 네트워크 문제) 계산은 서버에서 계속되므로 세 번 연속 실패할 때만 멈춘다.
async function runSar(args, prog) {
  await api('sar_start', args);
  for (let miss = 0; ;) {
    await new Promise(r => setTimeout(r, 2000));
    let j;
    try { j = await api('sar_status', {}); miss = 0; } catch (e) { if (++miss >= 3 || /결과 없이/.test(e.message)) throw e; continue; }
    if (j.state === 'done') { if (!j.run.ok) throw new Error(j.run.error || 'SAR 실패'); return j.run; }
    if (j.state === 'none') throw new Error('계산 작업을 찾을 수 없음');
    prog.done = j.done ?? 0; prog.total = j.total ?? null;
  }
}

// ---- De 분포: 단위 하나를 고르면 다섯 그래프·지도·표가 함께 바뀐다
const U = () => run.sar.units;
const unitLabel = u => run.mode === 'single_grain' ? `디스크 ${u.position} · 알갱이 ${u.grain}` : `디스크 ${u.position}`;
const DEC = ok => ok ? ['● Accept', 'ok'] : ['✕ Reject', 'no'];
const AUTO = u => u.rc_status === 'OK' && u.de != null;   // 자동 판정: QC 통과이고 De가 있음

function renderRun() {
  renderContext(); markStale();
  $('distBody').hidden = false;
  go(tab);   // 탭 목록의 완료 표시 갱신
  const md = $('mapDisc'); md.replaceChildren();
  if (run.mode === 'single_grain') [...new Set(U().map(u => u.position))].forEach(p => md.append(new Option('디스크 ' + p, p)));
  md.hidden = run.mode !== 'single_grain';
  const f = arr(run.sar.failed);
  $('failedNote').textContent = f.length ? `분석 실패 ${f.length}개(표에 없음): ` + f.map(x => (run.mode === 'single_grain' ? `디스크 ${x.position} 알갱이 ${x.grain}` : `디스크 ${x.position}`) + ` — ${x.reason}`).join(' / ') : '';
  $('optNote').textContent = '적용한 SAR 설정: ' + optSummary(run.opt);
  renderModel();
  const first = run.dec.indexOf(true);
  sel = first >= 0 ? first : 0;
  renderTable();
  select(sel);
}

function select(i) {
  const units = U(); if (!units.length) return;
  sel = Math.max(0, Math.min(units.length - 1, i));
  const u = units[sel], pass = AUTO(u), ok = run.dec[sel], token = ++selToken;
  $('selTitle').textContent = unitLabel(u);
  $('selDetail').replaceChildren(el('span', `De ${fmt(u.de)} ± ${fmt(u.de_error)} s · `), el('span', ...DEC(ok)),
    el('span', (ok === pass ? ' · 자동 판정 그대로' : ` · 수동 변경(자동 판정 ${pass ? 'Accept' : 'Reject'})`)
      + ` · Recycling ${fmt(u.recycling_ratio, 3)}` + (u.warning ? ' · 경고 있음' : '')));
  $('prevBtn').disabled = sel === 0;
  $('nextBtn').disabled = sel === units.length - 1;
  $('accBtn').disabled = u.de == null;
  $('accBtn').title = u.de == null ? 'De가 계산되지 않아 Accept 불가' : 'Accept (A) · 누르면 다음 단위로';
  document.querySelectorAll('#units tr.pick').forEach(r => r.classList.toggle('sel', +r.dataset.i === sel));
  renderMap(); renderQC(u); drawHist(u); drawWHist(u); drawRadial(u);
  drawUnitCurve(u, token); drawDR(u, token);
}

async function drawUnitCurve(u, token) {
  const sgMode = run.mode === 'single_grain', g = sgMode ? u.grain : byDisc[u.position][0];
  try {
    const rec = await firstOsl(u.position, g);
    const args = sgMode ? { position: u.position, record_index: rec.record_index, grain: u.grain }
                        : { position: u.position, record_index: rec.record_index, mode: 'single_aliquot' };
    const c = (await cached('curve', args)).result;
    if (token !== selToken) return;
    drawCurve('dCurve', c, 'Natural decay curve' + (!sgMode && SG ? ' · disc sum' : ''), parseRange(run.sig), parseRange(run.bg));
  } catch (e) { if (token === selToken) plotMessage('dCurve', '곡선을 불러오지 못함: ' + e.message); }
}

async function drawDR(u, token) {
  const args = { position: u.position, signal_integral: run.sig, background_integral: run.bg, mode: run.mode, options: run.opt,
    ...(run.mode === 'single_grain' ? { grain: u.grain } : {}) };
  let d;
  try { d = (await cached('dose_response', args)).result; } catch (e) {
    if (token === selToken) { plotMessage('dDR', '선량-반응 곡선을 불러오지 못함: ' + e.message); renderSarDetail(null, e.message); }
    return;
  }
  if (token !== selToken) return;
  renderSarDetail(d);
  const P = d.points;
  const regen = P.filter(p => p.name !== 'Natural' && !p.repeated && p.dose > 0), rep = P.filter(p => p.repeated),
        zero = P.filter(p => p.name !== 'Natural' && p.dose === 0), nat = P.find(p => p.name === 'Natural');
  const pts = (a, name, marker) => ({ x: a.map(p => p.dose), y: a.map(p => p.lxtx), mode: 'markers', name, marker: { size: 8, ...marker },
    error_y: { type: 'data', array: a.map(p => p.lxtx_error), color: marker.line?.color || marker.color, thickness: 1 },
    hovertemplate: '선량 %{x} s<br>Lx/Tx %{y:.3f}<extra>' + name + '</extra>' });
  const traces = [{ x: arr(d.curve_x), y: arr(d.curve_y), mode: 'lines', name: '적합 곡선', line: { color: C.fit, width: 2 }, hoverinfo: 'skip' },
    pts(regen, '재생 선량', { color: C.data }),
    pts(rep, '반복', { symbol: 'diamond-open', color: C.ink, line: { color: C.ink, width: 1 } }),
    pts(zero, '0 선량', { symbol: 'square-open', color: C.muted, line: { color: C.muted, width: 1 } })];
  const shapes = [];
  if (nat && d.de != null) {
    traces.push({ x: [d.de], y: [nat.lxtx], mode: 'markers', name: '자연 신호 → De', marker: { color: C.natural, size: 13, symbol: 'star' },
      error_y: { type: 'data', array: [nat.lxtx_error], color: C.natural }, hovertemplate: `De ${fmt(d.de)} s<extra></extra>` });
    shapes.push({ type: 'line', x0: 0, x1: d.de, y0: nat.lxtx, y1: nat.lxtx, line: { color: C.natural, dash: 'dot', width: 1 } },
                { type: 'line', x0: d.de, x1: d.de, y0: 0, y1: nat.lxtx, line: { color: C.natural, dash: 'dot', width: 1 } });
  }
  plot('dDR', traces, { ...BASE, shapes, title: title('Dose-response curve' + (d.de == null ? ' · no De' : '')),
    xaxis: ax({ title: '재생 선량 (s)', rangemode: 'tozero' }), yaxis: ax({ title: 'Lx/Tx', rangemode: 'tozero' }), showlegend: 'big' }, PC);
}

// Analyst 화면 ③(Lx/Tx 표)과 ④(곡선 적합 결과). d = dose_response 결과(같은 옵션·같은 시드라 De가 표와 같다).
// Analyst처럼 Signal·Test Signal은 신호 구간 합계, BG·Test BG는 신호 구간 채널 수로 환산한 배경.
const FIT_EQ = {
  LIN: 'y = a + b·x', QDR: 'y = a + b·x + c·x²', EXP: 'y = a·(1 − exp(−(x + c)/b))',
  'EXP+LIN': 'y = a·(1 − exp(−(x + c)/b) + g·x)', 'EXP+EXP': 'y = a1·(1 − exp(−x/b1)) + a2·(1 − exp(−x/b2))' };
const sig3 = v => v == null ? '—' : Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0) ? Number(v).toExponential(2) : Number(v).toPrecision(4);
function renderSarDetail(d, err) {
  const t = $('lxtx'), box = $('fitBox'); t.replaceChildren(); box.replaceChildren();
  if (!d) { $('lxtxNote').textContent = ''; box.append(el('p', '계산하지 못함: ' + (err || ''), 'note')); return; }
  const h = el('tr'); ['', 'Dose (s)', 'Signal', 'BG', 'Test Signal', 'Test BG', 'Lx/Tx', 'Lx/Tx Err', '적합'].forEach(x => h.append(el('th', x))); t.append(h);
  d.points.forEach(p => {
    const r = el('tr', null, p.used === false && p.name !== 'Natural' ? 'off' : '');
    const name = p.name === 'Natural' ? 'N' : p.name + (p.repeated ? ' (반복)' : '');
    r.append(el('td', name), el('td', p.name === 'Natural' ? 'Natural' : fmt(p.dose, 0), 'num'), el('td', fmt(p.signal, 0), 'num'), el('td', fmt(p.bg, 1), 'num'),
      el('td', fmt(p.test_signal, 0), 'num'), el('td', fmt(p.test_bg, 1), 'num'), el('td', fmt(p.lxtx, 3), 'num'), el('td', fmt(p.lxtx_error, 3), 'num'),
      el('td', p.name === 'Natural' ? '—' : p.used == null ? '' : p.used ? '사용' : '제외'));
    t.append(r);
  });
  $('lxtxNote').textContent = '· Lx/Tx = (Signal − BG) / (Test Signal − Test BG)';

  const o = d.options, F = d.fit_detail;
  box.append(el('p', `Curve fitting: ${d.fit}` + (o.fit_weighting === 'analyst' ? ' · 1/σ² 가중' : ' · Luminescence 가중') + (o.force_origin ? ' · 원점 통과' : ''), 'axis'), el('p', FIT_EQ[d.fit] || d.formula || '', 'eq'));
  const dl = el('dl');
  const row = (k, v) => dl.append(el('dt', k), el('dd', v));
  if (F) {
    F.params.forEach(p => row(p.name, `${sig3(p.estimate)} ± ${sig3(p.std_error)}`));
    row('평균 편차', sig3(F.avg_dev) + ' (Lx/Tx)');
    row('Reduced χ²', fmt(F.reduced_chi2, 2));
  } else row('계수', '적합 객체 없음');
  box.append(dl);
  const res = el('dl');
  const row2 = (k, v) => res.append(el('dt', k), el('dd', v));
  row2('De (s)', d.de == null ? '계산 불가' : `${fmt(d.de, 2)} ± ${fmt(d.de_error, 2)}`);
  if (o.de_error === 'interpolate') row2('De 범위', `${fmt(d.de_error_lower, 2)} – ${fmt(d.de_error_upper, 2)} (Ln/Tn ± 오차 보간` + (o.fit_error ? ' + 평균 편차)' : ')'));
  else row2('오차 방식', `Monte Carlo ${o.n_mc}회`);
  row2('Recycling', arr(d.recycling).length ? arr(d.recycling).map(r => `${fmt(r.ratio, 2)} ± ${fmt(r.error, 2)} (${r.label})`).join(', ') : '반복점 없음');
  row2('Recuperation', arr(d.recuperation).length ? arr(d.recuperation).map(r => `${fmt(r.percent, 1)} ± ${fmt(r.error, 1)}% (${r.label})`).join(', ') : '0 선량점 없음');
  box.append(el('p', '결과', 'axis'), res);
  box.append(el('p', '평균 편차 = √(Σ(예측 − 측정)²/n), Duller 2007 식 7. Analyst의 Average error in fit과 값이 다를 수 있음(식 확인 중).', 'note'),
    el('p', 'Reduced χ² = Σ((측정 − 예측)/오차)²/(n − 계수 수). 회색 행 = 적합에서 뺀 점. 계수 오차는 잔차로 키우지 않은 값(1/σ² 가중일 때).', 'note'));
}

function drawHist(u) {
  // 구간 개수는 직접 센다(Plotly 자동 히스토그램이 맨 끝 값을 화면 범위에서 빠뜨리는 경우가 있었다).
  const units = U(), all = units.filter(x => x.de != null).map(x => x.de);
  if (!all.length) { plotMessage('dHist', 'De가 계산된 단위 없음'); return; }
  const lo = Math.min(...all), hi = Math.max(...all);
  const NB = 15, size = (hi - lo) / NB || 1, edges = [...Array(NB)].map((_, k) => lo + k * size);
  const count = a => { const c = Array(NB).fill(0); a.forEach(x => c[Math.min(NB - 1, Math.floor((x.de - lo) / size))]++); return c; };
  const ok = units.filter((x, i) => x.de != null && run.dec[i]), no = units.filter((x, i) => x.de != null && !run.dec[i]);
  const noDe = units.length - all.length;
  const bar = (a, name, color) => ({ type: 'bar', name, x: edges.map(e => e + size / 2), y: count(a), width: size,
    marker: { color, line: { color: '#fff', width: 1 } }, customdata: edges.map(e => `${e.toFixed(0)}–${(e + size).toFixed(0)}`),
    hovertemplate: '%{customdata} s: %{y}개<extra>' + name + '</extra>' });
  const shapes = u.de == null ? [] : [{ type: 'line', x0: u.de, x1: u.de, y0: 0, y1: 1, yref: 'paper', line: { color: C.ink, width: 1.5, dash: 'dash' } }];
  plot('dHist', [bar(no, `Reject (${no.length})` + (noDe ? ` · De 계산 불가 ${noDe}개 제외` : ''), C.fail), bar(ok, `Accept (${ok.length})`, C.pass)],
    { ...BASE, barmode: 'stack', shapes, title: title('Histogram'), xaxis: ax({ title: 'De (s)' }), yaxis: ax({ title: '개수' }), showlegend: 'big' }, PC);
}

// 가중 히스토그램(Analyst의 Weighted histogram): Accept한 De마다 넓이 1인 가우스 곡선(폭 = De 오차)을 그려 더한다.
// 정밀한 값은 좁고 높게, 불확실한 값은 낮고 넓게 보인다. 넓이 합 = Accept 개수.
function drawWHist(u) {
  const P = U().filter((x, i) => run.dec[i] && x.de != null && x.de_error > 0);
  if (!P.length) { plotMessage('dWHist', 'Accept한 De 없음'); return; }
  if (!$('dWHist').data) $('dWHist').replaceChildren();
  const lo = Math.min(...P.map(p => p.de - 3 * p.de_error)), hi = Math.max(...P.map(p => p.de + 3 * p.de_error));
  const x = [...Array(301)].map((_, k) => lo + (hi - lo) * k / 300);
  const y = x.map(v => P.reduce((t, p) => t + Math.exp(-0.5 * ((v - p.de) / p.de_error) ** 2) / (p.de_error * Math.sqrt(2 * Math.PI)), 0));
  const shapes = u.de == null ? [] : [{ type: 'line', x0: u.de, x1: u.de, y0: 0, y1: 1, yref: 'paper', line: { color: C.ink, width: 1.5, dash: 'dash' } }];
  plot('dWHist', [{ x, y, mode: 'lines', fill: 'tozeroy', fillcolor: 'rgba(0,158,115,0.15)', line: { color: C.pass, width: 1.5 },
    name: `Accept (${P.length})`, hovertemplate: '%{x:.0f} s: %{y:.3g}<extra></extra>' }],
    { ...BASE, shapes, title: title('Weighted histogram'), xaxis: ax({ title: 'De (s)' }), yaxis: ax({ title: '밀도 (1/s)', rangemode: 'tozero' }), showlegend: 'big' });
}

// 방사형 그래프. 원점에서 뻗는 직선 하나가 De 값 하나다(기울기 = log De − log 중심값).
// 두 축의 단위가 달라서 호는 화면 픽셀 기준으로 원이어야 한다(R도 그렇게 그린다). 한 번 그려 영역 크기를 잰 뒤 다시 그린다.
function drawRadial(u) {
  const A = run.age, gd = $('dRadial');
  if (!A.ok) { plotMessage('dRadial', '방사형 그래프를 그릴 수 없음: ' + A.error); return; }
  if (!gd.data) gd.replaceChildren();
  const P = A.distribution.points, z0 = Math.log(A.distribution.central_de), des = P.map(p => p.de);
  const X = Math.max(...P.map(p => p.radial_x)) * 1.3;
  const lo = Math.min(...des), hi = Math.max(...des);
  const raw = (hi - lo) / 4 || lo / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= raw);
  const ticks = []; for (let v = Math.max(step, Math.floor(lo / step) * step); v <= Math.ceil(hi / step) * step + 1e-9; v += step) ticks.push(v);
  const selPt = run.dec[sel] ? P.findIndex(p => Math.abs(p.de - u.de) < 1e-6) : -1;
  const layout = Y => ({ ...BASE, title: title('Radial plot'),
    xaxis: ax({ title: '정밀도 (1/상대오차)', range: [0, X] }), yaxis: ax({ title: '표준화 거리', range: [-Y, Y] }), showlegend: 'big' });
  const pts = { x: P.map(p => p.radial_x), y: P.map(p => p.radial_y), mode: 'markers', name: 'Accept한 De', marker: { color: C.pass, size: 9 },
    text: P.map(p => `De ${fmt(p.de)} ± ${fmt(p.de_error)} s`), hovertemplate: '%{text}<extra></extra>' };
  let Y = Math.max(3, ...P.map(p => Math.abs(p.radial_y))) * 1.15;
  plot(gd, [pts], layout(Y));
  const W = gd._fullLayout._size.w, H = gd._fullLayout._size.h, r = W * 0.78;
  const arcPt = (s, rad, Yv) => { const m = s * (H / (2 * Yv)) / (W / X), px = rad / Math.sqrt(1 + m * m); return [px * X / W, m * px * 2 * Yv / H]; };
  const sOf = v => Math.log(v) - z0, sMax = Math.max(...ticks.map(v => Math.abs(sOf(v))));
  for (let i = 0; i < 40 && Math.abs(arcPt(sMax, r * 1.1, Y)[1]) > Y * 0.95; i++) Y *= 1.1;
  const sLo = sOf(ticks[0]), sHi = sOf(ticks[ticks.length - 1]);
  const arc = [...Array(81)].map((_, i) => arcPt(sLo + (sHi - sLo) * i / 80, r, Y));
  const seg = f => ({ x: ticks.flatMap(v => [...f(v).map(q => q[0]), null]), y: ticks.flatMap(v => [...f(v).map(q => q[1]), null]) });
  const grey = { color: C.muted, width: 1 }, end0 = arcPt(0, r, Y)[0];
  const traces = [
    { x: [0, end0, end0, 0], y: [2, 2, -2, -2], mode: 'lines', fill: 'toself', fillcolor: 'rgba(108,122,121,0.15)', line: { width: 0 }, hoverinfo: 'skip', name: '±2' },
    { ...seg(v => [[0, 0], arcPt(sOf(v), r, Y)]), mode: 'lines', line: { color: C.line, width: 1 }, hoverinfo: 'skip', showlegend: false },
    { x: [0, end0], y: [0, 0], mode: 'lines', line: { color: C.fit, dash: 'dash' }, name: `중심값 ${fmt(A.distribution.central_de)} s`, hoverinfo: 'skip' },
    { x: arc.map(a => a[0]), y: arc.map(a => a[1]), mode: 'lines', line: grey, hoverinfo: 'skip', showlegend: false },
    { ...seg(v => [arcPt(sOf(v), r, Y), arcPt(sOf(v), r * 1.025, Y)]), mode: 'lines', line: grey, hoverinfo: 'skip', showlegend: false },
    { x: ticks.map(v => arcPt(sOf(v), r * 1.045, Y)[0]), y: ticks.map(v => arcPt(sOf(v), r * 1.045, Y)[1]), mode: 'text', text: ticks.map(String),
      textposition: 'middle right', textfont: { size: 11, color: C.muted }, hoverinfo: 'skip', showlegend: false },
    pts];
  if (selPt >= 0) traces.push({ x: [P[selPt].radial_x], y: [P[selPt].radial_y], mode: 'markers', name: '선택', hoverinfo: 'skip',
    marker: { size: 18, color: 'rgba(0,0,0,0)', line: { color: C.ink, width: 1.5 } } });
  plot(gd, traces, layout(Y));
}

// 디스크 지도. A: 선택한 디스크의 10×10 구멍(번호는 왼쪽 위부터 가로 순서로 가정). B: 디스크 전체.
function renderMap() {
  const units = U(), u = units[sel], map = $('map'); map.replaceChildren();
  const cell = (label, k) => {
    const c = el('div', label, 'cell');
    if (k >= 0) {
      const x = units[k];
      c.classList.add(run.dec[k] ? 'pass' : 'fail');
      c.title = `${unitLabel(x)} · De ${fmt(x.de)} s`; c.onclick = () => select(k);
      if (k === sel) c.classList.add('cur');
    }
    map.append(c);
  };
  if (run.mode === 'single_grain') {
    map.className = 'map';
    $('mapDisc').value = u.position;
    $('mapTitle').textContent = '디스크 지도';
    $('mapNote').textContent = '구멍 번호는 왼쪽 위부터 가로 순서로 배치함(실제 디스크 배치와 같은지 확인 필요).';
    for (let g = 1; g <= 100; g++) cell(g, units.findIndex(x => x.position === u.position && x.grain === g));
  } else {
    map.className = 'map discs';
    $('mapTitle').textContent = '디스크 전체';
    $('mapNote').textContent = 'B 모드는 디스크 하나가 분석 단위임.';
    units.forEach((x, k) => cell(x.position, k));
  }
}
$('mapDisc').onchange = e => { const k = U().findIndex(x => x.position == e.target.value); if (k >= 0) select(k); };

// 선택한 단위의 QC 기준별 값(통과·탈락의 이유)
function renderQC(u) {
  const t = $('qc'); t.replaceChildren();
  const h = el('tr'); ['기준', '값', '임계값', '판정'].forEach(x => h.append(el('th', x))); t.append(h);
  arr(run.sar.qc).filter(q => q.position === u.position && (run.mode !== 'single_grain' || q.grain === u.grain)).forEach(q => {
    const r = el('tr'), ok = q.status === 'OK';
    r.append(el('td', q.criteria), el('td', fmt(q.value, 3), 'num'), el('td', q.threshold == null ? '—' : q.threshold, 'num'), el('td', ok ? '● 통과' : '✕ 탈락', ok ? 'ok' : 'no'));
    t.append(r);
  });
}

function renderTable() {
  const t = $('units'), only = $('onlyPass').checked; t.replaceChildren();
  const sgMode = run.mode === 'single_grain';
  const h = el('tr'); [...(sgMode ? ['디스크', '알갱이'] : ['디스크']), 'De (s)', '자동 판정', '최종 판정', 'Recycling', '적합', '경고'].forEach(x => h.append(el('th', x))); t.append(h);
  let n = 0;
  U().forEach((u, i) => {
    const ok = run.dec[i]; if (only && !ok) return; n++;
    const r = el('tr', null, 'pick'); r.dataset.i = i;
    (sgMode ? [u.position, u.grain] : [u.position]).forEach(x => r.append(el('td', x, 'num')));
    const w = el('td', u.warning ? '있음' : ''); if (u.warning) w.title = u.warning;
    const [txt, cls] = DEC(ok);
    r.append(el('td', `${fmt(u.de)} ± ${fmt(u.de_error)}`, 'num'), el('td', AUTO(u) ? 'Accept' : 'Reject'),
             el('td', txt + (ok === AUTO(u) ? '' : ' (수동)'), cls),
             el('td', fmt(u.recycling_ratio, 3), 'num'), el('td', u.fit ?? ''), w);
    if (i === sel) r.classList.add('sel');
    r.onclick = () => select(i); t.append(r);
  });
  $('tableCount').textContent = `${n}개 표시 / 전체 ${U().length}개`;
}
// Analyst처럼 판정하면 다음 단위로 넘어간다. De가 없는 단위는 Accept할 수 없다(모델에 넣을 값이 없음).
function decide(ok) {
  if (ok && U()[sel].de == null) return;
  const b = $(ok ? 'accBtn' : 'rejBtn');   // 키보드(A/R)로 눌러도 누른 버튼에 검은 테두리를 잠깐 보인다
  b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit');
  if (run.dec[sel] !== ok) { run.dec[sel] = ok; renderTable(); refreshAge(); }
  select(sel + 1);
}
$('accBtn').onclick = () => decide(true);
$('rejBtn').onclick = () => decide(false);
$('onlyPass').onchange = renderTable;
$('prevBtn').onclick = () => select(sel - 1);
$('nextBtn').onclick = () => select(sel + 1);
document.addEventListener('keydown', e => {
  if (!run || tab !== 'calc' || $('dock').classList.contains('open') || e.metaKey || e.ctrlKey || e.altKey || /INPUT|SELECT/.test(document.activeElement.tagName)) return;
  if (e.key === 'ArrowLeft') select(sel - 1); else if (e.key === 'ArrowRight') select(sel + 1);
  else if (e.key === 'a' || e.key === 'A') decide(true); else if (e.key === 'r' || e.key === 'R') decide(false);
});

// ---- 03 모델
function renderModel() {
  const A = run.age, box = $('modelBox'); box.replaceChildren();
  if (!A.ok) { box.append(el('p', '계산할 수 없음: ' + A.error)); return; }
  const R = A.result, rec = A.recommendation;
  box.append(el('p', MODE_LABEL[run.mode] + ' · ' + (A.model_source === 'rule' ? '규칙 추천' : '사용자 지정'), 'axis'),
             el('div', `추천 모델: ${rec.model}`, 'big'));
  const ul = el('ul'); arr(rec.reasons).forEach(x => ul.append(el('li', x))); box.append(ul);
  if (R.model === 'FMM') {
    const tt = el('table'), h = el('tr'); ['성분', '선량 (s)', '비율'].forEach(x => h.append(el('th', x))); tt.append(h);
    arr(R.components).forEach((c, k) => { const r = el('tr'); [k + 1, `${fmt(c.dose)} ± ${fmt(c.dose_error)}`, `${fmt(100 * c.proportion, 0)}%`].forEach(x => r.append(el('td', x, 'num'))); tt.append(r); });
    box.append(el('p', 'FMM은 연대로 쓸 성분을 고르지 않음(연구자 판단).'), tt);
  } else {
    box.append(el('p', `대표 선량: ${fmt(R.dose)} ± ${fmt(R.dose_error)} s`, 'big'));
  }
  const changed = U().filter((u, i) => run.dec[i] !== AUTO(u)).length;
  box.append(el('p', `사용한 De ${R.n}개(Accept) · 수동 변경 ${changed}개 · 과분산 ${fmt(A.distribution.od_rel)}% · sigmab ${R.sigmab == null ? '미사용' : R.sigmab}. 최소 개수 기준은 연구자 확인 대기.`, 'note'),
             el('p', `${R.package} ${R.package_version} · R ${run.meta.r_version}`, 'note'));
}

// ---- 시작
if (!window.Plotly) document.querySelectorAll('.plot').forEach(p => p.replaceChildren(el('div', '그래프 라이브러리를 불러오지 못함. 표와 텍스트는 표시됨.', 'empty')));
renderContext();
renderFile();
fillGrains();
go(location.hash.slice(1));
document.fonts.ready.then(() => go(location.hash.slice(1)));   // 글꼴이 바뀌면 탭·버튼 폭이 달라지므로 다시 맞춘다
let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => {
  document.querySelectorAll('.plot').forEach(gd => { if (gd.data) { squareH(gd); Plotly.relayout(gd, { ...legendLayout(gd), autosize: true }); } });   // 폭이 바뀌면 정사각형 높이와 범례 위치도 다시 계산
  if (run && tab === 'calc') drawRadial(U()[sel]);
  placePill();   // 좁은 화면 경계를 넘으면 탭 여백이 바뀐다
}, 150); });
