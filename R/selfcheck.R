# R/selfcheck.R — 분석 계층 자가 점검. 실행: Rscript R/selfcheck.R
#
# 기대값은 Luminescence 1.2.1 실측치다(적분 구간 전체를 넘기도록 고친 뒤, 2026-09-24). 벗어나면 패키지를 올렸거나 계산이 바뀐 것이고,
# 어느 쪽인지는 연대값에 직접 영향을 주므로 사람이 판단해야 한다.
# single-grain 검사는 test_data/(gitignore, 측정 데이터)가 있을 때만 돈다.

script_arg <- grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE)
here <- dirname(normalizePath(sub("^--file=", "", script_arg)))
source(file.path(here, "Analysis.R"))

tmp <- tempfile("selfcheck_")
dir.create(tmp)

expect_error <- function(expr, pattern) {
  msg <- tryCatch({ expr; NA_character_ }, error = function(e) conditionMessage(e))
  stopifnot("에러가 나야 하는데 통과했다" = !is.na(msg), grepl(pattern, msg))
}

# ------------------------------------------------------------
# 1. single-aliquot 기준선 (패키지 예제 데이터로 fixture 생성)
# ------------------------------------------------------------
data(ExampleData.BINfileData, package = "Luminescence", envir = environment())
fixture <- file.path(tmp, "fixture.rda")
save(CWOSL.SAR.Data, file = fixture)

info <- inspect_positions(fixture)
stopifnot(
  "POSITION 24개" = identical(info$positions, 1:24),
  "예제 데이터는 single-aliquot" = !info$single_grain
)

progress <- file.path(tmp, "progress.json")
sar <- run_sar_analysis(fixture, 1:24, "1:2", "900:1000", progress_file = progress)

stopifnot(
  "24/24 분석" = sar$n_success == 24,
  "QC 통과 21개" = sum(sar$rc_status == "OK") == 21,
  "POSITION 8, 11, 22 탈락" = identical(sar$position[sar$rc_status != "OK"], c(8L, 11L, 22L)),
  "De 범위 673.1–1883.3 s" = min(sar$de) > 673 && max(sar$de) < 1884,
  "POSITION 1 De 1668.3" = abs(sar$de[1] - 1668.3) < 0.1,
  "POSITION 2 De 1534.5" = abs(sar$de[2] - 1534.5) < 0.1,
  # 적분 구간을 c(시작, 끝)로 넘기면 두 채널만 적분되고 이 경고가 난다(과거 결함).
  "적분 구간 경고 없음" = !any(grepl("please check your input", sar$warning)),
  "single-aliquot는 grain NA" = all(is.na(sar$grain)),
  "진행률 파일 완료 표시" = identical(readLines(progress), '{"done": 24, "total": 24}')
)

expect_error(
  run_sar_analysis(fixture, 1:2, "1:2", "900:1000", mode = "single_grain"),
  "GRAIN 번호가 기록된 파일에서만"
)

curve <- get_record_curve(fixture, 1, 2)
stopifnot("곡선 데이터" = length(curve$x) == length(curve$y) && length(curve$x) > 1)

cat("[OK] single-aliquot 기준선\n")

# ------------------------------------------------------------
# 1b. Analyst식 SAR 옵션(적합식·Acceptance criteria·오차 계산)
#     기본 옵션 = 위 기준선 그대로. 옵션마다 값이 실제로 바뀌는지와 계산식을 고정한다.
# ------------------------------------------------------------
sar_opt <- function(o, pos = 1:24) run_sar_analysis(fixture, pos, "1:2", "900:1000", options = o)

stopifnot(
  "기본 옵션 기록" = identical(sar$options, .sar_options()),
  "기본 De 오차 = Monte Carlo" = all(sar$de_error == sar$de_error_mc, na.rm = TRUE)
)

lin <- sar_opt(list(fit_method = "LIN"), pos = 1)
stopifnot(
  "LIN 적합 기록" = all(lin$fit == "LIN"),
  "LIN이면 De가 바뀜" = abs(lin$de[1] - sar$de[1]) > 1
)

# 기준을 끄면(null/NA) 그 기준으로는 탈락하지 않는다: POSITION 22는 재활용비로만 탈락
off <- sar_opt(list(recycling_ratio = NULL), pos = 22)
stopifnot(
  "재활용비 끔 -> POSITION 22 통과" = off$rc_status == "OK",
  "끈 기준은 NA로 기록" = is.na(off$options$recycling_ratio)
)

# Measurement error: Lx/Tx 상대오차^2 = 계수오차^2 + 2*ME^2 (Duller 2007, L과 T 각각에 더함)
d0 <- get_dose_response(fixture, 1, "1:2", "900:1000")
d1 <- get_dose_response(fixture, 1, "1:2", "900:1000", options = list(measurement_error = 2.5))
rel0 <- d0$points$lxtx_error / d0$points$lxtx
rel1 <- d1$points$lxtx_error / d1$points$lxtx
stopifnot("Measurement error 2.5% 식" = all(abs(rel1^2 - (rel0^2 + 2 * 0.025^2)) < 1e-6))

# 상세(③ Lx/Tx 표, ④ 적합): De가 표와 같고, 적합 계수가 있고, 배경은 신호 채널 수로 환산된 값
stopifnot(
  "상세 De = 표" = abs(d0$de - sar$de[1]) < 1e-9 && abs(d0$de_error - sar$de_error[1]) < 1e-9,
  "Lx/Tx = (Signal-BG)/(Test-TestBG)" = all(abs(d0$points$lxtx -
    (d0$points$signal - d0$points$bg) / (d0$points$test_signal - d0$points$test_bg)) < 1e-6),
  "EXP 계수 a, b, c" = identical(d0$fit_detail$params$name, c("a", "b", "c")),
  "적합 곡선이 De에서 Ln/Tn" = abs(approx(d0$curve_x, d0$curve_y, d0$de)$y - d0$points$lxtx[1]) < 0.01,
  "재활용비 R5/R1" = d0$recycling$label == "R5/R1" && abs(d0$recycling$ratio - 1.0501) < 1e-3
)

# Monte Carlo 끔(Analyst 기본): Ln/Tn ± S를 곡선에 내린 범위의 절반. 적합 오차를 빼면 좁아진다.
ip <- get_dose_response(fixture, 1, "1:2", "900:1000", options = list(de_error = "interpolate"))
ip0 <- get_dose_response(fixture, 1, "1:2", "900:1000", options = list(de_error = "interpolate", fit_error = FALSE))
stopifnot(
  "보간 오차 = 범위의 절반" = abs(ip$de_error - (ip$de_error_upper - ip$de_error_lower) / 2) < 1e-9,
  "보간이어도 De는 같음" = abs(ip$de - sar$de[1]) < 1e-9,
  "적합 오차를 더하면 넓어짐" = ip$de_error > ip0$de_error,
  "Palaeodose error도 보간 오차로" = abs(ip$qc$value[ip$qc$criteria == "Palaeodose error"] - ip$de_error / ip$de) < 1e-9
)

# % of largest R, Tn 3 sigma, Prev. BG
lg <- get_dose_response(fixture, 1, "1:2", "900:1000", options = list(recuperation_reference = "largest"))
tn <- get_dose_response(fixture, 1, "1:2", "900:1000", options = list(tn_3sigma = TRUE))
pb <- get_dose_response(fixture, 1, "1:2", "900:1000", options = list(use_prev_bg = TRUE))
stopifnot(
  "largest R = R4(2550 s)" = lg$recuperation_reference == "R4",
  "largest R로 판정해도 MC 오차 같음" = abs(lg$de_error - d0$de_error) < 1e-9,
  "Tn 3 sigma 행" = abs(tn$qc$value[tn$qc$criteria == "Tn > 3 sigma BG"] -
    (tn$points$test_signal[1] - tn$points$test_bg[1]) / sqrt(tn$points$test_bg[1])) < 1e-6,
  "Prev. BG: Tx 배경 = Lx 배경" = all(abs(pb$points$test_bg - pb$points$bg) < 1e-9)
)

# 1/σ² 가중(Analyst식) 적합: 식마다 계산되고, Monte Carlo 오차도 이 적합으로 구한다
for (m in c("LIN", "QDR", "EXP", "EXP+LIN", "EXP+EXP")) {
  aw <- get_dose_response(fixture, 1, "1:2", "900:1000", options = list(fit_method = m, fit_weighting = "analyst", n_mc = 20))
  stopifnot("1/σ² 적합 De" = is.finite(aw$de) && aw$de > 1000 && aw$de < 2500,
            "1/σ² 적합 MC 오차" = is.finite(aw$de_error) && aw$de_error > 0,
            "적합 곡선이 De에서 Ln/Tn(1/σ²)" = abs(approx(aw$curve_x, aw$curve_y, aw$de)$y - aw$points$lxtx[1]) / aw$points$lxtx[1] < 0.01)
}

expect_error(.sar_options(list(fit_method = "GOK")), "다음 중 하나")
expect_error(.sar_options(list(nope = 1)), "알 수 없는 SAR 옵션")

cat("[OK] SAR 옵션\n")

# 1c. BIN 디스크 캐시(.<파일명>.rds): 다음 요청(새 R 프로세스)이 파싱 없이 같은 객체를 읽고, 파일이 바뀌면 다시 파싱
# (예제 객체 CWOSL.SAR.Data는 형식이 오래돼 write_R2BIN으로 쓸 수 없어, 패키지에 든 BINX를 복사해 쓴다)
binf <- file.path(tmp, "fixture.binx")
invisible(file.copy(system.file("extdata", "BINfile_V8.binx", package = "Luminescence"), binf))
rdsf <- file.path(tmp, ".fixture.binx.rds")
b1 <- load_bin_data(binf)$bin_data
rm(list = ls(.bin_cache, all.names = TRUE), envir = .bin_cache)   # 새 프로세스처럼 메모리 캐시 비움
b2 <- load_bin_data(binf)$bin_data
stopifnot(
  "디스크 캐시 파일 생성" = file.exists(rdsf),
  "디스크 캐시 키 = 메모리 캐시 키" = identical(readRDS(rdsf)$key, .bin_cache_key(normalizePath(binf))),
  "디스크 캐시로 읽어도 같은 객체" = identical(b1, b2)
)
saveRDS(list(key = "다른 파일", data = "깨진 값"), rdsf)            # 키가 다르면 쓰지 않고 다시 파싱
rm(list = ls(.bin_cache, all.names = TRUE), envir = .bin_cache)
stopifnot("키가 다른 디스크 캐시는 무시" = identical(load_bin_data(binf)$bin_data, b1),
          "다시 파싱하면 캐시 갱신" = !identical(readRDS(rdsf)$key, "다른 파일"))
cat("[OK] BIN 디스크 캐시\n")

# ------------------------------------------------------------
# 2. single-grain 파일: A(grain별)와 B(디스크별, convert_SG2MG)
#    적분 구간 6:10은 레이저 켜진 뒤 구간이다(앞 5채널은 레이저 꺼짐).
# ------------------------------------------------------------
sg_cases <- list(
  list(file = "bin.BIN",  n_pos = 11, a_ok = 4, a_de = c(1195, 2428), b_ok = c(1L, 7L, 8L)),
  list(file = "bin2.BIN", n_pos = 21, a_ok = 3, a_de = c(1157, 1339), b_ok = c(5L, 7L, 8L))
)

for (case in sg_cases) {
  f <- file.path(here, "..", "test_data", case$file)

  if (!file.exists(f)) {
    cat("[SKIP]", case$file, "없음\n")
    next
  }

  info <- inspect_positions(f)
  stopifnot(
    "single-grain 판별" = info$single_grain,
    "grain 49개" = length(info$grain) == 49,
    "디스크 수" = info$n_positions == case$n_pos
  )

  p1 <- info$grain_position[1]
  g1 <- info$grain[1]

  # grain이 여러 개인 디스크는 GRAIN 없이 요청하면 막혀야 한다(곡선 어긋남 방지).
  p_multi <- as.integer(names(which(table(info$grain_position) > 1))[1])
  expect_error(get_record_curve(f, p_multi, 1), "GRAIN을 지정해야")

  recs <- .load_position_records(f, p1, grain = g1)
  stopifnot("grain 하나의 record" = length(recs$obj) %in% c(16L, 18L), recs$grain == g1)

  curve <- get_record_curve(f, p1, 1, grain = g1)
  stopifnot("grain 곡선 데이터" = curve$grain == g1 && length(curve$y) == 100)

  # single-aliquot 모드 곡선 = 그 디스크 grain 곡선들의 합(convert_SG2MG).
  disc <- get_record_curve(f, p_multi, 1, mode = "single_aliquot")
  gs <- info$grain[info$grain_position == p_multi]
  summed <- Reduce(`+`, lapply(gs, function(g) get_record_curve(f, p_multi, 1, grain = g)$y))
  stopifnot("디스크 합산 곡선" = isTRUE(all.equal(disc$y, summed)))

  a <- run_sar_analysis(f, info$positions, "6:10", "81:100", mode = "single_grain")
  a_de <- a$de[a$rc_status == "OK"]
  stopifnot(
    "A: 단위 49개" = a$n_requested == 49,
    "A: QC 통과 수" = length(a_de) == case$a_ok,
    "A: De 범위" = all(a_de >= case$a_de[1] & a_de <= case$a_de[2]),
    "A: 디스크별 grain 합" = sum(a$disc_n_units) == 49,
    "A: 디스크별 통과 합" = sum(a$disc_n_accepted) == case$a_ok
  )

  # 재현성: 다른 전역 난수 상태에서도, 일부 디스크만 골라도 같은 grain은 같은 판정이어야 한다.
  set.seed(999)
  a2 <- run_sar_analysis(f, info$positions[1:3], "6:10", "81:100", mode = "single_grain")
  k <- match(paste(a2$position, a2$grain), paste(a$position, a$grain))
  stopifnot(
    "A: 시드 기록" = a$seed == 1L,
    "A: 재현성(De)" = identical(a2$de, a$de[k]),
    "A: 재현성(판정)" = identical(a2$rc_status, a$rc_status[k])
  )

  b <- run_sar_analysis(f, info$positions, "6:10", "81:100", mode = "single_aliquot")
  stopifnot(
    "B: 디스크당 하나" = b$n_requested == case$n_pos,
    "B: QC 통과 디스크" = identical(b$position[b$rc_status == "OK"], case$b_ok)
  )

  cat("[OK]", case$file, "A/B\n")
}

# Analyst 스크린샷 재현(bin.BIN 디스크 1 알갱이 70, 적분 6:10 / 81:100, Measurement error 2.5%,
# Linear, 반복점 미사용): Analyst 값 Natural Lx/Tx 3.508 ± 0.126, BG 82.0, De 2361.44 s, Reduced chi^2 46.44, b 오차 2.44e-5.
# 1/σ² 가중 적합이 이 값을 재현한다(Luminescence 가중으로는 De ~2575 s).
f <- file.path(here, "..", "test_data", "bin.BIN")
if (file.exists(f)) {
  an <- get_dose_response(f, 1, "6:10", "81:100", grain = 70, mode = "single_grain",
                          options = list(fit_method = "LIN", fit_weighting = "analyst", include_repeated = FALSE,
                                         measurement_error = 2.5, de_error = "interpolate"))
  b_row <- an$fit_detail$params[an$fit_detail$params$name == "b", ]
  stopifnot(
    "Analyst Natural 3.508 ± 0.126" = abs(an$points$lxtx[1] - 3.508) < 5e-4 && abs(an$points$lxtx_error[1] - 0.126) < 5e-4,
    "Analyst BG 82.0" = abs(an$points$bg[1] - 82.0) < 0.05,
    "Analyst De 2361.44" = abs(an$de - 2361.44) < 0.5,
    "Analyst Reduced chi^2 46.44" = abs(an$fit_detail$reduced_chi2 - 46.44) < 0.2,
    "Analyst b 1.48e-3 ± 2.44e-5" = abs(b_row$estimate - 1.48e-3) < 1e-5 && abs(b_row$std_error - 2.44e-5) < 1e-7,
    "반복점은 적합에서 제외" = identical(an$points$used[an$points$repeated], c(FALSE, FALSE))
  )
  cat("[OK] Analyst 스크린샷 재현\n")
} else {
  cat("[SKIP] Analyst 스크린샷 재현(bin.BIN 없음)\n")
}

# ------------------------------------------------------------
# 3. ⑤ 연령 모델: 규칙은 model_recommend.py의 회귀 기준과 같아야 한다.
#    CA1(n=62): OD 34.7%, 대칭, ΔBIC 95.5 -> FMM(k=3) / BT998(n=25): OD 8.0% -> CAM
# ------------------------------------------------------------
data(ExampleData.DeValues, package = "Luminescence", envir = environment())
ca1 <- ExampleData.DeValues$CA1
bt <- ExampleData.DeValues$BT998

r_ca1 <- run_age_model(ca1[[1]], ca1[[2]], sigmab = 0.15)
stopifnot(
  "CA1 -> FMM" = r_ca1$recommendation$model == "FMM",
  "CA1 ΔBIC" = abs(r_ca1$recommendation$fmm_delta_bic - 95.5) < 0.1,
  "CA1 성분 3개" = r_ca1$result$n_components == 3,
  "CA1 성분 비율 합 1" = abs(sum(r_ca1$result$component_proportion) - 1) < 0.01,
  "FMM은 성분을 고르지 않는다" = is.na(r_ca1$result$dose),
  "규칙 선택 기록" = r_ca1$model_source == "rule"
)

r_bt <- run_age_model(bt[[1]], bt[[2]], sigmab = 0.15)
stopifnot(
  "BT998 -> CAM" = r_bt$recommendation$model == "CAM",
  "BT998 CAM 선량" = abs(r_bt$result$dose - 2936) < 1,
  "CAM은 sigmab 미사용" = is.na(r_bt$result$sigmab),
  "패키지 버전 기록" = r_bt$result$package_version == as.character(packageVersion("Luminescence"))
)

m_ca1 <- run_age_model(ca1[[1]], ca1[[2]], sigmab = 0.15, model = "MAM")
stopifnot(
  "사용자 선택 기록" = m_ca1$model_source == "user",
  "추천은 그대로 남음" = m_ca1$recommendation$model == "FMM",
  "MAM sigmab 기록" = m_ca1$result$sigmab == 0.15,
  "CA1 MAM 선량" = abs(m_ca1$result$dose - 40.09) < 0.1
)

expect_error(apply_age_model(bt[[1]], bt[[2]], "MAM"), "sigmab")
expect_error(apply_age_model(c(10, 12, 11, 13), c(1, 1, 1, 1), "FMM", sigmab = 0.2, n_components = 3), "De가 6개 이상")

# 예제 데이터 끝까지: QC 통과 21개 -> OD 18.9% -> CAM
acc <- sar$rc_status == "OK"
r_ex <- run_age_model(sar$de[acc], sar$de_error[acc], sigmab = 0.15)
stopifnot(
  "예제 -> CAM" = r_ex$recommendation$model == "CAM",
  "예제 CAM 선량 1391.9" = abs(r_ex$result$dose - 1391.9) < 0.1
)

cat("[OK] ⑤ 연령 모델\n")

# ------------------------------------------------------------
# 4. run.R (웹 계층 진입점): PHP가 부르는 방식 그대로 Rscript로 실행한다.
#    브라우저가 믿는 JSON 규칙(배열은 원소 1개여도 배열, 표는 행 객체 배열)을 고정한다.
# ------------------------------------------------------------
library(jsonlite)

call_run <- function(action, args) {
  inp <- tempfile(fileext = ".json", tmpdir = tmp)
  out <- tempfile(fileext = ".json", tmpdir = tmp)
  write_json(list(action = action, args = args), inp, auto_unbox = TRUE, digits = NA)
  status <- system2(file.path(R.home("bin"), "Rscript"), c(file.path(here, "run.R"), inp, out),
                    stdout = FALSE, stderr = FALSE)
  c(fromJSON(out, simplifyVector = FALSE), list(status = status))
}

r <- call_run("inspect", list(path = fixture))
stopifnot(
  "inspect 성공" = r$ok && r$status == 0,
  "records 표" = length(r$result$records) == nrow(CWOSL.SAR.Data@METADATA),
  "positions 배열" = length(r$result$positions) == 24
)

# 큰 파일용: 레코드 표를 디스크별 파일로 나눠 쓰고 결과에는 요약만(PHP가 70MB JSON을 풀지 않게)
rdir <- file.path(tmp, "records")
r <- call_run("inspect", list(path = fixture, records_dir = rdir))
parts <- lapply(list.files(rdir, "\\.json$", full.names = TRUE), fromJSON)
stopifnot(
  "inspect(records_dir) 성공" = r$ok && r$status == 0,
  "결과에 records 없음" = is.null(r$result$records),
  "레코드 수 요약" = r$result$n_records == nrow(CWOSL.SAR.Data@METADATA),
  "디스크별 파일 24개" = length(parts) == 24,
  "디스크 파일 합 = 전체" = sum(vapply(parts, nrow, 0L)) == nrow(CWOSL.SAR.Data@METADATA),
  "디스크 파일은 한 디스크씩" = all(vapply(parts, function(d) length(unique(d$position)) == 1, TRUE)),
  "OSL 채널 수" = r$result$n_channels == max(CWOSL.SAR.Data@METADATA$NPOINTS[CWOSL.SAR.Data@METADATA$LTYPE != "TL"]),
  "필드 목록" = "irr_time" %in% unlist(r$result$record_fields)
)

r <- call_run("curve", list(path = fixture, position = 1, record_index = 2))
stopifnot("curve 데이터" = r$ok && length(r$result$x) == length(r$result$y) && length(r$result$x) > 1)

prog <- file.path(tmp, "run_progress.json")
r <- call_run("sar", list(path = fixture, positions = 1, signal_integral = "1:2",
                          background_integral = "900:1000", progress_file = prog))
stopifnot(
  "sar 성공" = r$ok,
  "POSITION 1개여도 units는 배열" = is.list(r$result$units) && length(r$result$units) == 1,
  "sar De = R 직접 계산" = abs(r$result$units[[1]]$de - sar$de[1]) < 1e-9,
  "적분 구간 배열" = length(r$result$signal_integral) == 2,
  "진행률" = identical(readLines(prog), '{"done": 1, "total": 1}')
)

r <- call_run("dose_response", list(path = fixture, position = 1, signal_integral = "1:2",
                                    background_integral = "900:1000"))
stopifnot(
  "dose_response De = 표" = r$ok && abs(r$result$de - sar$de[1]) < 1e-9,
  "측정점 표" = length(r$result$points) >= 5,
  "곡선 데이터" = length(r$result$curve_x) == 100
)

# 옵션은 JSON으로도 같은 뜻: null = 기준 끔, 쓴 옵션 전체가 결과에 남음
r <- call_run("sar", list(path = fixture, positions = 22, signal_integral = "1:2", background_integral = "900:1000",
                          options = list(recycling_ratio = NA, fit_method = "EXP")))
stopifnot(
  "JSON null 기준 끔" = r$ok && r$result$units[[1]]$rc_status == "OK",
  "옵션 기록" = is.null(r$result$options$recycling_ratio) && r$result$options$testdose_error == 10
)
r <- call_run("sar", list(path = fixture, positions = 1, signal_integral = "1:2", background_integral = "900:1000",
                          options = list(fit_method = "nope")))
stopifnot("잘못된 옵션은 실패" = !r$ok && grepl("fit_method", r$error))

sel <- list(list(position = 1, grain = NA, auto = "reject", final = "accept"))
r <- call_run("age_model", list(de = ca1[[1]], de_error = ca1[[2]], sigmab = 0.15, selection = sel))
stopifnot(
  "age_model 성공" = r$ok,
  "판정 기록이 결과에 남음" = r$result$selection[[1]]$final == "accept" && is.null(r$result$selection[[1]]$grain),
  "FMM 성분 표" = length(r$result$result$components) == 3,
  "FMM dose는 null" = is.null(r$result$result$dose),
  "방사형 좌표" = length(r$result$distribution$points) == 62,
  "추천 근거 배열" = is.list(r$result$recommendation$reasons)
)

r <- call_run("nope", list())
stopifnot("잘못된 동작은 실패" = !r$ok && r$status == 1 && grepl("알 수 없는 동작", r$error))

r <- call_run("inspect", list(path = file.path(tmp, "없는파일.bin")))
stopifnot("R 에러가 JSON으로 전달" = !r$ok && r$status == 1 && grepl("찾을 수 없습니다", r$error))

cat("[OK] run.R\n")

unlink(tmp, recursive = TRUE)
cat("selfcheck OK\n")
