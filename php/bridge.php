<?php
// php/bridge.php — web/의 페이지들이 함께 쓰는 R 호출·샘플 경로 함수.
//
// DocumentRoot(web/) 밖에 두어 URL로 직접 실행될 수 없게 한다.
// URL로 열리는 파일은 web/의 페이지뿐이라는 규칙을 단순하게 유지하기 위해서다.
//
// Rscript 경로가 PATH에 없으면 환경변수 RSCRIPT로 지정한다.

declare(strict_types=1);

define('ROOT', dirname(__DIR__));
define('SAMPLES', ROOT . '/outputs/samples');
define('RSCRIPT', getenv('RSCRIPT') ?: 'Rscript');

const ALLOWED_EXT = ['bin', 'binx', 'rda', 'rdata'];
const LIST_SAMPLES = 10;   // 최근 업로드 목록에 보이는 개수

// 샘플 id와 업로드 시각은 한국 시간. php.ini가 UTC로 정해 둔 서버도 있어 여기서 고정한다.
date_default_timezone_set('Asia/Seoul');

function h($s): string
{
    return htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
}

// 샘플 id → 폴더 경로. id 형식이 틀리면 null(경로 조작 차단). 폴더가 있는지는 보지 않는다.
function sample_dir(string $id): ?string
{
    return preg_match('/^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/', $id) ? SAMPLES . '/' . $id : null;
}

// 업로드된 측정 파일 경로(raw/input.{ext}). 없으면 null.
function sample_input(string $dir): ?string
{
    return glob($dir . '/raw/input.*')[0] ?? null;
}

function read_json(string $path): ?array
{
    return is_file($path) ? json_decode((string) file_get_contents($path), true) : null;
}

// 샘플 목록(최신 LIST_SAMPLES개). 폴더 이름이 시각으로 시작하므로 이름 역순 = 최신순. index.php와 dashboard.php가 함께 쓴다.
function list_samples(): array
{
    $samples = [];
    foreach (array_reverse(glob(SAMPLES . '/*', GLOB_ONLYDIR) ?: []) as $d) {
        $id = basename($d);
        $meta = read_json($d . '/meta.json');
        if (sample_dir($id) !== null && $meta !== null) {
            $samples[] = ['id' => $id] + $meta;
        }
    }
    return array_slice($samples, 0, LIST_SAMPLES);
}

// 목록 표의 측정 방식 칸
function sample_mode(array $s): string
{
    if (($s['ok'] ?? true) === false) {
        return '<span class="no">읽기 실패</span>';
    }
    return isset($s['single_grain']) ? ($s['single_grain'] ? 'single-grain' : 'single-aliquot') : '—';
}

// 머리 정보 값 목록 → 표시 문자열. 값이 많으면 앞의 $n개 + "외 N".
function join_some(?array $v, int $n = 2): string
{
    if (!$v) {
        return '—';
    }
    return implode(', ', array_slice($v, 0, $n)) . (count($v) > $n ? ' 외 ' . (count($v) - $n) : '');
}

// 샘플 목록 표(index.php, dashboard.php). $current는 지금 보는 샘플 id.
// header(시료명·측정자·측정일 등)는 run.R inspect가 준다. 이 항목이 생기기 전에 올린 샘플은 '—'.
function sample_table(array $samples, string $current = ''): void
{
    ?>
    <div class="tablewrap">
      <table class="samples">
        <tr><th>시료</th><th>측정 방식 · 광원</th><th>구성</th><th>측정자 · 시퀀스</th><th>측정일</th><th>메모</th><th>업로드</th><th></th></tr>
        <?php foreach ($samples as $s):
            $hd = $s['header'] ?? [];
            $d1 = $hd['date_first'] ?? null;
            $d2 = $hd['date_last'] ?? null; ?>
          <tr<?= $s['id'] === $current ? ' class="sel"' : '' ?>>
            <td><b><?= h(join_some($hd['sample'] ?? null)) ?></b>
              <span class="note"><?= h($s['original_name'] ?? '') ?> · <?= h(number_format(($s['size'] ?? 0) / 1048576, 1)) ?> MB</span></td>
            <td><?= sample_mode($s) ?><span class="note"><?= h(join_some($hd['lightsource'] ?? null)) ?></span></td>
            <td class="num"><?= h($s['n_positions'] ?? '—') ?> 디스크<?= !empty($s['single_grain']) ? ' · ' . h($s['n_grains']) . ' 알갱이' : '' ?>
              <span class="note"><?= h($s['n_records'] ?? '—') ?> 레코드 · <?= h(join_some($s['record_types'] ?? null, 3)) ?></span></td>
            <td><?= h(join_some($hd['user'] ?? null)) ?><span class="note"><?= h(join_some($hd['sequence'] ?? null)) ?></span></td>
            <td class="num"><?= h($d1 ?? '—') ?><?php if ($d2 && $d2 !== $d1): ?><span class="note">~ <?= h($d2) ?></span><?php endif; ?></td>
            <td class="memo" title="<?= h(implode("\n", $hd['comment'] ?? [])) ?>"><?= h(join_some($hd['comment'] ?? null, 1)) ?></td>
            <td class="num"><?= h(substr((string) ($s['uploaded_at'] ?? ''), 0, 16)) ?></td>
            <td><?= $s['id'] === $current ? '<span class="note">지금 보는 파일</span>' : '<a class="bracket" href="dashboard.php?id=' . h($s['id']) . '">열기</a>' ?></td>
          </tr>
        <?php endforeach; ?>
      </table>
    </div>
    <?php
}

// run.R 호출. 사용자 입력은 JSON 파일로만 넘기고, 셸 인자는 서버가 만든 경로뿐이다.
// 요청마다 파일 이름이 달라서 동시에 들어온 요청이 서로의 입출력을 덮어쓰지 않는다.
// $keep_as를 주면 출력을 그 이름으로 샘플 폴더에 남긴다(결과 기록). 아니면 지운다(표시용).
function run_r(string $action, array $args, string $work_dir, ?string $keep_as = null): array
{
    $tag = $work_dir . '/' . $action . '-' . bin2hex(random_bytes(4));
    $in = $tag . '.in.json';
    $out = $tag . '.json';
    file_put_contents($in, json_encode(['action' => $action, 'args' => $args], JSON_UNESCAPED_UNICODE));

    $cmd = escapeshellarg(RSCRIPT) . ' ' . escapeshellarg(ROOT . '/R/run.R') . ' '
        . escapeshellarg($in) . ' ' . escapeshellarg($out) . ' 2>&1';
    exec($cmd, $console, $status);
    unlink($in);

    if (!is_file($out)) {
        // R이 출력 파일조차 못 쓴 경우(예: Rscript 없음). 콘솔 마지막 줄을 보여 준다.
        return ['ok' => false, 'error' => 'R 실행 실패(종료 코드 ' . $status . '): ' . implode(' / ', array_slice($console, -3))];
    }

    $result = read_json($out) ?? ['ok' => false, 'error' => 'R 출력 JSON 읽기 실패.'];
    $keep_as === null ? unlink($out) : rename($out, $work_dir . '/' . $keep_as);

    return $result;
}

// ---- 오래 걸리는 계산(전체 SAR, 단일 알갱이 파일은 약 3분)은 뒤에서 돌린다.
// 웹 요청은 R을 띄우고 바로 끝나므로 PHP max_execution_time·nginx/Apache 타임아웃에 걸리지 않는다.
// 화면은 r_job_status()를 몇 초마다 불러 진행(run.R progress_file)과 결과를 받는다.
//
// 작업마다 jobs/{name}-{난수}/ 폴더를 새로 쓰고 jobs/{name}.current에 그 이름을 둔다.
// 새 작업을 시작하면 이전 작업은 멈추고 지운다(멈춘 R이 새 결과를 덮어쓰지 못하게 폴더를 나눔).

function pid_alive(string $pid): bool
{
    if (!ctype_digit($pid)) {
        return false;
    }
    exec('kill -0 ' . $pid . ' 2>/dev/null', $o, $st);
    return $st === 0;
}

function r_job_dir(string $work_dir, string $name): ?string
{
    $cur = @file_get_contents($work_dir . '/jobs/' . $name . '.current');
    return $cur !== false && preg_match('/^' . $name . '-[0-9a-f]{8}$/', $cur) ? $work_dir . '/jobs/' . $cur : null;
}

function start_r_job(string $action, array $args, string $work_dir, string $name): void
{
    $jobs = $work_dir . '/jobs';
    if (!is_dir($jobs) && !@mkdir($jobs, 0775, true)) {
        throw new RuntimeException('작업 폴더를 만들지 못함. 웹 서버 계정의 outputs/ 쓰기 권한 확인 필요.');
    }
    // 이전 작업 멈춤 + 정리
    $old = r_job_dir($work_dir, $name);
    if ($old !== null) {
        $pid = trim((string) @file_get_contents($old . '/pid'));
        if (pid_alive($pid)) {
            exec('kill ' . $pid . ' 2>/dev/null');
        }
    }
    foreach (glob($jobs . '/' . $name . '-*', GLOB_ONLYDIR) ?: [] as $d) {
        array_map('unlink', glob($d . '/*') ?: []);
        @rmdir($d);
    }

    $id = $name . '-' . bin2hex(random_bytes(4));
    $job = $jobs . '/' . $id;
    mkdir($job, 0775);
    $args['progress_file'] = $job . '/progress.json';
    file_put_contents($job . '/in.json', json_encode(['action' => $action, 'args' => $args], JSON_UNESCAPED_UNICODE));

    // nohup + &: 웹 요청이 끝나도 R은 계속 돈다. 셸 인자는 서버가 만든 경로뿐이다.
    $cmd = 'nohup ' . escapeshellarg(RSCRIPT) . ' ' . escapeshellarg(ROOT . '/R/run.R') . ' '
        . escapeshellarg($job . '/in.json') . ' ' . escapeshellarg($job . '/out.json')
        . ' > ' . escapeshellarg($job . '/log') . ' 2>&1 < /dev/null & echo $!';
    file_put_contents($job . '/pid', trim((string) shell_exec($cmd)));
    file_put_contents($jobs . '/' . $name . '.current', $id);
}

// 작업 상태: none | running(done, total) | done(out.json 경로) | failed(error).
// 끝난 결과는 $keep_as 이름으로 샘플 폴더에 복사해 남긴다(결과 기록).
function r_job_status(string $work_dir, string $name, ?string $keep_as = null): array
{
    $job = r_job_dir($work_dir, $name);
    if ($job === null) {
        return ['state' => 'none'];
    }
    $out = $job . '/out.json';
    if (is_file($out)) {
        if ($keep_as !== null && !is_file($job . '/kept')) {
            copy($out, $work_dir . '/' . $keep_as);
            touch($job . '/kept');
        }
        return ['state' => 'done', 'out' => $out];
    }
    $pid = trim((string) @file_get_contents($job . '/pid'));
    if (pid_alive($pid)) {
        $p = read_json($job . '/progress.json') ?? [];
        return ['state' => 'running', 'done' => $p['done'] ?? 0, 'total' => $p['total'] ?? null];
    }
    // R이 결과 파일 없이 끝남(메모리 부족으로 죽음 등). 로그 마지막 줄을 보여 준다.
    $log = array_slice(file($job . '/log', FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [], -3);
    return ['state' => 'failed', 'error' => 'R 계산이 결과 없이 끝남' . ($log ? ': ' . implode(' / ', $log) : '(로그 없음, 메모리 부족 가능성)')];
}
