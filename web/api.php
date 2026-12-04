<?php
// web/api.php — 대시보드(assets/app.js)의 fetch를 받아 R(run.R)을 실행하고 결과 JSON을 그대로 돌려준다.
//
// 요청: POST {"id": "<샘플 id>", "action": "<동작>", "args": {...}}
// 응답: run.R의 출력 그대로 {"ok", "action", "result" | "error", "meta"}
//
// 측정 파일 경로는 서버가 붙인다. 브라우저가 보낸 args는 동작별 허용 키만 R로 넘긴다
// (path, progress_file처럼 서버 파일을 가리키는 인자를 브라우저가 정하지 못하게).

declare(strict_types=1);

require __DIR__ . '/../php/bridge.php';

// 동작 => [허용 args 키, 측정 파일 필요 여부, 결과 기록 파일(null이면 표시용이라 남기지 않음)]
const ACTIONS = [
    'curve' => [['position', 'record_index', 'grain', 'mode'], true, null],
    'dose_response' => [['position', 'signal_integral', 'background_integral', 'grain', 'mode', 'seed', 'options'], true, null],
    // 전체 SAR은 수 분 걸릴 수 있어 뒤에서 돌린다: sar_start로 시작, sar_status를 몇 초마다 불러 진행·결과를 받음.
    'sar_start' => [['positions', 'signal_integral', 'background_integral', 'mode', 'seed', 'options'], true, null],
    'sar_status' => [[], false, 'sar.json'],
    'age_model' => [['de', 'de_error', 'sigmab', 'model', 'max_k', 'selection'], false, 'age_model.json'],
    'records' => [['position'], false, null],   // R을 부르지 않음(아래에서 파일을 그대로 보냄)
];

header('Content-Type: application/json; charset=utf-8');

function fail(int $code, string $msg): void
{
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    fail(405, 'POST 요청만 받음.');
}

$req = json_decode((string) file_get_contents('php://input'), true);
$action = is_array($req) ? ($req['action'] ?? null) : null;
if (!is_string($action) || !isset(ACTIONS[$action]) || !is_array($req['args'] ?? null)) {
    fail(400, '잘못된 요청 형식.');
}

$dir = sample_dir((string) ($req['id'] ?? ''));
if ($dir === null || !is_dir($dir)) {
    fail(404, '샘플을 찾을 수 없음.');
}

// 디스크 하나의 레코드 표: inspect가 써 둔 records/{position}.json을 R 없이 그대로 보낸다(풀지 않으므로 메모리를 거의 안 씀).
if ($action === 'records') {
    $pos = $req['args']['position'] ?? null;
    $file = is_int($pos) && $pos >= 0 ? $dir . '/records/' . $pos . '.json' : null;
    if ($file === null || !is_file($file)) {
        fail(404, '그 디스크의 레코드 파일이 없음.');
    }
    echo '{"ok":true,"action":"records","result":';
    readfile($file);
    echo '}';
    exit;
}

[$keys, $needs_file, $keep_as] = ACTIONS[$action];
$args = array_intersect_key($req['args'], array_flip($keys));

if ($needs_file) {
    $args['path'] = sample_input($dir);
    if ($args['path'] === null) {
        fail(404, '측정 파일이 없음.');
    }
}

if ($action === 'sar_start') {
    try {
        start_r_job('sar', $args, $dir, 'sar');
    } catch (RuntimeException $e) {
        fail(500, $e->getMessage());
    }
    echo json_encode(['ok' => true, 'state' => 'running', 'done' => 0, 'total' => null]);
    exit;
}
if ($action === 'sar_status') {
    $st = r_job_status($dir, 'sar', $keep_as);
    if ($st['state'] === 'failed') {
        fail(500, $st['error']);
    }
    if ($st['state'] === 'done') {
        // 결과(수 MB)는 풀지 않고 그대로 보낸다: {"ok":true,"state":"done","run":<run.R 출력>}
        echo '{"ok":true,"state":"done","run":';
        readfile($st['out']);
        echo '}';
        exit;
    }
    echo json_encode(['ok' => true] + $st);
    exit;
}

$result = run_r($action, $args, $dir, $keep_as);
echo json_encode($result, JSON_UNESCAPED_UNICODE);
