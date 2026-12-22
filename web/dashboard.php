<?php
// web/dashboard.php — 샘플 하나의 대시보드 화면 틀.
// 파일 구성(inspect.json)만 페이지에 싣고, 곡선·SAR·모델은 assets/app.js가 api.php로 그때그때 받는다.

declare(strict_types=1);

require __DIR__ . '/../php/bridge.php';

$id = (string) ($_GET['id'] ?? '');
$dir = sample_dir($id);
$meta = $dir ? read_json($dir . '/meta.json') : null;
// 레코드 표를 디스크별 파일로 나누기 전(2026-12-04 이전)에 올린 큰 파일은 inspect.json이 수십 MB라
// 풀면 memory_limit을 넘긴다. 그런 샘플은 열지 않고 다시 올리라고 안내한다.
$legacy_big = $dir && !is_dir($dir . '/records') && is_file($dir . '/inspect.json') && filesize($dir . '/inspect.json') > 8 * 1048576;
$inspect = $dir && !$legacy_big ? read_json($dir . '/inspect.json') : null;
$error = null;

if ($legacy_big) {
    $error = '예전 방식으로 저장된 큰 파일이라 열지 않음. 같은 파일을 다시 업로드하면 열림.';
} elseif ($meta === null || $inspect === null) {
    http_response_code(404);
    $error = '샘플을 찾을 수 없음.';
} elseif (!$inspect['ok']) {
    $error = '파일 읽기 실패: ' . $inspect['error'];
}
?>
<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="only light">
<title><?= $meta ? h($meta['original_name']) . ' · ' : '' ?>Luminous</title>
<link rel="stylesheet" href="assets/app.css">
</head>
<body>
<?php if ($error): ?>
  <div class="page">
    <p class="axis">대시보드</p>
    <div class="card error"><?= h($error) ?></div>
    <a class="bracket" href="./">업로드로 돌아가기</a>
  </div>
<?php else: ?>
<div class="layout">
  <nav>
    <div class="id"><div class="brand">Luminous</div>
    <div class="file" title="<?= h($meta['original_name']) ?>"><?= h($meta['original_name']) ?></div></div>
    <!-- 상단 탭: 선택 박스(pill) 하나가 탭 사이를 좌우로 미끄러진다. 바로가기는 마우스를 올리거나 키보드 초점이 오면 펼침. -->
    <ul class="tree" id="tree">
      <li class="pill" id="pill" aria-hidden="true"></li>
      <li data-v="upload"><a class="tab" href="#upload"><span class="dot"></span>업로드</a></li>
      <li data-v="calc"><a class="tab" href="#calc"><span class="dot"></span>De 계산 및 분포</a>
        <div class="sub"><ul><li><a href="#sigcurve">신호곡선</a></li><li><a href="#dresult">SAR 분석</a></li></ul></div></li>
      <li data-v="model"><a class="tab" href="#model"><span class="dot"></span>연령 모델</a></li>
    </ul>
    <!-- 분석조건 카드: 상단 탭바 아래에 항상 고정. 카드와 버튼은 한 몸(.drawer)이라 버튼을 누르면 카드가 붙은 채 함께 내려옴. 모든 탭에서 같은 폼 하나를 씀. -->
    <div class="dock" id="dock">
      <div class="drawer">
      <div class="sheet" id="dockSheet">
        <form id="runForm">
          <div class="row">
            <label>측정 방식 <b id="modeVal"></b></label>
            <!-- 구간 = 시작 채널 : 끝 채널. ':'는 고정이고 숫자 두 칸만 입력한다. -->
            <label>신호 구간 <span class="range"><input type="number" id="sig1" min="1" placeholder="6" required><i>:</i><input type="number" id="sig2" min="1" placeholder="10" required></span></label>
            <label>배경 구간 <span class="range"><input type="number" id="bg1" min="1" placeholder="81" required><i>:</i><input type="number" id="bg2" min="1" placeholder="100" required></span></label>
          </div>
          <!-- Analyst SAR 화면의 오른쪽 패널(Parameters · Error Calculations · Acceptance Criteria)과 Curve Fitting 메뉴.
               값은 그대로 R(run.R의 options)로 넘어가 De와 Accept/Reject 판정을 다시 계산한다. 기본값 = Luminescence 기본값. -->
          <div class="sarset" id="sarset">
            <fieldset>
              <legend>곡선 적합</legend>
              <label>적합식 <select id="optFit">
                <option value="LIN">Linear · y = a + bx</option>
                <option value="QDR">Quadratic · y = a + bx + cx²</option>
                <option value="EXP" selected>Exponential · y = a(1 − e^(−(x+c)/b))</option>
                <option value="EXP+LIN">Exponential + linear</option>
                <option value="EXP+EXP">Sum of two exponentials</option>
              </select></label>
              <label>가중치 <select id="optWeight">
                <option value="luminescence" selected>Luminescence (1/σ 정규화)</option>
                <option value="analyst">Analyst (1/σ², 카이제곱 최소화)</option>
              </select></label>
              <label class="chk"><input type="checkbox" id="optOrigin">Force growth curve through origin</label>
              <label class="chk"><input type="checkbox" id="optRepeated" checked>Use recycled points for fitting</label>
              <label class="chk"><input type="checkbox" id="optPrevBg">Use prev. BG for test dose</label>
            </fieldset>
            <fieldset>
              <legend>오차 계산</legend>
              <label>Measurement error <span class="unit"><input type="number" id="optMeasErr" min="0" max="50" step="0.1" value="0">%</span></label>
              <label class="chk"><input type="radio" name="optDeErr" value="mc" checked>Monte Carlo <span class="unit"><input type="number" id="optNmc" min="10" max="10000" step="10" value="100">회</span></label>
              <label class="chk"><input type="radio" name="optDeErr" value="interpolate">Ln/Tn ± 오차를 곡선에 내리기(Analyst 기본)</label>
              <label class="chk indent"><input type="checkbox" id="optFitErr" checked>Incorporate error on curve fitting</label>
            </fieldset>
            <fieldset>
              <legend>Acceptance criteria</legend>
              <label class="chk"><input type="checkbox" id="optUseErr">Use errors when applying criteria</label>
              <label class="chk crit"><input type="checkbox" id="onRecycling" checked>Recycling ratio limit <span class="unit"><input type="number" id="optRecycling" min="0" step="0.5" value="10">%</span></label>
              <label class="chk crit"><input type="checkbox" id="onTestdose" checked>Max test dose error <span class="unit"><input type="number" id="optTestdose" min="0" step="0.5" value="10">%</span></label>
              <label class="chk crit"><input type="checkbox" id="onPalaeo" checked>Max palaeodose error <span class="unit"><input type="number" id="optPalaeo" min="0" step="0.5" value="10">%</span></label>
              <label class="chk crit"><input type="checkbox" id="onRecup" checked>Max recup. <select id="optRecupRef"><option value="natural">% of N</option><option value="largest">% of largest R</option></select>
                <span class="unit"><input type="number" id="optRecup" min="0" step="0.5" value="10">%</span></label>
              <label class="chk"><input type="checkbox" id="optTn3">Tn signal more than 3 sigma above BG</label>
              <label class="chk"><input type="checkbox" id="optExceed" checked>De가 최대 재생 선량보다 크면 탈락</label>
            </fieldset>
          </div>
          <div class="notes">
            <p class="note">설정을 바꾸고 De 계산을 누르면 모든 단위를 다시 계산하고 Accept/Reject를 다시 판정함.</p>
            <p class="note">가중치: Analyst는 1/σ²로 적합함(스크린샷 알갱이에서 De 2361.44 s 재현). Luminescence 기본은 1/σ 정규화라 De가 달라질 수 있음.</p>
            <p class="note">Measurement error는 L과 T 측정 각각에 더함(Duller 2007). Analyst와 같은 방식.</p>
            <p class="note">Monte Carlo를 끄면 De 오차 = Ln/Tn ± 오차를 적합 곡선에 내린 범위의 절반. Incorporate error는 평균 편차(Duller 2007 식 7)를 더함.</p>
            <p class="note" id="runHint"></p>
          </div>
        </form>
      </div>
      <button type="button" class="handle" id="dockBtn" aria-expanded="false" aria-controls="dockSheet">분석조건 설정<span class="note" id="dockNote"></span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4"/></svg></button>
    </div></div>
  </nav>

  <main class="panel">
    <div class="context" id="context"></div>

    <section class="view" id="upload">
      <p class="axis">업로드</p>
      <!-- 이미 올린 파일을 보는 화면이라 끌어다 놓기 영역은 숨겨 두고, '다른 파일 올리기'를 누르면 보인다. -->
      <div class="headrow"><h2>측정 파일 올리기</h2><button class="btn" type="button" id="reupBtn">다른 파일 올리기</button></div>
      <!-- 업로드 처리는 index.php가 한다(저장 → inspect → 새 대시보드로 이동). -->
      <form method="post" action="./" enctype="multipart/form-data" id="upForm" hidden>
        <label class="drop" id="drop">
          <input type="file" name="bin" accept=".bin,.BIN,.binx,.BINX,.rda,.rdata,.RData" hidden>
          <b>BIN / BINX / RDA 파일을 끌어다 놓기</b><span class="note">또는 눌러서 선택 · 올리면 파일 구성을 읽고 새 대시보드로 이동(수 초 소요)</span>
        </label>
      </form>

      <h3 id="file">업로드 파일정보</h3>
      <div class="card facts" id="facts"></div>
      <h3>레코드 목록</h3>
      <!-- 단일 알갱이 파일은 레코드가 수만 개라 디스크 하나씩 불러와 보인다(api.php records). -->
      <div class="row">
        <label>디스크 <select id="recPos"></select></label>
        <span class="note" id="recNote"></span>
      </div>
      <div class="tablewrap"><table id="discs"></table></div>
      <div class="card cols">
        <div class="headrow"><span class="note">표시할 열 · 체크하면 표에 추가</span><button class="btn" type="button" id="colsNone">전체 선택 해제</button></div>
        <div id="cols"></div>
      </div>

      <h3 id="uplist">최근 업로드 목록(최근 10개 파일)</h3>
      <?php sample_table(list_samples(), $id); ?>
    </section>

    <!-- De 계산 전에는 곡선만 보이고, 계산하면 그 아래에 분포 결과(distBody)가 나타난다. -->
    <section class="view" id="calc">
      <p class="axis">De 계산 및 분포</p>
      <h2>신호 곡선</h2>
      <div class="row" id="sigcurve">
        <label>디스크 <select id="selPos"></select></label>
        <label id="grainLabel">알갱이 <select id="selGrain"></select></label>
        <label>측정 <select id="selRec"></select></label>
      </div>
      <div class="howto"></div>
      <div class="plotbox"><div id="curvePlot" class="plot tall"></div></div>
      <p class="note" id="curveInfo"></p>

      <!-- 설정 폼(runForm)은 상단 분석조건 카드에 있고, 실행 버튼만 여기 둔다. -->
      <div class="row" id="runRow">
        <button type="submit" form="runForm" class="btn primary" id="runBtn">De 계산</button>
        <button type="button" class="btn" id="optReset">설정 기본값으로</button>
        <progress id="runProg" max="1" value="0" hidden></progress>
        <span class="note" id="runStatus"></span>
      </div>
      <p class="note">신호·배경 구간과 SAR 설정은 상단 '분석조건 설정'에서 바꿈. 결과는 이 아래에 표시됨.</p>

      <div id="distBody" hidden>
        <h2 id="dresult">De 분포</h2>
        <p class="note no" id="staleNote" hidden></p>
        <div class="selbar">
          <button class="btn" id="prevBtn" title="이전 (←)">이전</button>
          <span class="big" id="selTitle"></span>
          <span id="selDetail"></span>
          <button class="btn" id="nextBtn" title="다음 (→)">다음</button>
          <button class="btn" id="accBtn" title="Accept (A) · 누르면 다음 단위로">Accept</button>
          <button class="btn" id="rejBtn" title="Reject (R) · 누르면 다음 단위로">Reject</button>
          <span class="note">표·지도를 누르거나 ← → 키로 이동 · A / R 키로 Accept / Reject(누르면 다음으로)</span>
        </div>
        <div class="howto"></div>
        <div class="dash" id="dplots">
          <div class="plotbox"><div id="dCurve" class="plot"></div></div>
          <div class="plotbox"><div id="dDR" class="plot"></div></div>
          <div class="plotbox"><div id="dHist" class="plot"></div></div>
          <div class="plotbox"><div id="dWHist" class="plot"></div></div>
          <div class="plotbox"><div id="dRadial" class="plot"></div></div>
        </div>
        <div class="sardetail" id="dsar">
          <div>
            <h3>Lx/Tx 표 <span class="note" id="lxtxNote"></span></h3>
            <div class="tablewrap"><table id="lxtx"></table></div>
          </div>
          <div>
            <h3>곡선 적합 결과</h3>
            <div class="card" id="fitBox"><p class="note">단위를 고르면 표시됨.</p></div>
          </div>
        </div>
        <p class="note">Histogram · Weighted histogram: 점선 = 선택한 단위. Radial plot: Accept한 De만 표시. 호의 눈금 = De(s). De는 원점(왼쪽 0)에서 점을 지나는 직선을 오른쪽 호까지 연장해 읽음. 회색 띠(±2) 안이면 자기 오차 범위에서 중심값과 같음.</p>
        <div class="lower">
          <div id="dmap">
            <div class="row"><b id="mapTitle"></b> <select id="mapDisc"></select></div>
            <div class="map" id="map"></div>
            <div class="legend"><span><i style="background:var(--pass)"></i>Accept</span><span><i style="background:var(--fail)"></i>Reject</span>
              <span><i style="box-shadow:inset 0 0 0 0.5px var(--slate-smoke)"></i>파일에 없음</span></div>
            <p class="note" id="mapNote"></p>
          </div>
          <div>
            <div class="row" id="dtable"><b>분석 단위별 결과</b>
              <label class="switch"><input type="checkbox" id="onlyPass"><span class="track"><span class="knob"></span></span>Accept만 보기</label>
              <span class="note" id="tableCount"></span></div>
            <div class="tablewrap"><table id="units"></table></div>
            <p class="note" id="failedNote"></p>
            <h3 id="dqc">선택한 단위의 QC</h3>
            <div class="tablewrap"><table id="qc"></table></div>
            <p class="note" id="optNote"></p>
          </div>
        </div>
      </div>
    </section>

    <section class="view" id="model">
      <p class="axis">연령 모델</p>
      <h2>통계기반 모델 추천</h2>
      <div class="card" id="modelBox"><p class="note">De 계산 대기.</p></div>
    </section>
  </main>
</div>
<div class="chip" id="chip"></div>

<script id="boot" type="application/json"><?= json_encode(
    ['id' => $id, 'file' => $meta['original_name'], 'inspect' => $inspect['result'], 'meta' => $inspect['meta']],
    JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP
) ?></script>
<script src="assets/vendor/plotly-basic-2.35.2.min.js"></script>
<script src="assets/drop.js"></script>
<script src="assets/app.js"></script>
<?php endif; ?>
</body>
</html>
