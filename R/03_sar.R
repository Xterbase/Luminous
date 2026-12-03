# R/03_sar.R — ③ SAR: POSITION별 SAR로 De와 QC 판정을 얻는다.
# 소스 선량률(dose_rate_source, 초 -> Gy)은 이 단계의 analyse_SAR.CWOSL 인자로 들어간다.
# ============================================================
# Signal 단계에서 정한 signal/background integral로 POSITION별 SAR 분석을 돌려
# De 값을 얻는다. 여기서 나온 De 모음이 다음 단계(De 분포 -> CAM/MAM/FMM)의 입력이다.
#
# integral 문자열 파싱
# ---------------------
# 호출부(UI)는 "1:2" 같은 자유 입력 문자열을 넘긴다. 이건 신뢰 경계라서
# R로 넘어온 시점에 반드시 검증해야 한다. 검증 실패를 그대로 두면
# analyse_SAR.CWOSL()이 엉뚱한 채널을 적분하고도 에러 없이 De를 뱉는다.
.parse_integral <- function(value, label, n_points) {
  if (is.null(value) || length(value) != 1 || is.na(value) || !nzchar(value)) {
    stop(paste0(label, "이(가) 비어 있습니다. 예: 1:2"))
  }

  parts <- strsplit(trimws(as.character(value)), "[:,-]")[[1]]
  parts <- trimws(parts[nzchar(trimws(parts))])

  if (length(parts) != 2) {
    stop(paste0(label, " 형식이 올바르지 않습니다: '", value, "' / 예: 1:2"))
  }

  nums <- suppressWarnings(as.integer(parts))

  if (any(is.na(nums))) {
    stop(paste0(label, "에 숫자가 아닌 값이 있습니다: '", value, "' / 예: 1:2"))
  }

  if (nums[1] < 1) {
    stop(paste0(label, "의 시작 채널은 1 이상이어야 합니다: ", nums[1]))
  }

  if (nums[1] > nums[2]) {
    stop(
      paste0(
        label, "의 시작이 끝보다 큽니다: ", nums[1], ":", nums[2],
        " / 예: ", nums[2], ":", nums[1]
      )
    )
  }

  if (!is.na(n_points) && nums[2] > n_points) {
    stop(
      paste0(
        label, "이 측정 채널 수를 넘습니다: ", nums[1], ":", nums[2],
        " / 이 파일의 채널 수(NPOINTS): ", n_points
      )
    )
  }

  as.integer(nums)
}


# ------------------------------------------------------------
# SAR 옵션 (Analyst의 SAR 화면 오른쪽 패널 + Curve Fitting 메뉴)
# ------------------------------------------------------------
# 화면에서 바꾸는 값은 모두 De와 Accept/Reject 판정을 바꾸므로 결과에 그대로 남긴다(options).
# 기본값은 이 옵션이 생기기 전과 같은 결과가 나오게 Luminescence 기본값으로 둔다
# (EXP 적합, 기준 각 10%, De 오차 = Monte Carlo 100회).
#
# 계산 출처(Analyst 매뉴얼 6.2 + Duller 2007, Ancient TL 25(1):15-24):
#   fit_method            Curve Fitting 메뉴. Luminescence fit.method(LIN, QDR, EXP, EXP+LIN, EXP+EXP).
#   fit_weighting         "luminescence": Luminescence fit_DoseResponseCurve 그대로(가중치 1/σ를 합 1로 정규화).
#                         "analyst": 가중치 1/σ^2 최소제곱(카이제곱 최소화)으로 직접 적합한다. Analyst 스크린샷
#                         (bin.BIN 디스크 1 알갱이 70, Linear)의 a, b, De 2361.44, Reduced chi^2 46.44를 이 방식이 재현했다
#                         (Luminescence 방식은 De 2575). 식의 모양은 Luminescence와 같고, 계수 표준오차는
#                         잔차로 키우지 않은 값(공분산 = (J'WJ)^-1)이다. Monte Carlo 오차도 이 적합으로 다시 계산한다.
#   force_origin          Force growth curve through origin -> fit.force_through_origin
#   include_repeated      Use recycled points for fitting   -> fit.includingRepeatedRegPoints
#   use_prev_bg           Use prev. BG for test dose. Luminescence 1.2.1에 없어 직접 처리:
#                         Tx 곡선의 배경 채널 값을 바로 앞 Lx 곡선의 값으로 바꾼 뒤 계산한다
#                         (= Tx의 배경을 Lx의 배경으로 계산. 오차 계산식은 그대로 Galbraith 2002).
#   measurement_error     Measurement error (%). Duller 2007은 기기 오차를 L과 T 측정 각각에
#                         제곱합으로 더한다 -> Lx/Tx 상대오차^2 = 계수오차^2 + 2*(ME)^2.
#                         Luminescence sig0는 비에 한 번 더하므로 sig0 = sqrt(2) * ME.
#                         (Analyst 스크린샷의 Natural 행 3.508 ± 0.126, ME 2.5%로 검산 일치.)
#   de_error              "mc": Monte Carlo(Luminescence De.Error, n_mc회 = Analyst Monte Carlo repeats).
#                         "interpolate": Analyst 기본(Monte Carlo 끔). Ln/Tn ± 오차를 적합 곡선에
#                         내려 De 범위를 구하고 그 절반을 오차로 쓴다(Duller 2007).
#   fit_error             Incorporate error on curve fitting. interpolate일 때 Ln/Tn 오차에
#                         평균 편차(Duller 2007 식 7: sqrt(mean((예측-측정)^2)))를 제곱합으로 더한다.
#   Acceptance criteria   켜면 값(%), 끄면 NA(판정 안 함). Luminescence rejection.criteria로 판정.
#     consider_uncertainties  Use errors when applying criteria
#     recycling_ratio, testdose_error, palaeodose_error, recuperation_rate (%)
#     recuperation_reference  "natural" = % of N, "largest" = % of largest R(가장 큰 재생 선량점)
#     exceed_max_regpoint     De가 최대 재생 선량보다 크면 탈락(Luminescence 기준, Analyst에는 없음)
#     tn_3sigma               Tn signal more than 3 sigma above BG. Luminescence에 없어 직접 판정:
#                             자연 다음 시험선량 순신호 Tn > 3 * sqrt(Tn 배경)
#                             (배경 = 신호 구간 채널 수로 환산한 배경 계수, 포아송 표준편차 가정).
.SAR_OPTION_DEFAULTS <- list(
  fit_method = "EXP",
  fit_weighting = "luminescence",
  force_origin = FALSE,
  include_repeated = TRUE,
  use_prev_bg = FALSE,
  measurement_error = 0,
  de_error = "mc",
  n_mc = 100L,
  fit_error = TRUE,
  consider_uncertainties = FALSE,
  recycling_ratio = 10,
  testdose_error = 10,
  palaeodose_error = 10,
  recuperation_rate = 10,
  recuperation_reference = "natural",
  exceed_max_regpoint = TRUE,
  tn_3sigma = FALSE
)

.FIT_METHODS <- c("LIN", "QDR", "EXP", "EXP+LIN", "EXP+EXP")
.CRITERIA_KEYS <- c("recycling_ratio", "testdose_error", "palaeodose_error", "recuperation_rate")

# 화면(JSON)에서 온 옵션을 검증하고 기본값과 합친다. 기준 값이 null/NA이면 그 기준은 끈다.
.sar_options <- function(options = NULL) {
  opt <- .SAR_OPTION_DEFAULTS

  if (is.null(options) || length(options) == 0) {
    return(opt)
  }

  if (!is.list(options) || is.null(names(options))) {
    stop("SAR 옵션은 이름이 있는 목록이어야 합니다.")
  }

  unknown <- setdiff(names(options), names(opt))
  if (length(unknown) > 0) {
    stop("알 수 없는 SAR 옵션입니다: ", paste(unknown, collapse = ", "))
  }

  flag <- function(key, v) {
    if (!(is.logical(v) && length(v) == 1 && !is.na(v))) stop("SAR 옵션 ", key, "은(는) true/false여야 합니다.")
    v
  }
  num <- function(key, v, lo, hi) {
    v <- suppressWarnings(as.numeric(v))
    if (length(v) != 1 || is.na(v) || v < lo || v > hi) stop("SAR 옵션 ", key, "은(는) ", lo, "~", hi, " 사이 숫자여야 합니다.")
    v
  }
  pick <- function(key, v, choices) {
    if (!(is.character(v) && length(v) == 1 && v %in% choices)) {
      stop("SAR 옵션 ", key, "은(는) 다음 중 하나여야 합니다: ", paste(choices, collapse = ", "))
    }
    v
  }

  for (key in names(options)) {
    v <- options[[key]]

    opt[key] <- list(switch(key,
      fit_method = pick(key, v, .FIT_METHODS),
      de_error = pick(key, v, c("mc", "interpolate")),
      fit_weighting = pick(key, v, c("luminescence", "analyst")),
      recuperation_reference = pick(key, v, c("natural", "largest")),
      measurement_error = num(key, v, 0, 50),
      n_mc = as.integer(num(key, v, 10, 10000)),
      force_origin = , include_repeated = , use_prev_bg = , fit_error = ,
      consider_uncertainties = , exceed_max_regpoint = , tn_3sigma = flag(key, v),
      # 기준 값: null/NA = 끔
      if (is.null(v) || length(v) == 0 || (length(v) == 1 && is.na(v))) NA_real_ else num(key, v, 0, 1000)
    ))
  }

  opt
}


# Use prev. BG for test dose: Tx 곡선의 배경 채널을 바로 앞 Lx 곡선의 값으로 바꾼다.
# analyse_SAR.CWOSL()과 같은 방식으로 CW 곡선(OSL/IRSL/POSL 중 가장 많은 종류)을 고르고
# 순서대로 Lx, Tx 짝을 짓는다.
.apply_prev_bg <- function(obj, bg_channels) {
  types <- vapply(obj@records, function(r) sub(" .*", "", r@recordType), character(1))
  cw <- types[types %in% c("OSL", "IRSL", "POSL")]

  if (length(cw) == 0) {
    return(obj)
  }

  idx <- which(types == names(which.max(table(cw))))
  lx <- idx[seq(1, length(idx), by = 2)]
  tx <- idx[seq(2, length(idx), by = 2)]

  for (k in seq_along(tx)) {
    L <- obj@records[[lx[k]]]@data
    T <- obj@records[[tx[k]]]@data

    if (nrow(L) != nrow(T) || max(bg_channels) > nrow(T)) {
      stop("Use prev. BG: Lx와 Tx 곡선의 채널 수가 달라 배경을 옮길 수 없습니다.")
    }

    T[bg_channels, 2] <- L[bg_channels, 2]
    obj@records[[tx[k]]]@data <- T
  }

  obj
}


# 적합 곡선 상세: 계수 ± 표준오차, 평균 편차(Duller 2007 식 7), reduced chi^2, 예측 함수.
# analyse_SAR.CWOSL()은 적합 객체를 돌려주지 않으므로 같은 표·같은 인자로 fit_DoseResponseCurve()를
# 다시 부른다(계수는 Monte Carlo와 무관하게 같다. De도 같은 값이 나오는지 호출부에서 확인한다).
.fit_detail <- function(tab, opt) {
  s <- data.frame(
    Dose = tab$Dose, LxTx = tab$LxTx, LxTx.Error = tab$LxTx.Error,
    TnTx = tab$Net_TnTx, Test_Dose = tab$Test_Dose
  )

  gc <- try(suppressWarnings(fit_DoseResponseCurve(
    s,
    fit.method = opt$fit_method,
    fit.force_through_origin = opt$force_origin,
    fit.includingRepeatedRegPoints = opt$include_repeated,
    n.MC = 10L,
    verbose = FALSE
  )), silent = TRUE)

  if (inherits(gc, "try-error") || is.null(gc)) {
    return(NULL)
  }

  fit <- gc@data$Fit

  if (!(inherits(fit, "nls") || inherits(fit, "lm"))) {
    return(NULL)
  }

  predict_at <- function(x) as.numeric(stats::predict(fit, newdata = data.frame(x = x)))

  # 적합에 쓴 점: Natural(첫 행)을 뺀 재생점. 반복점 제외 옵션이면 같은 선량의 두 번째부터 뺀다.
  reg <- tab[-1, , drop = FALSE]
  used <- if (opt$include_repeated) rep(TRUE, nrow(reg)) else !duplicated(reg$Dose)
  pred <- predict_at(reg$Dose)
  resid <- reg$LxTx - pred

  co <- summary(fit)$coefficients
  # lm(LIN, QDR)의 계수 이름((Intercept), x, I(x^2))을 화면의 식 기호(a, b, c)로 맞춘다.
  if (inherits(fit, "lm")) {
    rownames(co) <- c(if ("(Intercept)" %in% rownames(co)) "a", c("b", "c")[seq_len(nrow(co) - ("(Intercept)" %in% rownames(co)))])
  }
  n_used <- sum(used)
  n_par <- nrow(co)

  list(
    fit = fit,
    predict_at = predict_at,
    de_fit = gc@data$De$De,
    param = rownames(co),
    estimate = as.numeric(co[, 1]),
    std_error = as.numeric(co[, 2]),
    used = c(FALSE, used),
    fitted = c(NA_real_, pred),
    avg_dev = sqrt(mean(resid[used]^2)),
    reduced_chi2 = if (n_used > n_par) sum((resid[used] / reg$LxTx.Error[used])^2) / (n_used - n_par) else NA_real_
  )
}

# Analyst식 적합: 가중치 1/σ^2 최소제곱. 식은 Luminescence와 같은 모양(원점 통과면 상수항을 뺀다).
# 시작값은 Luminescence가 같은 점에 맞춘 계수(lum_fit)를 쓰고, 없으면 대략값으로 시작한다.
.ANALYST_MODELS <- list(
  LIN = list(f = function(p, x) p[["a"]] + p[["b"]] * x, par = c("a", "b"), origin = "a", linear = TRUE),
  QDR = list(f = function(p, x) p[["a"]] + p[["b"]] * x + p[["c"]] * x^2, par = c("a", "b", "c"), origin = "a", linear = TRUE),
  EXP = list(f = function(p, x) p[["a"]] * (1 - exp(-(x + p[["c"]]) / p[["b"]])), par = c("a", "b", "c"), origin = "c", linear = FALSE),
  `EXP+LIN` = list(f = function(p, x) p[["a"]] * (1 - exp(-(x + p[["c"]]) / p[["b"]]) + p[["g"]] * x),
                   par = c("a", "b", "c", "g"), origin = "c", linear = FALSE),
  `EXP+EXP` = list(f = function(p, x) p[["a1"]] * (1 - exp(-x / p[["b1"]])) + p[["a2"]] * (1 - exp(-x / p[["b2"]])),
                   par = c("a1", "a2", "b1", "b2"), origin = character(0), linear = FALSE)
)

# 가중 최소제곱 한 번: 선형 식(LIN, QDR)은 정확한 해(lm.wfit), 비선형 식은 Levenberg-Marquardt(minpack.lm,
# Analyst 매뉴얼도 L-M을 쓴다고 적음). 반환: 계수, 표준오차 = sqrt(diag((J'WJ)^-1))(잔차로 키우지 않음).
.wls_fit <- function(x, y, w, model, par, start) {
  full <- function(p) { q <- as.list(p); for (k in setdiff(model$par, par)) q[[k]] <- 0; q }
  f <- function(p) model$f(full(setNames(p, par)), x)

  if (model$linear) {
    X <- cbind(if ("a" %in% par) 1, if ("b" %in% par) x, if ("c" %in% par) x^2)
    p <- setNames(stats::lm.wfit(X, y, w)$coefficients, par)
  } else {
    fit <- minpack.lm::nls.lm(par = start[par], fn = function(p) sqrt(w) * (y - f(p)),
                              control = minpack.lm::nls.lm.control(maxiter = 1000))
    p <- setNames(fit$par, par)
  }

  if (any(!is.finite(p))) stop("적합이 수렴하지 않았습니다.")

  # 수치 야코비안(전진 차분)으로 공분산
  J <- vapply(seq_along(p), function(k) {
    h <- 1e-6 * max(abs(p[k]), 1e-8)
    q <- p; q[k] <- q[k] + h
    (f(q) - f(p)) / h
  }, numeric(length(x)))
  J <- matrix(J, nrow = length(x))
  cov <- try(solve(t(J) %*% (w * J)), silent = TRUE)

  list(p = p, predict_at = function(xx) model$f(full(p), xx),
       se = if (inherits(cov, "try-error")) rep(NA_real_, length(p)) else sqrt(pmax(diag(cov), 0)))
}

# Ln/Tn과 같은 높이가 되는 선량(곡선과의 교점). 0부터 위로 훑어 처음 만나는 교점을 쓰고(이차식처럼
# 두 번 만날 수 있는 곡선도 재생 선량 범위 쪽 교점), 없으면 음의 선량 쪽(0 아래)을 본다. 못 찾으면 NA.
.de_root <- function(predict_at, target, d_max) {
  g <- function(x) predict_at(x) - target
  bracket <- function(xs) {
    v <- g(xs)
    k <- which(is.finite(v[-1]) & is.finite(v[-length(v)]) & sign(v[-1]) != sign(v[-length(v)]))
    if (length(k) == 0) NULL else xs[c(k[1], k[1] + 1)]
  }
  up <- seq(0, 10 * d_max, length.out = 2001)
  br <- bracket(up)
  if (is.null(br)) {
    down <- rev(seq(-d_max, 0, length.out = 401))
    br <- bracket(down)
    if (!is.null(br)) br <- sort(br)
  }
  if (is.null(br)) return(NA_real_)
  if (g(br[1]) == 0) return(br[1])
  r <- try(stats::uniroot(g, lower = br[1], upper = br[2], tol = 1e-10)$root, silent = TRUE)
  if (inherits(r, "try-error")) NA_real_ else r
}

# tab = LnLxTnTx 표, lum_fit = Luminescence가 같은 점에 맞춘 적합 객체(시작값용, 없으면 NULL)
.analyst_fit <- function(tab, opt, lum_fit = NULL) {
  model <- .ANALYST_MODELS[[opt$fit_method]]
  par <- if (opt$force_origin) setdiff(model$par, model$origin) else model$par

  reg <- tab[-1, , drop = FALSE]
  used <- if (opt$include_repeated) rep(TRUE, nrow(reg)) else !duplicated(reg$Dose)
  x <- reg$Dose[used]; y <- reg$LxTx[used]; sd <- reg$LxTx.Error[used]

  if (length(x) <= length(par)) stop("적합할 점이 계수 수보다 적습니다.")
  if (any(!(sd > 0))) stop("Lx/Tx 오차가 0인 점이 있어 1/σ² 가중 적합을 할 수 없습니다.")
  w <- 1 / sd^2

  # 시작값: Luminescence 계수 → 없으면 대략값
  start <- setNames(rep(NA_real_, length(model$par)), model$par)
  if (!is.null(lum_fit)) {
    cf <- try(stats::coef(lum_fit), silent = TRUE)
    if (!inherits(cf, "try-error")) for (k in intersect(names(cf), model$par)) start[[k]] <- cf[[k]]
  }
  guess <- c(a = max(y), b = max(x) / 2, c = 0, g = 0, a1 = max(y) / 2, a2 = max(y) / 2, b1 = max(x) / 4, b2 = max(x) * 2)
  miss <- is.na(start) | !is.finite(start)
  start[miss] <- guess[names(start)[miss]]

  best <- .wls_fit(x, y, w, model, par, start)

  rn <- tab$LxTx[1]
  d_max <- max(tab$Dose, na.rm = TRUE)
  de <- .de_root(best$predict_at, rn, d_max)

  resid <- y - best$predict_at(x)
  n_par <- length(par)

  # Monte Carlo(Duller 2007): Ln/Tn과 재생점을 각자의 오차 폭 정규분포에서 뽑아 다시 적합, De의 표준편차.
  # De 자체는 원래 자료의 최적 적합에서 나온 값이다(Analyst 매뉴얼 6.2.2.2).
  de_mc <- NA_real_
  if (opt$de_error == "mc" && !is.na(de)) {
    sims <- vapply(seq_len(opt$n_mc), function(i) {
      yy <- stats::rnorm(length(y), y, sd)
      rr <- stats::rnorm(1, rn, tab$LxTx.Error[1])
      fit <- try(.wls_fit(x, yy, w, model, par, best$p), silent = TRUE)
      if (inherits(fit, "try-error")) NA_real_ else .de_root(fit$predict_at, rr, d_max)
    }, numeric(1))
    de_mc <- stats::sd(sims, na.rm = TRUE)
  }

  list(
    predict_at = best$predict_at,
    de = de,
    de_error_mc = de_mc,
    param = par,
    estimate = as.numeric(best$p),
    std_error = as.numeric(best$se),
    used = c(FALSE, used),
    fitted = c(NA_real_, best$predict_at(reg$Dose)),
    avg_dev = sqrt(mean(resid^2)),
    reduced_chi2 = if (length(x) > n_par) sum((resid / sd)^2) / (length(x) - n_par) else NA_real_
  )
}

# Analyst 기본 De 오차(Monte Carlo 끔): Ln/Tn ± S를 적합 곡선에 내려 De 범위를 구한다.
# S = Ln/Tn 오차(fit_error면 평균 편차와 제곱합). 곡선이 포화돼 범위를 못 구하면 NA.
.interpolate_de_error <- function(detail, tab, opt) {
  rn <- tab$LxTx[1]
  s <- tab$LxTx.Error[1]

  if (opt$fit_error) {
    s <- sqrt(s^2 + detail$avg_dev^2)
  }

  d_max <- max(tab$Dose, na.rm = TRUE)
  lo <- .de_root(detail$predict_at, rn - s, d_max)
  hi <- .de_root(detail$predict_at, rn + s, d_max)

  list(lower = lo, upper = hi, error = (hi - lo) / 2, s = s)
}

# 비의 표준오차(Luminescence analyse_SAR.CWOSL 내부 .se.ratio와 같은 식)
.se_ratio <- function(num, num_err, den, den_err) {
  num / den * sqrt((num_err / num)^2 + (den_err / den)^2)
}


# 분석 단위 하나(single-aliquot: POSITION, single-grain: POSITION+GRAIN)에 대해
# SAR을 돌리고 필요한 값만 뽑는다. found는 .position_records()의 반환값이다.
# opt는 .sar_options()의 결과. detail = TRUE면 화면용 상세(Lx/Tx 표·적합 계수)도 만든다.
.run_sar_one <- function(found, signal_integral, background_integral, opt = .sar_options(),
                         detail = FALSE) {

  # signal_integral/background_integral은 c(시작, 끝)이다. analyse_SAR.CWOSL()은 "적분할
  # 채널들의 벡터"를 받으므로 c(900, 1000)을 넘기면 900번·1000번 두 채널만 적분한다.
  # 반드시 시작:끝 전체를 넘긴다.
  sig_ch <- seq(signal_integral[1], signal_integral[2])
  bg_ch <- seq(background_integral[1], background_integral[2])

  obj <- found$obj
  if (opt$use_prev_bg) {
    obj <- .apply_prev_bg(obj, bg_ch)
  }

  # % of largest R: 단위마다 가장 큰 재생 선량점의 이름(R1, R2 ...)이 다르므로 먼저 표만 만들어 찾는다.
  recup_ref <- "Natural"
  if (opt$recuperation_reference == "largest") {
    # 이 사전 계산이 난수를 소비하면 아래 Monte Carlo 오차가 옵션에 따라 달라지므로 난수 상태를 되돌린다.
    rng <- get0(".Random.seed", envir = globalenv(), inherits = FALSE)
    t0 <- try(get_RLum(analyse_SAR.CWOSL(obj, sig_ch, bg_ch, onlyLxTxTable = TRUE,
                                         plot = FALSE, verbose = FALSE), "LnLxTnTx.table"), silent = TRUE)
    if (!inherits(t0, "try-error") && !is.null(t0)) {
      reg <- t0[t0$Name != "Natural" & !t0$Repeated & t0$Dose > 0, , drop = FALSE]
      if (nrow(reg) > 0) recup_ref <- reg$Name[which.max(reg$Dose)]
    }
    if (!is.null(rng)) assign(".Random.seed", rng, envir = globalenv())
  }

  res <- analyse_SAR.CWOSL(
    object = obj,
    signal_integral = sig_ch,
    background_integral = bg_ch,
    rejection.criteria = list(
      recycling.ratio = opt$recycling_ratio,
      recuperation.rate = opt$recuperation_rate,
      palaeodose.error = opt$palaeodose_error,
      testdose.error = opt$testdose_error,
      exceed.max.regpoint = opt$exceed_max_regpoint,
      consider.uncertainties = opt$consider_uncertainties,
      recuperation_reference = recup_ref
    ),
    fit.method = opt$fit_method,
    fit.force_through_origin = opt$force_origin,
    fit.includingRepeatedRegPoints = opt$include_repeated,
    n.MC = opt$n_mc,
    sig0 = sqrt(2) * opt$measurement_error / 100,
    plot = FALSE,
    verbose = FALSE
  )

  if (is.null(res)) {
    stop("SAR 분석이 결과를 반환하지 않았습니다.")
  }

  data <- get_RLum(res, "data")

  if (is.null(data) || nrow(data) == 0) {
    stop("SAR 결과에 De 값이 없습니다.")
  }

  tab <- as.data.frame(get_RLum(res, "LnLxTnTx.table"))

  # 품질 지표는 rejection.criteria 표에 Criteria/Value 행으로 들어온다.
  rc <- try(as.data.frame(get_RLum(res, "rejection.criteria")), silent = TRUE)
  if (inherits(rc, "try-error") || is.null(rc)) {
    rc <- data.frame(Criteria = character(0), Value = numeric(0), Threshold = numeric(0), Status = character(0))
  }
  rc <- rc[, c("Criteria", "Value", "Threshold", "Status")]

  get_one <- function(col) {
    if (col %in% colnames(data)) data[[col]][1] else NA
  }

  de <- as.numeric(get_one("De"))
  de_error_mc <- as.numeric(get_one("De.Error"))
  de_error <- de_error_mc
  de_error_lower <- NA_real_
  de_error_upper <- NA_real_

  fd <- if (detail || opt$de_error == "interpolate" || opt$fit_weighting == "analyst") .fit_detail(tab, opt) else NULL

  # Analyst식 1/σ^2 적합: De와 Monte Carlo 오차를 이 적합으로 다시 구한다.
  if (opt$fit_weighting == "analyst") {
    af <- try(.analyst_fit(tab, opt, if (is.null(fd)) NULL else fd$fit), silent = TRUE)
    if (inherits(af, "try-error")) {
      warning("Analyst식 적합 실패: ", trimws(attr(af, "condition")$message))
      fd <- NULL
      de <- de_error_mc <- de_error <- NA_real_
    } else {
      fd <- af
      de <- af$de
      de_error_mc <- de_error <- af$de_error_mc
    }
  }

  # Analyst 기본 오차(Monte Carlo 끔).
  if (opt$de_error == "interpolate") {
    if (is.null(fd) || is.na(de)) {
      de_error <- NA_real_
    } else {
      ie <- .interpolate_de_error(fd, tab, opt)
      de_error <- ie$error
      de_error_lower <- ie$lower
      de_error_upper <- ie$upper
    }
  }

  # De나 De 오차를 Luminescence와 다르게 구했으면 De에 걸린 기준(Palaeodose error, De > max. dose point)을
  # 같은 규칙(analyse_SAR.CWOSL)으로 다시 판정한다.
  if (opt$fit_weighting == "analyst" || opt$de_error == "interpolate") {
    k <- which(rc$Criteria == "Palaeodose error")
    if (length(k) == 1) {
      rc$Value[k] <- de_error / de
      th <- rc$Threshold[k]
      rc$Status[k] <- if (is.na(th)) "OK" else if (isTRUE(rc$Value[k] <= th)) "OK" else "FAILED"
    }
    k <- which(rc$Criteria == "De > max. dose point")
    if (length(k) == 1) {
      rc$Value[k] <- de - if (opt$consider_uncertainties) de_error else 0
      th <- rc$Threshold[k]
      rc$Status[k] <- if (is.na(th)) "OK" else if (isTRUE(de <= th)) "OK" else "FAILED"
    }
  }

  # Tn signal more than 3 sigma above BG (자연 다음 시험선량 = 표의 첫 행)
  if (opt$tn_3sigma) {
    tn_sigma <- tab$Net_TnTx[1] / sqrt(max(tab$TnTx.BG[1], 0))
    rc <- rbind(rc, data.frame(
      Criteria = "Tn > 3 sigma BG", Value = tn_sigma, Threshold = 3,
      Status = if (isTRUE(tn_sigma >= 3)) "OK" else "FAILED"
    ))
  }

  # 최종 판정: 기준 행 중 하나라도 FAILED면 탈락. De가 없으면 Luminescence 판정(NA) 그대로.
  rc_status <- as.character(get_one("RC.Status"))
  if (is.na(de) && opt$fit_weighting == "analyst") {
    rc_status <- "FAILED"   # 1/σ² 적합에서 De(교점)가 없으면 판정할 수 없으므로 탈락
  } else if (!is.na(rc_status)) {
    rc_status <- if (any(rc$Status == "FAILED")) "FAILED" else "OK"
  }

  # 화면 ④: 재활용비·복원율(값 ± 오차). 판정에 쓰는 값(rc 표)은 Use errors 옵션이면
  # 오차만큼 보정된 값이라, 여기서는 보정 전 원래 비를 따로 계산해 보여 준다.
  recycling <- NULL
  recuperation <- NULL
  if (detail) {
    rep_rows <- which(tab$Repeated)
    if (length(rep_rows) > 0) {
      prev_rows <- vapply(rep_rows, function(i) which(tab$Dose == tab$Dose[i] & !tab$Repeated)[1], integer(1))
      recycling <- data.frame(
        label = paste0(tab$Name[rep_rows], "/", tab$Name[prev_rows]),
        ratio = tab$LxTx[rep_rows] / tab$LxTx[prev_rows],
        error = .se_ratio(tab$LxTx[rep_rows], tab$LxTx.Error[rep_rows], tab$LxTx[prev_rows], tab$LxTx.Error[prev_rows])
      )
    }
    r0 <- which(tab$Name == "R0")
    ref <- which(tab$Name == recup_ref)
    if (length(r0) > 0 && length(ref) == 1) {
      recuperation <- data.frame(
        label = paste0(tab$Name[r0], "/", if (recup_ref == "Natural") "N" else recup_ref),
        percent = 100 * tab$LxTx[r0] / tab$LxTx[ref],
        error = 100 * .se_ratio(tab$LxTx[r0], tab$LxTx.Error[r0], tab$LxTx[ref], tab$LxTx.Error[ref])
      )
    }
  }

  pick_rc <- function(pattern) {
    hit <- grep(pattern, rc$Criteria, ignore.case = TRUE)
    if (length(hit) == 0) NA_real_ else as.numeric(rc$Value[hit[1]])
  }

  list(
    de = de,
    de_error = de_error,
    de_error_mc = de_error_mc,
    de_error_lower = de_error_lower,
    de_error_upper = de_error_upper,
    rc_status = rc_status,
    fit = as.character(get_one("Fit")),
    n_n = as.numeric(get_one("n_N")),
    recycling_ratio = pick_rc("Recycling ratio"),
    recuperation = pick_rc("Recuperation"),
    recuperation_reference = recup_ref,
    # 발췌한 2개 지표만 넘기면 나머지 기준(testdose error, S/N 등)이 사라진다.
    # 연구자가 왜 FAILED인지 판단하려면 전 항목이 필요하므로 표를 통째로 넘긴다.
    qc_criteria = as.character(rc$Criteria),
    qc_value = suppressWarnings(as.numeric(rc$Value)),
    qc_threshold = suppressWarnings(as.numeric(rc$Threshold)),
    qc_status = as.character(rc$Status),
    table = tab,
    fit_detail = fd,
    recycling = recycling,
    recuperation_detail = recuperation,

    res = res
  )
}


# 파일의 채널 수(NPOINTS 최대값)에 맞춰 적분 구간 문자열을 검증·변환한다.
.parse_integrals <- function(loaded, signal_integral, background_integral) {
  metadata <- loaded$metadata

  n_points <- if ("NPOINTS" %in% colnames(metadata)) {
    suppressWarnings(max(as.integer(metadata$NPOINTS), na.rm = TRUE))
  } else {
    NA_integer_
  }

  if (!is.finite(n_points)) {
    n_points <- NA_integer_
  }

  list(
    sig = .parse_integral(signal_integral, "Signal integral", n_points),
    bg = .parse_integral(background_integral, "Background integral", n_points)
  )
}

# 모드에 맞는 분석 대상 데이터. single-aliquot 모드에서 single-grain 파일이면
# convert_SG2MG()로 디스크별 grain 신호를 합산한다(De 평균이 아니다).
.mode_bin_data <- function(loaded, mode) {
  if (mode == "single_grain") {
    if (!loaded$single_grain) {
      stop(
        "single-grain 모드는 GRAIN 번호가 기록된 파일에서만 가능합니다. ",
        "이 파일은 single-aliquot 측정입니다."
      )
    }

    return(loaded$bin_data)
  }

  if (loaded$single_grain) convert_SG2MG(loaded$bin_data) else loaded$bin_data
}

# 진행률을 JSON 파일로 남긴다. 웹 계층(PHP)이 이 파일을 읽어 진행 바를 그린다.
# 임시 파일에 쓰고 rename 하므로, 읽는 쪽이 반쯤 쓰인 파일을 보지 않는다.
.write_progress <- function(progress_file, done, total) {
  if (is.null(progress_file)) {
    return(invisible(NULL))
  }

  tmp <- paste0(progress_file, ".tmp")
  writeLines(sprintf('{"done": %d, "total": %d}', as.integer(done), as.integer(total)), tmp)
  file.rename(tmp, progress_file)

  invisible(NULL)
}


# 선택한 POSITION들에 대해 SAR을 일괄 실행한다.
#
# mode:
#   "single_aliquot"  디스크(POSITION)마다 De 하나. single-grain 파일이면 먼저
#                     convert_SG2MG()로 디스크별 grain 신호를 합산한다(De 평균이 아니다).
#   "single_grain"    grain(POSITION+GRAIN)마다 De 하나. GRAIN 번호가 있는 파일만 가능.
#
#   한 단위가 실패해도 전체를 중단하지 않는다.
#   De 분포를 만들려면 De가 여러 개 필요한데, 그 중 하나가 fit 실패로 막힌다고
#   나머지 정상 결과까지 버리면 분석이 불가능해진다.
#   실패한 단위는 사유와 함께 따로 모아서 UI가 보여줄 수 있게 반환한다.
#
# progress_file을 주면 단위 하나가 끝날 때마다 {"done": i, "total": n}을 쓴다.
#
# seed: analyse_SAR.CWOSL()은 De 오차를 Monte Carlo로 추정하고, QC의 "Palaeodose error"가
# 그 오차로 판정한다. 시드를 고정하지 않으면 같은 입력에서도 경계의 grain이
# 통과/탈락을 오간다(실측: 49 grain 중 1개가 시드에 따라 뒤집힘). 단위마다 같은
# 시드를 걸어, 함께 선택된 다른 단위와 무관하게 판정이 재현되게 하고 결과에 기록한다.
run_sar_analysis <- function(path, positions, signal_integral, background_integral,
                             mode = "single_aliquot",
                             progress_file = NULL, seed = 1L, options = NULL) {
  loaded <- load_bin_data(path)
  opt <- .sar_options(options)

  mode <- match.arg(mode, c("single_aliquot", "single_grain"))

  if (is.null(positions) || length(positions) == 0) {
    stop("분석할 POSITION이 선택되지 않았습니다.")
  }

  positions <- sort(unique(as.integer(positions)))

  unknown <- setdiff(positions, loaded$positions)

  if (length(unknown) > 0) {
    stop(
      paste0(
        "파일에 없는 POSITION입니다: ",
        paste(unknown, collapse = ", ")
      )
    )
  }

  integrals <- .parse_integrals(loaded, signal_integral, background_integral)
  sig <- integrals$sig
  bg <- integrals$bg


  # ------------------------------------------------------------
  # 분석 단위 구성
  # ------------------------------------------------------------
  bin_data <- .mode_bin_data(loaded, mode)

  if (mode == "single_grain") {
    keep <- loaded$grain_position %in% positions
    unit_pos <- loaded$grain_position[keep]
    unit_grain <- loaded$grain[keep]
  } else {
    unit_pos <- positions
    unit_grain <- rep(NA_integer_, length(positions))
  }

  n_units <- length(unit_pos)

  ok_position <- integer(0)
  ok_grain <- integer(0)
  ok_de <- numeric(0)
  ok_de_error <- numeric(0)
  ok_de_error_mc <- numeric(0)
  ok_rc_status <- character(0)
  ok_fit <- character(0)
  ok_n_n <- numeric(0)
  ok_recycling <- numeric(0)
  ok_recuperation <- numeric(0)
  ok_warning <- character(0)

  # QC 표는 단위당 여러 행이므로 position/grain 컬럼을 붙여 길게 쌓는다.
  qc_position <- integer(0)
  qc_grain <- integer(0)
  qc_criteria <- character(0)
  qc_value <- numeric(0)
  qc_threshold <- numeric(0)
  qc_status <- character(0)

  failed_position <- integer(0)
  failed_grain <- integer(0)
  failed_reason <- character(0)

  .write_progress(progress_file, 0L, n_units)

  for (i in seq_len(n_units)) {
    pos <- unit_pos[i]
    grain <- unit_grain[i]

    # 경고는 콘솔에만 찍히고 사라지므로 단위별로 모아 결과에 싣는다.
    # (적분 구간 형식 오류도 경고로만 드러났다.)
    unit_warnings <- character(0)

    set.seed(seed)
    one <- try(
      withCallingHandlers(
        .run_sar_one(
          .position_records(bin_data, pos, if (is.na(grain)) NULL else grain),
          sig, bg, opt
        ),
        warning = function(w) {
          unit_warnings <<- c(unit_warnings, conditionMessage(w))
          invokeRestart("muffleWarning")
        }
      ),
      silent = TRUE
    )

    .write_progress(progress_file, i, n_units)

    if (inherits(one, "try-error")) {
      failed_position <- c(failed_position, pos)
      failed_grain <- c(failed_grain, grain)
      failed_reason <- c(
        failed_reason,
        trimws(as.character(attr(one, "condition")$message))
      )

      next
    }

    ok_position <- c(ok_position, pos)
    ok_grain <- c(ok_grain, grain)
    ok_de <- c(ok_de, one$de)
    ok_de_error <- c(ok_de_error, one$de_error)
    ok_de_error_mc <- c(ok_de_error_mc, one$de_error_mc)
    ok_rc_status <- c(ok_rc_status, one$rc_status)
    ok_fit <- c(ok_fit, one$fit)
    ok_n_n <- c(ok_n_n, one$n_n)
    ok_recycling <- c(ok_recycling, one$recycling_ratio)
    ok_recuperation <- c(ok_recuperation, one$recuperation)
    ok_warning <- c(ok_warning, paste(unique(unit_warnings), collapse = " | "))

    n_rows <- length(one$qc_criteria)

    if (n_rows > 0) {
      qc_position <- c(qc_position, rep(pos, n_rows))
      qc_grain <- c(qc_grain, rep(grain, n_rows))
      qc_criteria <- c(qc_criteria, one$qc_criteria)
      qc_value <- c(qc_value, one$qc_value)
      qc_threshold <- c(qc_threshold, one$qc_threshold)
      qc_status <- c(qc_status, one$qc_status)
    }
  }

  if (length(ok_position) == 0) {
    stop(
      paste0(
        "선택한 분석 단위 ", n_units, "개 전부 SAR 분석에 실패했습니다. ",
        "첫 번째 사유: ",
        if (length(failed_reason) > 0) failed_reason[1] else "(사유 없음)"
      )
    )
  }

  # 디스크별 요약: 분석 단위 수(single-grain이면 grain 수)와 QC 통과 수.
  disc <- sort(unique(unit_pos))
  disc_n_units <- as.integer(table(factor(unit_pos, levels = disc)))
  disc_n_accepted <- as.integer(table(factor(ok_position[ok_rc_status == "OK"], levels = disc)))

  list(
    mode = mode,
    seed = as.integer(seed),
    options = opt,
    signal_integral = as.integer(sig),
    background_integral = as.integer(bg),

    n_requested = as.integer(n_units),
    n_success = as.integer(length(ok_position)),
    n_failed = as.integer(length(failed_position)),

    position = as.integer(ok_position),
    grain = as.integer(ok_grain),
    de = as.numeric(ok_de),
    de_error = as.numeric(ok_de_error),
    de_error_mc = as.numeric(ok_de_error_mc),
    rc_status = as.character(ok_rc_status),
    fit = as.character(ok_fit),
    n_n = as.numeric(ok_n_n),
    recycling_ratio = as.numeric(ok_recycling),
    recuperation = as.numeric(ok_recuperation),
    warning = as.character(ok_warning),

    qc_position = as.integer(qc_position),
    qc_grain = as.integer(qc_grain),
    qc_criteria = as.character(qc_criteria),
    qc_value = as.numeric(qc_value),
    qc_threshold = as.numeric(qc_threshold),
    qc_status = as.character(qc_status),

    failed_position = as.integer(failed_position),
    failed_grain = as.integer(failed_grain),
    failed_reason = as.character(failed_reason),

    disc_position = as.integer(disc),
    disc_n_units = disc_n_units,
    disc_n_accepted = disc_n_accepted
  )
}


# 분석 단위 하나의 선량-반응 곡선과 SAR 상세(Analyst 화면 ③ Lx/Tx 표, ④ 적합 결과)를 반환한다.
# run_sar_analysis()와 같은 데이터·같은 시드·같은 옵션으로 계산하므로 De가 표와 일치한다.
#
# points: SAR 측정점. Natural(자연 신호), R1..(재생 선량), Repeated=TRUE(recycling 반복점),
#         Dose 0 재생점(recuperation). 선량 단위는 파일의 IRR_TIME 그대로(현재 초).
#         signal/bg/test_signal/test_bg는 Analyst 표와 같은 열이다(배경은 신호 구간 채널 수로 환산한 값).
#         used = 곡선 적합에 쓴 점, fitted = 그 선량에서의 곡선 값.
# curve : 반올림 전 적합 객체로 격자에서 계산한 곡선(적합 객체가 없으면 Luminescence Formula로).
# fit   : 적합식 계수 ± 표준오차, 평균 편차(Duller 2007 식 7), reduced chi^2.
get_dose_response <- function(path, pos, signal_integral, background_integral,
                              grain = NULL, mode = "single_aliquot", seed = 1L,
                              n_curve = 100L, options = NULL) {
  loaded <- load_bin_data(path)
  mode <- match.arg(mode, c("single_aliquot", "single_grain"))
  opt <- .sar_options(options)
  integrals <- .parse_integrals(loaded, signal_integral, background_integral)
  bin_data <- .mode_bin_data(loaded, mode)

  if (mode == "single_grain" && is.null(grain)) {
    stop("single-grain 모드에서는 GRAIN을 지정해야 합니다.")
  }

  if (mode == "single_aliquot") {
    grain <- NULL
  }

  set.seed(seed)
  one <- .run_sar_one(.position_records(bin_data, pos, grain), integrals$sig, integrals$bg, opt, detail = TRUE)

  tab <- one$table
  fd <- one$fit_detail
  formula <- one$res@data$Formula

  curve_x <- numeric(0)
  curve_y <- numeric(0)

  if (length(tab$Dose) > 0) {
    x_max <- max(c(tab$Dose, one$de), na.rm = TRUE) * 1.1
    x <- seq(0, x_max, length.out = n_curve)
    y <- if (!is.null(fd)) {
      try(fd$predict_at(x), silent = TRUE)
    } else if (is.expression(formula)) {
      try(eval(formula[[1]], list(x = x)), silent = TRUE)
    } else {
      NULL
    }

    if (!is.null(y) && !inherits(y, "try-error") && length(y) == length(x)) {
      curve_x <- x
      curve_y <- as.numeric(y)
    }
  }

  n_rows <- nrow(tab)

  list(
    position = as.integer(pos),
    grain = if (is.null(grain)) NA_integer_ else as.integer(grain),
    mode = mode,
    seed = as.integer(seed),
    options = opt,
    signal_integral = as.integer(integrals$sig),
    background_integral = as.integer(integrals$bg),
    de = one$de,
    de_error = one$de_error,
    de_error_mc = one$de_error_mc,
    de_error_lower = one$de_error_lower,
    de_error_upper = one$de_error_upper,
    rc_status = one$rc_status,
    fit = one$fit,
    formula = if (is.expression(formula)) paste(deparse(formula[[1]]), collapse = "") else NA_character_,
    points = data.frame(
      name = as.character(tab$Name),
      dose = as.numeric(tab$Dose),
      signal = as.numeric(tab$LnLx),
      bg = as.numeric(tab$LnLx.BG),
      test_signal = as.numeric(tab$TnTx),
      test_bg = as.numeric(tab$TnTx.BG),
      lxtx = as.numeric(tab$LxTx),
      lxtx_error = as.numeric(tab$LxTx.Error),
      repeated = as.logical(tab$Repeated),
      used = if (is.null(fd)) rep(NA, n_rows) else fd$used,
      fitted = if (is.null(fd)) rep(NA_real_, n_rows) else fd$fitted
    ),
    fit_detail = if (is.null(fd)) NULL else list(
      params = data.frame(name = fd$param, estimate = fd$estimate, std_error = fd$std_error),
      avg_dev = fd$avg_dev,
      reduced_chi2 = fd$reduced_chi2
    ),
    recycling = one$recycling,
    recuperation = one$recuperation_detail,
    recuperation_reference = one$recuperation_reference,
    qc = data.frame(criteria = one$qc_criteria, value = one$qc_value,
                    threshold = one$qc_threshold, status = one$qc_status),
    curve_x = curve_x,
    curve_y = curve_y
  )
}
