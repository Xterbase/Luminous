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

// ---- 오래 걸리는 계산(단일 알갱이 SAR)은 백그라운드 작업으로 돌린다.
//
// 단일 알갱이 BINX 하나에 알갱이가 수천 개라 SAR이 수 분 걸린다(실측 3,600개 약 2.5분).
// 요청 하나로 기다리면 PHP 실행 한도와 nginx/Apache의 응답 대기 한도(기본 60초)에 끊긴다.
// 그래서 Rscript를 띄워 두고 바로 작업 id를 돌려주며, 브라우저가 job 동작으로 진행률을 묻는다.
// 파일: {샘플}/jobs/{id}.in.json(입력) · .json(출력) · .progress.json(R이 쓰는 진행률) · .job.json(결과 기록 이름, pid)

function job_path(string $dir, string $job, string $suffix): string
{
    return $dir . '/jobs/' . $job . $suffix;
}

function start_r_job(string $action, array $args, string $dir, ?string $keep_as): array
{
    if (!is_dir($dir . '/jobs') && !@mkdir($dir . '/jobs', 0775, true)) {
        return ['ok' => false, 'error' => '작업 폴더를 만들지 못함. 웹 서버 계정의 outputs/ 쓰기 권한 확인 필요.'];
    }
    $job = $action . '-' . date('His') . '-' . bin2hex(random_bytes(4));
    $in = job_path($dir, $job, '.in.json');
    $out = job_path($dir, $job, '.json');
    $args['progress_file'] = job_path($dir, $job, '.progress.json');   // 서버가 정한 경로(브라우저가 정하지 못함)
    file_put_contents($in, json_encode(['action' => $action, 'args' => $args], JSON_UNESCAPED_UNICODE));

    // nohup + &: 요청이 끝나도 R이 계속 돈다. echo $!로 pid를 받아 죽었는지 확인할 때 쓴다.
    $cmd = 'nohup ' . escapeshellarg(RSCRIPT) . ' ' . escapeshellarg(ROOT . '/R/run.R') . ' '
        . escapeshellarg($in) . ' ' . escapeshellarg($out) . ' > ' . escapeshellarg(job_path($dir, $job, '.log'))
        . ' 2>&1 & echo $!';
    $pid = (int) trim((string) shell_exec($cmd));
    file_put_contents(job_path($dir, $job, '.job.json'), json_encode(['action' => $action, 'keep_as' => $keep_as, 'pid' => $pid, 'started' => time()]));

    return ['ok' => true, 'action' => $action, 'job' => $job];
}

// 작업 상태. 끝났으면 run.R 출력 그대로(결과 기록 이름이 있으면 샘플 폴더에 남김), 아니면 진행률.
function r_job_status(string $dir, string $job): array
{
    if (!preg_match('/^[a-z_]+-[0-9]{6}-[0-9a-f]{8}$/', $job) || !is_file(job_path($dir, $job, '.job.json'))) {
        return ['ok' => false, 'error' => '작업을 찾을 수 없음.'];
    }
    $info = read_json(job_path($dir, $job, '.job.json'));
    $out = job_path($dir, $job, '.json');

    if (is_file($out)) {
        $result = read_json($out) ?? ['ok' => false, 'error' => 'R 출력 JSON 읽기 실패.'];
        // 결과는 sar.json 등으로 남기고 작업 파일은 정리한다(실행마다 수 MB가 쌓이지 않게). 로그·.job.json은 기록으로 둔다.
        $keep = $info['keep_as'] ?? null;
        $keep ? rename($out, $dir . '/' . $keep) : unlink($out);
        @unlink(job_path($dir, $job, '.in.json'));
        @unlink(job_path($dir, $job, '.progress.json'));
        file_put_contents(job_path($dir, $job, '.job.json'), json_encode($info + ['finished' => time()]));
        return $result;
    }
    if (isset($info['finished'])) {
        return ['ok' => false, 'error' => '이미 끝난 작업. 결과는 샘플 폴더에 저장됨.'];
    }

    $p = read_json(job_path($dir, $job, '.progress.json')) ?? ['done' => 0, 'total' => null];
    // R이 출력 없이 죽었는지(메모리 부족 등). 확인할 방법이 없는 서버면 계속 진행 중으로 본다.
    $pid = (int) ($info['pid'] ?? 0);
    $alive = $pid <= 0 || (function_exists('posix_kill') ? posix_kill($pid, 0) : (is_dir('/proc') ? is_dir('/proc/' . $pid) : true));
    if (!$alive && !is_file($out)) {
        $log = is_file(job_path($dir, $job, '.log')) ? array_slice(file(job_path($dir, $job, '.log'), FILE_IGNORE_NEW_LINES), -3) : [];
        return ['ok' => false, 'error' => 'R 작업이 결과 없이 끝남: ' . implode(' / ', $log)];
    }
    return ['ok' => true, 'action' => 'job', 'running' => true, 'done' => $p['done'] ?? 0, 'total' => $p['total'] ?? null];
}
