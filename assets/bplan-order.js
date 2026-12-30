/*!
 * ============================================================
 * 알파종합 · B안 웹 내부 직접 접수 (공용 모듈)
 * 파일: assets/bplan-order.js
 * ------------------------------------------------------------
 * · index.html · packages.html · link-order.html 세 페이지가 함께 사용합니다.
 * · 배포 후 발급받은 Apps Script 웹 앱 URL(…/exec)을 아래 APPS_SCRIPT_URL
 *   한 곳에만 붙여넣으면 세 페이지의 접수 버튼이 모두 웹 내부 직접 접수
 *   (전체 진행률 막대 · 4단계 · 4개 지역 검증 · 원본 링크 비노출)로 전환됩니다.
 * · URL이 비어 있으면 기존 신청서(폴백) 흐름이 그대로 동작합니다.
 * ============================================================
 */
(function () {
  "use strict";

  /* ===== 여기 한 곳에만 붙여넣기 — Apps Script 웹 앱 URL (…/exec) ===== */
  var APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbyyBVJerE0YUien0JmOqUMl-8LQEsa0IOrqXphtyC3MCZow8Vk0tLX5GNX0rat9QaxEkQ/exec";
  /* =================================================================== */

  var ALLOWED_REGIONS = ["안양시", "과천시", "군포시", "의왕시"];
  var REGION_OTHER = "그 외 지역";
  var REGION_MSG = "빠르고 안전한 직배송 품질 유지를 위해 현재 안양·과천·군포·의왕 지역만 우선 운영하고 있습니다.";
  var REGION_WAIT_TEXT = "[권역 확대 알림 신청]\n• 희망 지역: \n• 학교·기관명: \n• 연락처: ";
  var KAKAO_CHAT_URL = "https://pf.kakao.com/_EwFxhn/chat";
  var POSTCODE_URL = "https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js";
  var ADDR_FAIL_MSG = "주소 검색을 불러오지 못했어요. 배송지 주소를 직접 입력해 주세요.";
  var ALLOWED_DOMAINS = ["coupang.com", "coupa.ng", "naver.com", "naver.me"];
  var DOMAIN_MSG = "쿠팡·네이버 쇼핑몰 링크만 접수할 수 있습니다. 링크가 쿠팡(coupang.com) 또는 네이버(naver.com · naver.me) 상품인지 확인해 주세요.";
  var STEP_LABELS = ["1/4 상품 확인", "2/4 배송·지역", "3/4 연락처·결제", "4/4 동의·접수"];
  var STEP_SHORT = ["상품확인", "배송·지역", "연락처·결제", "동의·접수"];
  /* 화면 표시 라벨과 서버 전송 값(value)을 분리 — value는 Code.gs CARD_PAYMENT('법인카드 현장결제')·시트 드롭다운과 그대로 호환 유지 */
  var PAY_OPTIONS = [
    { value: "S2B", label: "S2B(학교장터), G2B(나라장터)" },
    { value: "기관 후불 정산 (계좌이체·세금계산서)", label: "기관 후불 정산 (계좌이체·세금계산서)" },
    { value: "법인카드 현장결제", label: "법인카드 현장결제(200만원 이하)" },
    { value: "상담 후 결정", label: "상담 후 결정" }
  ];
  function paymentLabel(v) {
    for (var pi = 0; pi < PAY_OPTIONS.length; pi++) {
      if (PAY_OPTIONS[pi].value === v) return PAY_OPTIONS[pi].label;
    }
    return v || "";
  }
  var DELIVERY_TYPES = ["학교·기관·군부대", "자택", "기타"];
  var QTY_UNITS = ["개", "박스", "세트", "팩", "봉", "권", "장", "통", "기타"];
  /* ② 링크 주문 전용 — 상품 진행 방식(택1) · 1번(keep) 기본 선택 */
  var PROGRESS_MODES = [
    { value: "keep", label: "링크한 제품 그대로 구매", title: "링크한 제품 그대로 구매해 주세요.", desc: "(품절 및 가격·배송비 변동 시 사전 안내)" },
    { value: "recommend", label: "검증된 인기 대체상품 추천", title: "검증된 인기 대체상품으로 추천해 주세요.", desc: "(리뷰·가성비·유지비 등 핵심 항목 비교 후 선택)" }
  ];
  var PROGRESS_MODE_DEFAULT = "keep";

  var state = {
    open: false,
    step: 1,
    cfg: null,
    items: [],
    extras: [],
    type: "",
    deliveryType: "",
    region: "",
    postcodeAddr: "",
    address: "",
    addressDetail: "",
    entrance: "",
    school: "",
    manager: "",
    contact: "",
    payment: "",
    progressMode: "keep",
    request: "",
    sticker: false,
    stickerLines: ["", "", "", ""],
    deliveryDate: "",
    deliveryTime: "",
    consent: false,
    submitting: false,
    error: "",
    success: null,
    prevOverflow: ""
  };

  var root = null;
  var bound = false;
  var postcodePromise = null;
  var bpToastTimer = null;
  var pcHistPushed = false;    // 주소 검색 레이어가 history.pushState 로 올린 히스토리 엔트리 보유 여부
  var pcBackCleaning = false;  // 정상 닫기 시 history.back() 1회 실행 플래그 (중복·무한 루프 방지)

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function isAllowedProductUrl(u) {
    var s = String(u || "").trim();
    if (!s || /\s/.test(s)) return false;
    try {
      var parsed = new URL(s);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      var host = String(parsed.hostname || "").toLowerCase().replace(/\.+$/, "");
      for (var i = 0; i < ALLOWED_DOMAINS.length; i++) {
        var d = ALLOWED_DOMAINS[i];
        if (host === d || (host.length > d.length + 1 && host.slice(-(d.length + 1)) === "." + d)) return true;
      }
    } catch (e) {}
    return false;
  }

  /* 동기 클립보드 복사 (카톡 인앱 WebView 호환) */
  function copySync(text) {
    var ok = false;
    var ta = null;
    try {
      ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.left = "0";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, ta.value.length); } catch (e0) {}
      ok = document.execCommand("copy");
    } catch (e1) {
      ok = false;
    }
    if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
    if (!ok && navigator.clipboard && navigator.clipboard.writeText) {
      try { navigator.clipboard.writeText(text); ok = true; } catch (e2) {}
    }
    return ok;
  }

  /* ============================================================
   * 진행률 계산 — 단계별 필수 필드(100점 = 4단계 × 25점)
   * ============================================================ */
  function countTrue(arr) {
    var n = 0;
    for (var i = 0; i < arr.length; i++) if (arr[i]) n++;
    return n;
  }

  function computeProgress() {
    if (state.success) return 100;
    var pts = 0;
    // 1/4 상품 확인 — 상품(또는 구성)이 있으면 25
    var hasItem = state.items.length > 0;
    if (!hasItem) {
      for (var e = 0; e < state.extras.length; e++) { if (state.extras[e] && state.extras[e].value) { hasItem = true; break; } }
    }
    if (hasItem) pts += 25;
    // 2/4 배송·지역 — 배송지 유형 · 지역(허용 4곳) · 배송지 주소
    var s2 = [!!state.deliveryType, ALLOWED_REGIONS.indexOf(state.region) >= 0, !!(state.address || "").trim()];
    pts += 25 * countTrue(s2) / 3;
    // 3/4 연락처·결제 — 학교·기관명 · 담당자 · 연락처 · 결제 방식
    var s3 = [!!(state.school || "").trim(), !!(state.manager || "").trim(), !!(state.contact || "").trim(), !!state.payment];
    pts += 25 * countTrue(s3) / 4;
    // 4/4 동의·접수 — 개인정보 동의
    if (state.consent) pts += 25;
    return Math.round(pts);
  }

  function updateChrome() {
    if (!root) return;
    var pct = computeProgress();
    var stepNo = state.success ? 4 : Math.min(Math.max(state.step, 1), 4);
    var pctEl = $("bpPct");
    var fillEl = $("bpProgFill");
    var barEl = $("bpProgBar");
    var stepEl = $("bpStepLabel");
    if (pctEl) pctEl.textContent = pct + "%";
    if (fillEl) fillEl.style.width = pct + "%";
    if (barEl) barEl.setAttribute("aria-valuenow", String(pct));
    if (stepEl) stepEl.textContent = state.success ? "4/4 동의·접수 · 접수 완료" : STEP_LABELS[stepNo - 1];
    var chips = root.querySelectorAll("#bpSteps li");
    for (var i = 0; i < chips.length; i++) {
      var on = (i + 1) === stepNo;
      var done = state.success || (i + 1) < stepNo;
      chips[i].className = "bp-stepchip" + (on ? " is-active" : "") + (done ? " is-done" : "");
      if (on) chips[i].setAttribute("aria-current", "step"); else chips[i].removeAttribute("aria-current");
    }
  }

  /* ============================================================
   * DOM 생성 · 스타일 (최초 1회)
   * ============================================================ */
  var STYLE = [
    "#bpOverlay.bp-overlay{position:fixed;top:0;left:0;right:0;bottom:0;z-index:99990;background:#F1F4F8;color:#1F242B;display:flex;flex-direction:column;font-family:inherit;text-align:left;}",
    "#bpOverlay[hidden]{display:none !important;}",
    "#bpOverlay *{box-sizing:border-box;}",
    ".bp-sheet{display:flex;flex-direction:column;width:100%;max-width:480px;margin:0 auto;height:100%;background:#F1F4F8;overflow:hidden;}",
    ".bp-head{flex:0 0 auto;background:#13294A;color:#fff;padding:14px 16px 12px;border-bottom:4px solid #FFD83B;}",
    ".bp-head-row{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;}",
    ".bp-kicker{margin:0 0 2px;font-size:11.5px;font-weight:700;color:#FFD83B;letter-spacing:.01em;}",
    ".bp-title{margin:0;font-size:19px;font-weight:800;line-height:1.3;color:#fff;letter-spacing:-.02em;}",
    ".bp-close{flex:0 0 auto;width:34px;height:34px;border:0;border-radius:10px;background:rgba(255,255,255,.12);color:#fff;font-size:20px;line-height:1;cursor:pointer;}",
    ".bp-close:active{background:rgba(255,255,255,.25);}",
    ".bp-prog-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;}",
    ".bp-prog-step{font-size:13px;font-weight:800;color:#fff;}",
    ".bp-prog-pct{font-size:16px;font-weight:800;color:#FFD83B;font-variant-numeric:tabular-nums;}",
    ".bp-prog{position:relative;height:9px;margin-top:6px;border-radius:99px;background:#2A4168;overflow:hidden;}",
    ".bp-prog-fill{display:block;height:100%;width:0%;border-radius:99px;background:#FFD83B;transition:width .28s ease;}",
    ".bp-steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;margin:10px 0 0;padding:0;list-style:none;}",
    ".bp-stepchip{display:flex;flex-direction:column;align-items:center;gap:2px;padding:5px 2px;border-radius:8px;background:rgba(255,255,255,.08);color:#9FB2CC;font-size:10px;font-weight:700;line-height:1.2;text-align:center;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;}",
    ".bp-stepchip b{font-size:10.5px;font-weight:800;color:#7F95B5;}",
    ".bp-stepchip.is-active{background:#FFD83B;color:#13294A;}",
    ".bp-stepchip.is-active b{color:#13294A;}",
    ".bp-stepchip.is-done{background:rgba(255,216,59,.22);color:#FFE27A;}",
    ".bp-stepchip.is-done b{color:#FFE27A;}",
    ".bp-body{flex:1 1 auto;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:16px 16px 22px;}",
    ".bp-h{margin:0 0 12px;font-size:16.5px;font-weight:800;color:#13294A;line-height:1.35;letter-spacing:-.02em;}",
    ".bp-sub{margin:-6px 0 12px;font-size:12.5px;color:#5B6470;line-height:1.5;}",
    ".bp-items{list-style:none;margin:0 0 12px;padding:0;display:flex;flex-direction:column;gap:8px;}",
    ".bp-item{display:flex;align-items:center;gap:10px;padding:11px 12px;border-radius:14px;background:#fff;border:1px solid #E2E8F0;}",
    ".bp-no{flex:0 0 auto;width:26px;height:26px;border-radius:8px;background:#13294A;color:#FFD83B;font-size:12px;font-weight:800;display:flex;align-items:center;justify-content:center;}",
    ".bp-thumb{flex:0 0 auto;width:44px;height:44px;border-radius:10px;object-fit:cover;border:1px solid #E2E8F0;background:#F8FAFC;}",
    ".bp-item-main{flex:1 1 auto;min-width:0;}",
    ".bp-item-name{margin:0;font-size:14px;font-weight:800;color:#13294A;line-height:1.35;word-break:keep-all;overflow-wrap:anywhere;}",
    ".bp-item-alias{margin:2px 0 0;font-size:12px;font-weight:600;color:#5B6470;line-height:1.4;word-break:keep-all;overflow-wrap:anywhere;}",
    ".bp-item-meta{margin:3px 0 0;font-size:12px;font-weight:600;color:#3D4A5C;line-height:1.4;word-break:keep-all;overflow-wrap:anywhere;}",
    ".bp-item-edit{flex-direction:column;align-items:stretch;gap:8px;}",
    ".bp-item-head{display:flex;align-items:center;gap:10px;min-width:0;}",
    ".bp-item-edit-row{display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px dashed #DDE4EE;min-width:0;}",
    ".bp-edit-line{display:flex;align-items:center;gap:6px;min-width:0;margin:0;}",
    ".bp-edit-lbl{flex:0 0 auto;font-size:11.5px;font-weight:800;color:#3D4A5C;line-height:1.2;white-space:nowrap;}",
    ".bp-stepper{display:flex;align-items:center;gap:4px;flex:0 0 auto;}",
    ".bp-step{flex:0 0 auto;width:34px;height:38px;padding:0;border-radius:10px;border:1.5px solid #CBD5E1;background:#fff;color:#13294A;font-family:inherit;font-size:18px;font-weight:800;line-height:1;cursor:pointer;}",
    ".bp-step:active{background:#EEF3FA;}",
    ".bp-qty-input{flex:0 0 auto;width:54px;height:38px;padding:0 4px;border-radius:10px;border:1.5px solid #CBD5E1;background:#fff;font-family:inherit;font-size:14px;font-weight:800;color:#13294A;text-align:center;outline:none;-moz-appearance:textfield;appearance:textfield;}",
    ".bp-qty-input::-webkit-outer-spin-button,.bp-qty-input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}",
    ".bp-qty-input::placeholder{font-size:11px;font-weight:700;color:#8A94A1;}",
    ".bp-unit-select{flex:0 0 auto;width:auto;min-width:64px;height:38px;padding:0 26px 0 8px;border-radius:10px;border:1.5px solid #CBD5E1;background-color:#fff;background-image:linear-gradient(45deg,transparent 50%,#5B6470 50%),linear-gradient(135deg,#5B6470 50%,transparent 50%);background-position:calc(100% - 14px) 16px,calc(100% - 9px) 16px;background-size:5px 5px,5px 5px;background-repeat:no-repeat;font-family:inherit;font-size:13px;font-weight:700;color:#13294A;outline:none;-webkit-appearance:none;appearance:none;}",
    ".bp-opt-input{flex:1 1 auto;min-width:0;height:38px;padding:0 10px;border-radius:10px;border:1.5px solid #CBD5E1;background:#fff;font-family:inherit;font-size:13px;font-weight:600;color:#1F242B;outline:none;}",
    ".bp-opt-input::placeholder{font-size:12px;color:#8A94A1;}",
    ".bp-qty-input:focus,.bp-unit-select:focus,.bp-opt-input:focus{border-color:#13294A;box-shadow:0 0 0 3px rgba(19,41,74,.12);}",
    "@media (max-width:349px){.bp-edit-lbl{font-size:11px;} .bp-step{width:32px;} .bp-qty-input{width:50px;} .bp-unit-select{min-width:58px;}}",
    ".bp-extras{margin:0 0 12px;padding:11px 13px;border-radius:14px;background:#FFF9E8;border:1px solid #F2DE9E;}",
    ".bp-extras p{margin:0;font-size:12.5px;line-height:1.55;color:#5A4A1D;word-break:keep-all;overflow-wrap:anywhere;}",
    ".bp-extras p + p{margin-top:4px;}",
    ".bp-extras b{font-weight:800;color:#3D3210;margin-right:4px;}",
    ".bp-note{margin:10px 0 0;font-size:11.5px;line-height:1.55;color:#6B7684;word-break:keep-all;}",
    ".bp-field{margin:0 0 13px;}",
    ".bp-label{display:block;margin:0 0 6px;font-size:13px;font-weight:800;color:#13294A;}",
    ".bp-label em{margin-left:4px;font-style:normal;font-size:11px;font-weight:700;color:#8A94A1;}",
    ".bp-label em.req{color:#C2410C;}",
    ".bp-input,.bp-select,.bp-textarea{display:block;width:100%;min-height:46px;padding:11px 12px;border-radius:12px;border:1.5px solid #CBD5E1;background:#fff;font-size:15px;font-weight:600;color:#1F242B;font-family:inherit;line-height:1.4;outline:none;-webkit-appearance:none;appearance:none;}",
    ".bp-select{background-image:linear-gradient(45deg,transparent 50%,#5B6470 50%),linear-gradient(135deg,#5B6470 50%,transparent 50%);background-position:calc(100% - 18px) 20px,calc(100% - 13px) 20px;background-size:5px 5px,5px 5px;background-repeat:no-repeat;padding-right:34px;}",
    ".bp-textarea{min-height:70px;resize:vertical;}",
    ".bp-input.bp-date{min-height:46px;text-align:left;}",
    ".bp-addr-row{display:flex;align-items:stretch;gap:8px;}",
    ".bp-addr-row .bp-input{flex:1 1 auto;min-width:0;}",
    ".bp-addr-btn{flex:0 0 auto;min-height:46px;padding:0 10px;border-radius:12px;border:1.5px solid #13294A;background:#fff;color:#13294A;font-family:inherit;font-size:13.5px;font-weight:800;line-height:1.2;white-space:nowrap;cursor:pointer;}",
    ".bp-addr-btn:active{background:#EEF3FA;}",
    ".bp-addr-btn:disabled{opacity:.55;cursor:default;}",
    ".bp-toast{position:fixed;left:50%;bottom:calc(86px + env(safe-area-inset-bottom,0px));transform:translate(-50%,10px);max-width:calc(100vw - 32px);width:max-content;padding:11px 16px;border-radius:14px;background:#1F242B;color:#fff;font-size:13.5px;font-weight:600;line-height:1.45;text-align:center;word-break:keep-all;opacity:0;pointer-events:none;transition:opacity .16s ease-out,transform .16s ease-out;z-index:2;}",
    ".bp-toast.show{opacity:1;transform:translate(-50%,0);}",
    ".bp-pc-layer{position:fixed;top:0;left:0;right:0;bottom:0;z-index:5;display:flex;flex-direction:column;background:#fff;}",
    ".bp-pc-layer[hidden]{display:none !important;}",
    ".bp-pc-head{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:#13294A;color:#fff;border-bottom:3px solid #FFD83B;}",
    ".bp-pc-title{font-size:16px;font-weight:800;color:#fff;line-height:1.2;}",
    ".bp-pc-back{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 12px;border-radius:999px;border:0;background:#FFD83B;color:#13294A;font-family:inherit;font-size:13.5px;font-weight:800;line-height:1;letter-spacing:-.02em;white-space:nowrap;cursor:pointer;}",
    ".bp-pc-back:active{filter:brightness(.96);}",
    ".bp-pc-box{flex:1 1 auto;min-height:0;position:relative;overflow:auto;background:#fff;}",
    "@media (max-width:349px){#bpOverlay .bp-input::placeholder,#bpOverlay .bp-textarea::placeholder{font-size:13px;}}",
    ".bp-input:focus,.bp-select:focus,.bp-textarea:focus{border-color:#13294A;box-shadow:0 0 0 3px rgba(19,41,74,.12);}",
    ".bp-input.is-invalid,.bp-select.is-invalid{border-color:#DC2626;background:#FEF2F2;}",
    ".bp-help{margin:6px 0 0;font-size:11.5px;line-height:1.5;color:#6B7684;word-break:keep-all;}",
    ".bp-chips{display:flex;flex-wrap:wrap;gap:7px;}",
    ".bp-chips.bp-col{flex-direction:column;flex-wrap:nowrap;}",
    ".bp-chip{min-height:42px;padding:9px 13px;border-radius:11px;border:1.5px solid #CBD5E1;background:#fff;font-size:13.5px;font-weight:700;color:#3D4A5C;font-family:inherit;cursor:pointer;text-align:left;line-height:1.35;word-break:keep-all;}",
    ".bp-modes{display:flex;flex-direction:column;gap:8px;}",
    ".bp-mode{display:flex;align-items:flex-start;gap:10px;margin:0;padding:12px 13px;border-radius:14px;border:1.5px solid #CBD5E1;background:#fff;cursor:pointer;}",
    ".bp-mode.is-on{border-color:#13294A;background:#EEF3FA;box-shadow:inset 0 0 0 1px #13294A;}",
    ".bp-mode input{flex:0 0 auto;width:20px;height:20px;margin:1px 0 0;accent-color:#13294A;}",
    ".bp-mode-body{flex:1 1 auto;min-width:0;display:block;}",
    ".bp-mode-title{display:block;font-size:14px;font-weight:800;color:#13294A;line-height:1.4;letter-spacing:-.01em;word-break:keep-all;overflow-wrap:anywhere;}",
    ".bp-mode-desc{display:block;margin-top:2px;font-size:12px;font-weight:600;color:#5B6470;line-height:1.45;word-break:keep-all;overflow-wrap:anywhere;}",
    ".bp-chip[aria-pressed='true'],.bp-chip[aria-checked='true']{border-color:#13294A;background:#13294A;color:#fff;}",
    ".bp-err{margin:7px 0 0;padding:9px 11px;border-radius:10px;background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;font-size:12.5px;font-weight:700;line-height:1.5;word-break:keep-all;}",
    ".bp-step-err{margin:0 0 12px;}",
    ".bp-region-notice{margin:9px 0 0;padding:12px 13px;border-radius:13px;background:#FFF4E5;border:1.5px solid #F5C77E;}",
    ".bp-region-msg{margin:0;font-size:12.5px;font-weight:700;line-height:1.55;color:#7A4A0B;word-break:keep-all;}",
    ".bp-region-btn{display:flex;align-items:center;justify-content:center;min-height:44px;margin-top:10px;padding:10px 12px;border-radius:11px;background:#FFD83B;color:#13294A;font-size:13.5px;font-weight:800;text-decoration:none;text-align:center;line-height:1.35;word-break:keep-all;}",
    ".bp-region-btn:active{background:#F2C91F;}",
    ".bp-region-copy{margin:7px 0 0;font-size:11.5px;font-weight:700;color:#1F7A3D;line-height:1.45;}",
    ".bp-region-status{margin:8px 0 0;display:flex;align-items:center;min-width:0;}",
    ".bp-region-status[hidden]{display:none !important;}",
    ".bp-region-badge{display:inline-flex;align-items:center;max-width:100%;padding:6px 11px;border-radius:999px;background:#E7F6EC;border:1.5px solid #9BD3AE;color:#146C2E;font-size:12.5px;font-weight:800;line-height:1.3;word-break:keep-all;}",
    ".bp-region-ask{margin:0;font-size:12px;font-weight:700;line-height:1.45;color:#7A4A0B;word-break:keep-all;}",
    ".bp-review{margin:0 0 12px;padding:12px 13px;border-radius:14px;background:#fff;border:1px solid #E2E8F0;}",
    ".bp-review dl{margin:0;display:grid;grid-template-columns:82px minmax(0,1fr);gap:6px 8px;}",
    ".bp-review dt{font-size:11.5px;font-weight:700;color:#6B7684;line-height:1.5;}",
    ".bp-review dd{margin:0;font-size:12.5px;font-weight:700;color:#1F242B;line-height:1.5;word-break:keep-all;overflow-wrap:anywhere;}",
    ".bp-sum{margin:0 0 12px;padding:10px 12px;border-radius:12px;background:#EEF3FA;border:1px solid #D5E0EE;font-size:12.5px;font-weight:700;color:#13294A;line-height:1.5;word-break:keep-all;}",
    ".bp-consent{display:flex;align-items:flex-start;gap:9px;padding:12px 13px;border-radius:14px;background:#fff;border:1.5px solid #CBD5E1;cursor:pointer;}",
    ".bp-consent input{flex:0 0 auto;width:20px;height:20px;margin:1px 0 0;accent-color:#13294A;}",
    ".bp-consent span{font-size:12.5px;line-height:1.55;color:#3D4A5C;word-break:keep-all;}",
    ".bp-consent b{display:block;font-size:13px;font-weight:800;color:#13294A;margin-bottom:2px;}",
    ".bp-sticker-toggle{display:flex;align-items:flex-start;gap:9px;margin:0;padding:11px 13px;border-radius:13px;background:#fff;border:1.5px solid #CBD5E1;cursor:pointer;}",
    ".bp-sticker-toggle input{flex:0 0 auto;width:20px;height:20px;margin:1px 0 0;accent-color:#13294A;}",
    ".bp-sticker-toggle b{display:block;font-size:13px;font-weight:800;color:#13294A;line-height:1.4;}",
    ".bp-sticker-toggle b em{margin-left:4px;font-style:normal;font-size:11px;font-weight:700;color:#8A94A1;}",
    ".bp-sticker-help{display:block;margin-top:2px;font-size:11.5px;font-weight:600;color:#5B6470;line-height:1.45;word-break:keep-all;}",
    ".bp-sticker-box{margin-top:8px;padding:10px 11px;border-radius:13px;background:#FFF9E8;border:1px solid #F2DE9E;}",
    ".bp-sticker-box[hidden]{display:none !important;}",
    ".bp-sticker-row{display:flex;align-items:center;gap:7px;}",
    ".bp-sticker-row + .bp-sticker-row{margin-top:6px;}",
    ".bp-sticker-no{flex:0 0 auto;width:24px;font-size:11.5px;font-weight:800;color:#7A4A0B;text-align:center;}",
    ".bp-sticker-row .bp-input{flex:1 1 auto;min-width:0;min-height:42px;padding:9px 10px;font-size:14px;}",
    ".bp-review dd{white-space:pre-line;}",
    ".bp-foot{flex:0 0 auto;display:flex;gap:8px;padding:10px 16px calc(12px + env(safe-area-inset-bottom,0px));background:#fff;border-top:1px solid #E2E8F0;}",
    ".bp-btn{flex:1 1 0;min-height:50px;padding:12px 10px;border-radius:13px;border:1.5px solid #CBD5E1;background:#fff;font-size:15px;font-weight:800;font-family:inherit;color:#3D4A5C;cursor:pointer;line-height:1.3;word-break:keep-all;}",
    ".bp-btn-primary{flex:1.6 1 0;border-color:#13294A;background:#13294A;color:#fff;}",
    ".bp-btn-primary:disabled{opacity:.55;cursor:default;}",
    ".bp-btn-ghost{flex:0 0 92px;}",
    ".bp-success{text-align:center;padding:10px 0 0;}",
    ".bp-check{width:62px;height:62px;margin:6px auto 12px;border-radius:50%;background:#13294A;color:#FFD83B;font-size:32px;font-weight:800;line-height:62px;}",
    ".bp-success h3{margin:0 0 6px;font-size:19px;font-weight:800;color:#13294A;letter-spacing:-.02em;}",
    ".bp-success-lead{margin:0 0 14px;font-size:13px;font-weight:600;color:#5B6470;line-height:1.55;word-break:keep-all;}",
    ".bp-success .bp-review{text-align:left;margin-bottom:12px;}",
    ".bp-copy-note{margin:8px 0 0;font-size:11.5px;font-weight:700;color:#1F7A3D;}"
  ].join("\n");

  function ensureDom() {
    if (root) return root;
    if (!document.getElementById("bpStyle")) {
      var st = document.createElement("style");
      st.id = "bpStyle";
      st.textContent = STYLE;
      document.head.appendChild(st);
    }
    var ov = document.createElement("div");
    ov.className = "bp-overlay";
    ov.id = "bpOverlay";
    ov.hidden = true;
    ov.innerHTML =
      '<section class="bp-sheet" role="dialog" aria-modal="true" aria-labelledby="bpTitle">' +
        '<header class="bp-head">' +
          '<div class="bp-head-row">' +
            '<div>' +
              '<p class="bp-kicker" id="bpKicker">알파종합 · 주문 접수</p>' +
              '<h2 class="bp-title" id="bpTitle">주문 접수</h2>' +
            '</div>' +
            '<button type="button" class="bp-close" id="bpClose" aria-label="닫기">×</button>' +
          '</div>' +
          '<div class="bp-prog-row">' +
            '<span class="bp-prog-step" id="bpStepLabel">1/4 상품 확인</span>' +
            '<span class="bp-prog-pct" id="bpPct">0%</span>' +
          '</div>' +
          '<div class="bp-prog" id="bpProgBar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="전체 진행률"><span class="bp-prog-fill" id="bpProgFill"></span></div>' +
          '<ol class="bp-steps" id="bpSteps" aria-label="접수 단계">' +
            '<li class="bp-stepchip"><b>1/4</b><span>상품확인</span></li>' +
            '<li class="bp-stepchip"><b>2/4</b><span>배송·지역</span></li>' +
            '<li class="bp-stepchip"><b>3/4</b><span>연락처·결제</span></li>' +
            '<li class="bp-stepchip"><b>4/4</b><span>동의·접수</span></li>' +
          '</ol>' +
        '</header>' +
        '<div class="bp-body" id="bpBody"></div>' +
        '<footer class="bp-foot" id="bpFoot"></footer>' +
      '</section>' +
      '<div class="bp-pc-layer" id="bpPostcodeLayer" hidden>' +
        '<div class="bp-pc-head">' +
          '<span class="bp-pc-title">주소 검색</span>' +
          '<button type="button" class="bp-pc-back" id="bpPostcodeClose">← 주문화면 돌아가기</button>' +
        '</div>' +
        '<div class="bp-pc-box" id="bpPostcodeBox"></div>' +
      '</div>';
    document.body.appendChild(ov);
    root = ov;
    root.addEventListener("click", onClick);
    root.addEventListener("input", onFieldChange);
    root.addEventListener("change", onFieldChange);
    document.addEventListener("keydown", function (e) {
      if (!state.open) return;
      if (e.key === "Escape" || e.key === "Esc") {
        var pcl = $("bpPostcodeLayer");
        if (pcl && !pcl.hidden) { closePostcodeLayer(); return; }
        if (!state.submitting) close();
      }
    });
    // Android 뒤로가기(popstate): 주소 검색 레이어가 열려 있으면 레이어만 닫고 2/4 배송·지역 화면은 그대로 유지
    window.addEventListener("popstate", function () {
      pcBackCleaning = false;
      var pcl = $("bpPostcodeLayer");
      if (pcl && !pcl.hidden) closePostcodeLayer(true);
    });
    return root;
  }

  /* ============================================================
   * 단계별 화면
   * ============================================================ */
  /* ---------------- 상품 수량·단위·옵션 (1/4 인라인 편집) ---------------- */
  function normalizeQtyNum(v) {
    var s = String(v == null ? "" : v).replace(/[^0-9]/g, "");
    if (!s) return "";
    var n = parseInt(s, 10);
    if (!isFinite(n) || n < 1) return "";
    if (n > 99999) n = 99999;
    return String(n);
  }
  function parseItemQty(rawQty, rawUnit) {
    var s = String(rawQty == null ? "" : rawQty).replace(/,/g, "").trim();
    var hint = String(rawUnit || "").trim();
    var num = "", unit = "";
    var m = /^(\d+)\s*(.*)$/.exec(s);
    if (m) { num = normalizeQtyNum(m[1]); unit = m[2].trim(); }
    if (QTY_UNITS.indexOf(unit) < 0) unit = (hint && QTY_UNITS.indexOf(hint) >= 0) ? hint : "개";
    return { qty: num, unit: unit };
  }
  function itemQtyText(it) {
    var q = normalizeQtyNum(it && it.qty);
    if (!q) return "";
    var u = String((it && it.unit) || "");
    if (QTY_UNITS.indexOf(u) < 0) u = "개";
    return q + " " + u;
  }
  function itemOptionText(it) {
    return String((it && (it.option || it.note)) || "").trim();
  }
  function itemMetaText(it) {
    var q = itemQtyText(it), o = itemOptionText(it);
    if (q && o) return q + " · " + o;
    return q || o || "수량 미입력";
  }
  function refreshItemCard(idx) {
    var it = state.items[idx];
    if (!it || !root) return;
    var metaEl = root.querySelector('[data-bp-item-summary="' + idx + '"]');
    if (metaEl) metaEl.textContent = itemMetaText(it);
    var qEl = root.querySelector('[data-bp-qty="' + idx + '"]');
    if (qEl && document.activeElement !== qEl) qEl.value = it.qty || "";
    var uEl = root.querySelector('[data-bp-unit="' + idx + '"]');
    if (uEl) uEl.value = it.unit || "개";
    var oEl = root.querySelector('[data-bp-option="' + idx + '"]');
    if (oEl && document.activeElement !== oEl) oEl.value = it.option || "";
  }
  function itemHtml(it, i) {
    var nm = String(it.name || "").trim() || String(it.alias || "").trim() || ("상품 #" + (i + 1));
    var alias = (it.alias && it.alias !== nm) ? String(it.alias).trim() : "";
    var meta = itemMetaText(it);
    var optVal = itemOptionText(it);
    var unitVal = (QTY_UNITS.indexOf(String(it.unit || "")) >= 0) ? String(it.unit) : "개";
    var unitOpts = QTY_UNITS.map(function (u) {
      return '<option value="' + esc(u) + '"' + (u === unitVal ? ' selected' : '') + '>' + esc(u) + '</option>';
    }).join("");
    return (
      '<li class="bp-item bp-item-edit" data-bp-item="' + i + '">' +
        '<div class="bp-item-head">' +
          (it.photo ? '<img class="bp-thumb" src="' + esc(it.photo) + '" alt="">' : '<span class="bp-no">' + (i + 1) + '</span>') +
          '<div class="bp-item-main">' +
            '<p class="bp-item-name">' + esc(nm) + '</p>' +
            (alias ? '<p class="bp-item-alias">' + esc(alias) + '</p>' : '') +
            '<p class="bp-item-meta" data-bp-item-summary="' + i + '">' + esc(meta) + '</p>' +
          '</div>' +
        '</div>' +
        '<div class="bp-item-edit-row">' +
          '<div class="bp-edit-line">' +
            '<span class="bp-edit-lbl">수량</span>' +
            '<div class="bp-stepper">' +
              '<button type="button" class="bp-step" data-bp-qty-step="-1" data-bp-item-idx="' + i + '" aria-label="' + (i + 1) + '번 상품 수량 줄이기">−</button>' +
              '<input class="bp-qty-input" type="number" min="1" step="1" inputmode="numeric" placeholder="미입력" data-bp-qty="' + i + '" aria-label="' + (i + 1) + '번 상품 수량" value="' + esc(it.qty || "") + '">' +
              '<button type="button" class="bp-step" data-bp-qty-step="1" data-bp-item-idx="' + i + '" aria-label="' + (i + 1) + '번 상품 수량 늘리기">+</button>' +
            '</div>' +
            '<select class="bp-unit-select" data-bp-unit="' + i + '" aria-label="' + (i + 1) + '번 상품 수량 단위">' + unitOpts + '</select>' +
          '</div>' +
          '<label class="bp-edit-line">' +
            '<span class="bp-edit-lbl">옵션 (선택)</span>' +
            '<input class="bp-opt-input" type="text" maxlength="60" autocomplete="off" placeholder="예: 색상·규격 입력" data-bp-option="' + i + '" aria-label="' + (i + 1) + '번 상품 옵션" value="' + esc(optVal) + '">' +
          '</label>' +
        '</div>' +
      '</li>'
    );
  }

  function step1Html() {
    var h = '<h3 class="bp-h">주문 상품을 확인해 주세요</h3>';
    h += '<ul class="bp-items" id="bpItemList">' + state.items.map(itemHtml).join("") + '</ul>';
    var ex = [];
    for (var i = 0; i < state.extras.length; i++) {
      if (state.extras[i] && state.extras[i].value) ex.push(state.extras[i]);
    }
    if (ex.length) {
      h += '<div class="bp-extras">' + ex.map(function (x) {
        return '<p><b>' + esc(x.label) + '</b>' + esc(x.value) + '</p>';
      }).join("") + '</div>';
    }
    h += progressModeHtml();
    h += '<p class="bp-note">수량·단위·옵션은 상품 카드에서 바로 고칠 수 있어요. 확인한 뒤 ‘다음’을 눌러 주세요. 상품 링크는 접수 내용에 자동으로 함께 저장됩니다.</p>';
    return h;
  }

  function regionNoticeHtml() {
    return (
      '<div class="bp-region-notice" id="bpRegionNotice" hidden>' +
        '<p class="bp-region-msg" role="alert">' + esc(REGION_MSG) + '</p>' +
        '<a class="bp-region-btn" id="bpRegionWaitBtn" href="' + KAKAO_CHAT_URL + '">권역 확대 알림 신청하기 ›</a>' +
        '<p class="bp-region-copy" id="bpRegionCopied" hidden>신청 양식을 복사했어요. 카톡 채팅에 붙여넣어 보내 주세요.</p>' +
      '</div>'
    );
  }

  function step2Html() {
    var dOpts = DELIVERY_TYPES.map(function (d) {
      return '<button type="button" class="bp-chip" data-bp-delivery="' + esc(d) + '" aria-pressed="' + (state.deliveryType === d ? "true" : "false") + '">' + esc(d) + '</button>';
    }).join("");
    return (
      '<h3 class="bp-h">배송지와 지역을 알려 주세요</h3>' +
      '<div class="bp-step-err bp-err" id="bpStepErr" role="alert" hidden></div>' +
      '<div class="bp-field">' +
        '<span class="bp-label" id="bpDeliveryLabel">배송지 유형 <em class="req">필수</em></span>' +
        '<div class="bp-chips" role="group" aria-labelledby="bpDeliveryLabel">' + dOpts + '</div>' +
      '</div>' +
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpAddress">배송지 주소 <em class="req">필수</em></label>' +
        '<div class="bp-addr-row">' +
          '<input class="bp-input" id="bpAddress" type="text" maxlength="200" autocomplete="off" value="' + esc(state.address) + '" aria-describedby="bpRegionStatus bpRegionNotice">' +
          '<button type="button" class="bp-addr-btn" id="bpAddrSearch" aria-label="주소 검색">주소 검색</button>' +
        '</div>' +
        '<div class="bp-region-status" id="bpRegionStatus" aria-live="polite"></div>' +
        regionNoticeHtml() +
      '</div>' +
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpAddressDetail">상세 주소 <em>선택</em></label>' +
        '<input class="bp-input" id="bpAddressDetail" type="text" maxlength="200" autocomplete="off" placeholder="예: 본관 2층 행정실, 101동 202호" value="' + esc(state.addressDetail) + '">' +
      '</div>' +
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpEntrance">공동현관 / 출입방법 <em>선택</em></label>' +
        '<input class="bp-input" id="bpEntrance" type="text" maxlength="200" autocomplete="off" placeholder="예: 공동현관 비번 1234# (학교는 생략)" value="' + esc(state.entrance) + '">' +
        '<p class="bp-help">자택 배송 시 공동현관 비번, 군부대는 위병소 안내를 적어 주세요. 입력하신 출입 정보는 배송 후 파기합니다.</p>' +
      '</div>'
    );
  }

  function isLinkMode() {
    return state.type === "②" || !!(state.cfg && state.cfg.page === "link-order");
  }

  /* ---------------- ② 링크 주문 전용: 상품 진행 방식(택1) ---------------- */
  function progressModeOf(v) {
    for (var i = 0; i < PROGRESS_MODES.length; i++) {
      if (PROGRESS_MODES[i].value === v) return PROGRESS_MODES[i];
    }
    return PROGRESS_MODES[0];
  }
  function progressModeLabel(v) { return progressModeOf(v).label; }
  /* payload.request 첫 줄에 들어가는 표시 — ②에서만 반환, ①·③은 빈 문자열 */
  function progressModeLine() {
    if (!isLinkMode()) return "";
    return "[상품 진행 방식] " + progressModeLabel(state.progressMode);
  }
  function progressModeHtml() {
    if (!isLinkMode()) return "";
    var cur = progressModeOf(state.progressMode).value;
    var opts = PROGRESS_MODES.map(function (m) {
      var on = m.value === cur;
      return (
        '<label class="bp-mode' + (on ? " is-on" : "") + '">' +
          '<input type="radio" name="bpProgressMode" value="' + esc(m.value) + '" data-bp-mode="' + esc(m.value) + '"' + (on ? " checked" : "") + '>' +
          '<span class="bp-mode-body">' +
            '<span class="bp-mode-title">' + esc(m.title) + '</span>' +
            '<span class="bp-mode-desc">' + esc(m.desc) + '</span>' +
          '</span>' +
        '</label>'
      );
    }).join("");
    return (
      '<div class="bp-field" id="bpProgressModeField">' +
        '<span class="bp-label" id="bpProgressModeLabel">상품 진행 방식 <em>택1</em></span>' +
        '<div class="bp-modes" role="radiogroup" aria-labelledby="bpProgressModeLabel">' + opts + '</div>' +
      '</div>'
    );
  }
  function syncModeCards() {
    if (!root) return;
    var cards = root.querySelectorAll(".bp-mode");
    for (var i = 0; i < cards.length; i++) {
      var inp = cards[i].querySelector("input[data-bp-mode]");
      cards[i].classList.toggle("is-on", !!(inp && inp.checked));
    }
  }

  function todayKst() {
    try {
      var s = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    } catch (e) {}
    var d = new Date(Date.now() + 9 * 3600 * 1000);
    return d.getUTCFullYear() + "-" + ("0" + (d.getUTCMonth() + 1)).slice(-2) + "-" + ("0" + d.getUTCDate()).slice(-2);
  }

  var TIME_OPTIONS = ["상관없음", "오전 (09~12시)", "오후 (13~17시)", "협의 필요"];

  function step3Html() {
    var pOpts = PAY_OPTIONS.map(function (p) {
      return '<button type="button" class="bp-chip" data-bp-payment="' + esc(p.value) + '" aria-pressed="' + (state.payment === p.value ? "true" : "false") + '">' + esc(p.label) + '</button>';
    }).join("");
    var tOpts = TIME_OPTIONS.map(function (v) {
      return '<button type="button" class="bp-chip" data-bp-time="' + esc(v) + '" aria-pressed="' + (state.deliveryTime === v ? "true" : "false") + '">' + esc(v) + '</button>';
    }).join("");
    var dateBlock = isLinkMode() ? "" : (
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpDeliveryDate">희망 납품일 <em>선택</em></label>' +
        '<input class="bp-input bp-date" id="bpDeliveryDate" type="date" min="' + todayKst() + '" value="' + esc(state.deliveryDate) + '">' +
      '</div>' +
      '<div class="bp-field">' +
        '<span class="bp-label" id="bpDeliveryTimeLabel">희망 시간대 <em>선택</em></span>' +
        '<div class="bp-chips" role="group" aria-labelledby="bpDeliveryTimeLabel">' + tOpts + '</div>' +
      '</div>'
    );
    var budgetText = "";
    try { budgetText = state.cfg && state.cfg.getBudgetText ? String(state.cfg.getBudgetText() || "") : ""; } catch (e) { budgetText = ""; }
    return (
      '<h3 class="bp-h">연락처와 결제 방식을 알려 주세요</h3>' +
      '<div class="bp-step-err bp-err" id="bpStepErr" role="alert" hidden></div>' +
      (budgetText ? '<p class="bp-sum">합계·예산 · ' + esc(budgetText) + '</p>' : '') +
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpSchool">학교·기관·군부대명 <em class="req">필수</em></label>' +
        '<input class="bp-input" id="bpSchool" type="text" maxlength="100" autocomplete="organization" placeholder="학교·기관·군부대명을 입력해 주세요" value="' + esc(state.school) + '">' +
      '</div>' +
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpManager">담당자 (성함·부서) <em class="req">필수</em></label>' +
        '<input class="bp-input" id="bpManager" type="text" maxlength="60" autocomplete="name" placeholder="예: 홍길동 / 행정실" value="' + esc(state.manager) + '">' +
      '</div>' +
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpContact">연락처 <em class="req">필수</em></label>' +
        '<input class="bp-input" id="bpContact" type="tel" inputmode="tel" maxlength="40" autocomplete="tel" placeholder="예: 010-0000-0000 (행정실 가능)" value="' + esc(state.contact) + '">' +
      '</div>' +
      '<div class="bp-field">' +
        '<span class="bp-label" id="bpPayLabel">결제 방식 <em class="req">필수</em></span>' +
        '<div class="bp-chips bp-col" role="group" aria-labelledby="bpPayLabel">' + pOpts + '</div>' +
      '</div>' +
      dateBlock +
      '<div class="bp-field">' +
        '<label class="bp-label" for="bpRequest">요청사항 <em>선택</em></label>' +
        '<textarea class="bp-textarea" id="bpRequest" rows="2" maxlength="1000" placeholder="예: 포장 방식, 기타 전달사항">' + esc(state.request) + '</textarea>' +
      '</div>' +
      '<div class="bp-field">' +
        '<label class="bp-sticker-toggle" for="bpStickerOn">' +
          '<input type="checkbox" id="bpStickerOn"' + (state.sticker ? " checked" : "") + '>' +
          '<span><b>스티커 제작 요청 <em>선택</em></b>' +
          '<span class="bp-sticker-help">30세트 이상 또는 10만 원 이상 무료 제작·부착 (최대 4행)</span></span>' +
        '</label>' +
        '<div class="bp-sticker-box" id="bpStickerBox"' + (state.sticker ? "" : " hidden") + '>' +
          stickerRowHtml(0, "예) 학교명 또는 기관명") +
          stickerRowHtml(1, "예) 2027학년도 졸업축하") +
          stickerRowHtml(2, "예) 건강하고 행복하게 자라렴") +
          stickerRowHtml(3, "예) 알파종합 응원") +
        '</div>' +
      '</div>'
    );
  }

  function stickerRowHtml(i, ph) {
    var n = i + 1;
    return (
      '<div class="bp-sticker-row">' +
        '<span class="bp-sticker-no" aria-hidden="true">' + n + '행</span>' +
        '<input class="bp-input" id="bpSticker' + n + '" type="text" maxlength="40" autocomplete="off" aria-label="스티커 문구 ' + n + '행" placeholder="' + esc(ph) + '" value="' + esc(state.stickerLines[i] || "") + '">' +
      '</div>'
    );
  }

  /* 희망 납품일·시간대 + 요청사항 + 스티커 문구 합치기 */
  function composeRequest() {
    var parts = [];
    if (!isLinkMode()) {
      var dd = String(state.deliveryDate || "").trim();
      var dt = String(state.deliveryTime || "").trim();
      if (dd) parts.push("[희망 납품일] " + dd + (dt ? " (" + dt.replace(/\s*\(([^)]*)\)/, " $1") + ")" : ""));
      else if (dt) parts.push("[희망 시간대] " + dt);
    } else {
      var pmLine = progressModeLine();
      if (pmLine) parts.push(pmLine);
    }
    var base = String(state.request || "").trim();
    if (base) parts.push(base);
    if (state.sticker) {
      var lines = [];
      for (var i = 0; i < 4; i++) {
        var v = String(state.stickerLines[i] || "").trim();
        if (v) lines.push((i + 1) + "행: " + v);
      }
      if (lines.length) parts.push("[스티커 문구]\n" + lines.join("\n"));
    }
    return parts.join("\n");
  }

  /* 배송지 주소 + 상세 주소 합치기 (둘 다 있으면 공백 1칸) */
  function composeAddress() {
    var base = String(state.address || "").trim();
    var det = String(state.addressDetail || "").trim();
    if (base && det) return base + " " + det;
    return base || det;
  }

  function reviewDlHtml() {
    var rows = [];
    rows.push(["유형", state.type]);
    rows.push(["학교·기관·군부대명", state.school]);
    rows.push(["담당자", state.manager]);
    rows.push(["연락처", state.contact]);
    rows.push(["지역", state.region]);
    rows.push(["배송지 유형", state.deliveryType || "-"]);
    rows.push(["배송지 주소", composeAddress() || "-"]);
    if ((state.entrance || "").trim()) rows.push(["출입방법", state.entrance]);
    rows.push(["결제 방식", paymentLabel(state.payment) || "-"]);
    if (isLinkMode()) rows.push(["상품 진행 방식", progressModeLabel(state.progressMode)]);
    var names = [];
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      var bits = [it.name || it.alias || ("상품 #" + (i + 1))];
      var qx = itemQtyText(it);
      if (qx) bits.push(qx);
      var ox = itemOptionText(it);
      if (ox) bits.push(ox);
      names.push(bits.join(" · "));
    }
    rows.push(["상품", names.length ? names.join(", ") : (state.extras.length ? "구성 메모 " + state.extras.length + "건" : "-")]);
    var pCnt = 0;
    for (var pi = 0; pi < state.items.length; pi++) {
      if (/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(String(state.items[pi].photo || ""))) pCnt++;
    }
    if (pCnt) rows.push(["사진", pCnt + "장 (검수용)"]);
    var reqText = composeRequest();
    if (isLinkMode()) {
      var pmL = progressModeLine();
      if (pmL && reqText.indexOf(pmL) === 0) reqText = reqText.slice(pmL.length).replace(/^\n+/, "");
    }
    if (reqText) rows.push(["요청사항", reqText]);
    var h = '<dl>';
    for (var r = 0; r < rows.length; r++) h += '<dt>' + esc(rows[r][0]) + '</dt><dd>' + esc(rows[r][1]) + '</dd>';
    return h + "</dl>";
  }

  function step4Html() {
    return (
      '<h3 class="bp-h">내용을 확인하고 접수해 주세요</h3>' +
      '<div class="bp-step-err bp-err" id="bpStepErr" role="alert" hidden></div>' +
      '<div class="bp-review" id="bpReview">' + reviewDlHtml() + '</div>' +
      '<label class="bp-consent" for="bpConsent">' +
        '<input type="checkbox" id="bpConsent"' + (state.consent ? " checked" : "") + '>' +
        '<span><b>개인정보 수집·이용 동의 (필수)</b>접수 확인·안내를 위해 학교·기관명, 담당자, 연락처, 배송지, 출입 정보를 수집하며, 납품 완료 후 파기합니다.' +
        '<br>· 사진 (선택 · 검수용) — 첨부하신 사진은 담당자에게만 전달되며, 납품 완료 후 삭제합니다.</span>' +
      '</label>' +
      '<p class="bp-note">접수 후 담당자가 내용을 확인해 안내드립니다.</p>'
    );
  }

  function successHtml() {
    var s = state.success || {};
    var rows = [];
    if (s.row) rows.push(["접수번호", "#" + s.row]);
    if (s.receivedAt) rows.push(["접수일시", s.receivedAt]);
    rows.push(["유형", state.type]);
    if (isLinkMode()) rows.push(["상품 진행 방식", progressModeLabel(state.progressMode)]);
    rows.push(["학교·기관·군부대명", state.school]);
    rows.push(["지역", state.region]);
    rows.push(["상품", state.items.length ? state.items.length + "건" : "구성 메모"]);
    var dl = '<dl>';
    for (var i = 0; i < rows.length; i++) dl += '<dt>' + esc(rows[i][0]) + '</dt><dd>' + esc(rows[i][1]) + '</dd>';
    dl += '</dl>';
    return (
      '<div class="bp-success" id="bpSuccess">' +
        '<div class="bp-check" aria-hidden="true">✓</div>' +
        '<h3>접수가 완료되었습니다</h3>' +
        '<p class="bp-success-lead">담당자가 확인 후 안내드립니다.<br>접수 내용은 입력하신 연락처로 확인해 드립니다.</p>' +
        '<div class="bp-review">' + dl + '</div>' +
        '<p class="bp-note">문의 · 카카오톡 채널 ‘알파종합’ 또는 010-8414-7502</p>' +
      '</div>'
    );
  }

  function footHtml() {
    if (state.success) {
      return '<button type="button" class="bp-btn bp-btn-primary" data-bp-action="close">닫기</button>';
    }
    var prev = state.step > 1 ? '<button type="button" class="bp-btn bp-btn-ghost" data-bp-action="prev">← 이전</button>' : '';
    var nextLabel = state.step < 4 ? "다음 →" : (state.submitting ? "접수 중…" : "접수하기");
    return prev + '<button type="button" class="bp-btn bp-btn-primary" data-bp-action="next" id="bpNextBtn"' + (state.submitting ? " disabled" : "") + '>' + nextLabel + '</button>';
  }

  function render() {
    if (!root) return;
    var body = $("bpBody"), foot = $("bpFoot");
    if (state.success) {
      body.innerHTML = successHtml();
      foot.innerHTML = footHtml();
      body.scrollTop = 0;
      updateChrome();
      return;
    }
    if (state.step === 1) body.innerHTML = step1Html();
    else if (state.step === 2) body.innerHTML = step2Html();
    else if (state.step === 3) body.innerHTML = step3Html();
    else body.innerHTML = step4Html();
    foot.innerHTML = footHtml();
    body.scrollTop = 0;
    if (state.step === 2) syncRegionNotice();
    updateChrome();
  }

  function syncRegionNotice() {
    var notice = $("bpRegionNotice");
    var status = $("bpRegionStatus");
    var other = state.region === REGION_OTHER;
    if (notice) notice.hidden = !other;
    if (!status) return;
    if (ALLOWED_REGIONS.indexOf(state.region) >= 0) {
      status.hidden = false;
      status.className = "bp-region-status is-ok";
      status.innerHTML = '<span class="bp-region-badge">✓ 직배송 가능 지역 (' + esc(state.region) + ')</span>';
    } else if (other) {
      status.hidden = true;
      status.className = "bp-region-status";
      status.innerHTML = "";
    } else {
      status.hidden = false;
      status.className = "bp-region-status is-ask";
      status.innerHTML = '<span class="bp-region-ask">[주소 검색]으로 정확한 도로명 주소를 입력해 주세요.</span>';
    }
  }

  function showErr(msg) {
    var el = $("bpStepErr");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function showToast(msg) {
    if (!root) return;
    var el = $("bpToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "bpToast";
      el.className = "bp-toast";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      root.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(bpToastTimer);
    bpToastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }

  /* ============================================================
   * 주소 검색 (다음/카카오 우편번호 서비스 · 버튼 클릭 시 동적 로드)
   * ============================================================ */
  function loadPostcode(cb) {
    if (window.daum && window.daum.Postcode) { cb(true); return; }
    if (!postcodePromise) {
      postcodePromise = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = POSTCODE_URL;
        s.async = true;
        s.onload = function () {
          if (window.daum && window.daum.Postcode) resolve(true);
          else reject(new Error("no Postcode"));
        };
        s.onerror = function () { reject(new Error("load failed")); };
        document.head.appendChild(s);
      });
    }
    postcodePromise.then(function () { cb(true); }, function () { postcodePromise = null; cb(false); });
  }

  function detectRegion(data, addr) {
    var hay = [data.sido, data.sigungu, data.address, data.jibunAddress, addr].join(" ");
    for (var i = 0; i < ALLOWED_REGIONS.length; i++) {
      if (hay.indexOf(ALLOWED_REGIONS[i]) >= 0) return ALLOWED_REGIONS[i];
    }
    return "";
  }
  /* 수동 입력 주소에서 4개 시 이름으로 자동 판별 */
  function regionFromAddressText(addr) {
    var s = String(addr || "");
    for (var i = 0; i < ALLOWED_REGIONS.length; i++) {
      if (s.indexOf(ALLOWED_REGIONS[i]) >= 0) return ALLOWED_REGIONS[i];
    }
    return "";
  }

  function applySearchedAddress(data) {
    data = data || {};
    var base = String(data.roadAddress || data.jibunAddress || data.address || "").trim();
    if (!base) return;
    var bname = String(data.buildingName || "").trim();
    if (bname && base.indexOf(bname) < 0) base += " (" + bname + ")";
    var addr = $("bpAddress");
    if (addr) { addr.value = base; addr.classList.remove("is-invalid"); }
    state.address = base;
    state.postcodeAddr = base;
    if (bname && !(state.school || "").trim() && state.deliveryType !== "자택") state.school = bname;

    var hit = detectRegion(data, base);
    state.region = hit || REGION_OTHER;
    syncRegionNotice();
    showErr("");
    updateChrome();

    // 주소 검색 직후 상세 주소 입력란으로 포커스 → 모바일 키보드로 이어서 입력
    var det = $("bpAddressDetail");
    if (det) { try { det.focus({ preventScroll: false }); } catch (e2) { try { det.focus(); } catch (e3) {} } }
    if (!hit) {
      var notice = $("bpRegionNotice");
      if (notice && notice.scrollIntoView) { try { notice.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (e1) {} }
    }
  }

  /* 주소 검색 레이어 열기 — Android 뒤로가기(popstate)로 닫을 수 있게 히스토리 1건 추가 */
  function openPostcodeLayer() {
    var layer = $("bpPostcodeLayer");
    if (!layer) return;
    if (layer.hidden && !pcHistPushed) {
      try { window.history.pushState({ bpPostcode: true }, ""); pcHistPushed = true; } catch (e) { pcHistPushed = false; }
    }
    layer.hidden = false;
  }
  function hidePostcodeLayerOnly() {
    var layer = $("bpPostcodeLayer");
    if (layer) layer.hidden = true;
    var box = $("bpPostcodeBox");
    if (box) box.innerHTML = "";
  }
  /* 주소 검색 레이어 닫기
     · fromPopBase = true : Android 뒤로가기(popstate)로 이미 히스토리가 빠진 상태 → 레이어만 닫고 2/4 유지
     · 버튼/주소 선택으로 닫을 때 : pushState 해 둔 엔트리가 있으면 history.back() 으로 정리(1회만) */
  function closePostcodeLayer(fromPopBase) {
    var layer = $("bpPostcodeLayer");
    var wasOpen = !!(layer && !layer.hidden);
    hidePostcodeLayerOnly();
    var pushed = pcHistPushed;
    pcHistPushed = false;
    var inState = false;
    try { inState = !!(window.history.state && window.history.state.bpPostcode); } catch (e) { inState = false; }
    if (!fromPopBase && wasOpen && (pushed || inState) && !pcBackCleaning) {
      pcBackCleaning = true;
      try { window.history.back(); } catch (e2) { pcBackCleaning = false; }
    }
  }

  function searchAddress() {
    var btn = $("bpAddrSearch");
    if (btn) btn.disabled = true;
    loadPostcode(function (ok) {
      if (btn) btn.disabled = false;
      if (!ok || !window.daum || !window.daum.Postcode) { showToast(ADDR_FAIL_MSG); return; }
      var layer = $("bpPostcodeLayer"), box = $("bpPostcodeBox");
      var opts = {
        width: "100%",
        height: "100%",
        oncomplete: function (data) { closePostcodeLayer(); applySearchedAddress(data); },
        onclose: function () { closePostcodeLayer(); }
      };
      try {
        var pc = new window.daum.Postcode(opts);
        if (layer && box && typeof pc.embed === "function") {
          // 모바일·카톡 인앱: 팝업 차단 없이 현재 화면 안에서 열기
          box.innerHTML = "";
          openPostcodeLayer();
          pc.embed(box);
        } else {
          pc.open();
        }
      } catch (e) {
        try { new window.daum.Postcode(opts).open(); }
        catch (e2) { closePostcodeLayer(); showToast(ADDR_FAIL_MSG); }
      }
    });
  }

  /* ============================================================
   * 입력 동기화 · 진행률 실시간 갱신
   * ============================================================ */
  function onFieldChange(e) {
    if (!state.open || !e.target) return;
    var t = e.target;
    // 1/4 상품 카드 인라인 편집 (수량 · 단위 · 옵션) — 즉시 state.items[i] · qtyText 갱신
    var qIn = t.closest ? t.closest("[data-bp-qty]") : null;
    if (qIn) {
      var qi = parseInt(qIn.getAttribute("data-bp-qty"), 10);
      var qit = state.items[qi];
      if (qit) {
        qit.qty = normalizeQtyNum(qIn.value);
        qit.qtyText = itemQtyText(qit);
        refreshItemCard(qi);
        if (e.type === "change" && document.activeElement !== qIn) qIn.value = qit.qty || "";
      }
      return;
    }
    var uSel = t.closest ? t.closest("[data-bp-unit]") : null;
    if (uSel) {
      var ui = parseInt(uSel.getAttribute("data-bp-unit"), 10);
      var uit = state.items[ui];
      if (uit) {
        var uv = String(uSel.value || "");
        uit.unit = QTY_UNITS.indexOf(uv) >= 0 ? uv : "개";
        uit.qtyText = itemQtyText(uit);
        refreshItemCard(ui);
      }
      return;
    }
    var oIn = t.closest ? t.closest("[data-bp-option]") : null;
    if (oIn) {
      var oi = parseInt(oIn.getAttribute("data-bp-option"), 10);
      var oit = state.items[oi];
      if (oit) {
        oit.option = String(oIn.value || "").slice(0, 60);
        refreshItemCard(oi);
      }
      return;
    }
    var modeIn = t.closest ? t.closest("input[data-bp-mode]") : null;
    if (modeIn) {
      if (modeIn.checked) {
        state.progressMode = progressModeOf(modeIn.value).value;
        syncModeCards();
      }
      return;
    }
    if (t.id === "bpAddress") {
      state.address = t.value;
      t.classList.remove("is-invalid");
      var hitCity = regionFromAddressText(state.address);
      if (hitCity) state.region = hitCity;
      else if (!(state.region === REGION_OTHER && state.postcodeAddr && state.address === state.postcodeAddr)) state.region = "";
      syncRegionNotice();
    }
    else if (t.id === "bpAddressDetail") { state.addressDetail = t.value; }
    else if (t.id === "bpEntrance") { state.entrance = t.value; }
    else if (t.id === "bpSchool") { state.school = t.value; t.classList.remove("is-invalid"); }
    else if (t.id === "bpManager") { state.manager = t.value; t.classList.remove("is-invalid"); }
    else if (t.id === "bpContact") { state.contact = t.value; t.classList.remove("is-invalid"); }
    else if (t.id === "bpRequest") { state.request = t.value; }
    else if (t.id === "bpDeliveryDate") { state.deliveryDate = t.value; }
    else if (t.id === "bpStickerOn") {
      state.sticker = !!t.checked;
      var sbox = $("bpStickerBox");
      if (sbox) sbox.hidden = !state.sticker;
      if (state.sticker) { var s1 = $("bpSticker1"); if (s1) { try { s1.focus({ preventScroll: false }); } catch (e4) {} } }
    }
    else if (/^bpSticker([1-4])$/.test(t.id)) { state.stickerLines[parseInt(t.id.slice(9), 10) - 1] = t.value; }
    else if (t.id === "bpConsent") { state.consent = !!t.checked; showErr(""); }
    else return;
    updateChrome();
  }

  function onClick(e) {
    if (!state.open || !e.target || !e.target.closest) return;
    var t = e.target;
    if (t.closest("#bpClose")) { if (!state.submitting) close(); return; }
    if (t.closest("#bpPostcodeClose")) { closePostcodeLayer(); return; }
    if (t.closest("#bpAddrSearch")) { searchAddress(); return; }
    // 1/4 상품 카드 수량 − / + 버튼
    var stepBtn = t.closest("[data-bp-qty-step]");
    if (stepBtn) {
      var si = parseInt(stepBtn.getAttribute("data-bp-item-idx"), 10);
      var sv = parseInt(stepBtn.getAttribute("data-bp-qty-step"), 10);
      var sit = state.items[si];
      if (sit && (sv === 1 || sv === -1)) {
        var curN = parseInt(sit.qty || "0", 10) || 0;
        var nextN = curN + sv;
        if (nextN < 1) nextN = curN > 0 ? 1 : 0;
        if (nextN > 99999) nextN = 99999;
        sit.qty = nextN > 0 ? String(nextN) : "";
        sit.qtyText = itemQtyText(sit);
        refreshItemCard(si);
        var qEl2 = root.querySelector('[data-bp-qty="' + si + '"]');
        if (qEl2) qEl2.value = sit.qty;
      }
      return;
    }
    var del = t.closest("[data-bp-delivery]");
    if (del) {
      state.deliveryType = del.getAttribute("data-bp-delivery");
      var ds = root.querySelectorAll("[data-bp-delivery]");
      for (var i = 0; i < ds.length; i++) ds[i].setAttribute("aria-pressed", ds[i] === del ? "true" : "false");
      showErr("");
      updateChrome();
      return;
    }
    var pay = t.closest("[data-bp-payment]");
    if (pay) {
      state.payment = pay.getAttribute("data-bp-payment");
      var ps = root.querySelectorAll("[data-bp-payment]");
      for (var j = 0; j < ps.length; j++) ps[j].setAttribute("aria-pressed", ps[j] === pay ? "true" : "false");
      showErr("");
      updateChrome();
      return;
    }
    var tm = t.closest("[data-bp-time]");
    if (tm) {
      var tv = tm.getAttribute("data-bp-time");
      state.deliveryTime = state.deliveryTime === tv ? "" : tv;
      var ts = root.querySelectorAll("[data-bp-time]");
      for (var j2 = 0; j2 < ts.length; j2++) ts[j2].setAttribute("aria-pressed", ts[j2].getAttribute("data-bp-time") === state.deliveryTime ? "true" : "false");
      return;
    }
    var waitBtn = t.closest("#bpRegionWaitBtn");
    if (waitBtn) {
      copySync(REGION_WAIT_TEXT);
      var cp = $("bpRegionCopied");
      if (cp) cp.hidden = false;
      return; // 이동은 <a href> 기본 동작 그대로
    }
    var act = t.closest("[data-bp-action]");
    if (!act) return;
    var a = act.getAttribute("data-bp-action");
    if (a === "close") { close(); return; }
    if (a === "prev") { if (state.submitting) return; state.step = Math.max(1, state.step - 1); state.step === 1; render(); return; }
    if (a === "next") {
      if (state.submitting) return;
      if (state.step < 4) {
        if (validateStep(state.step)) { state.step = state.step + 1; render(); }
      } else {
        if (validateStep(4)) submit();
      }
    }
  }

  function markInvalid(id) {
    var el = $(id);
    if (el) { el.classList.add("is-invalid"); try { el.focus({ preventScroll: false }); } catch (e) { try { el.focus(); } catch (e2) {} } }
  }

  function validateStep(step) {
    showErr("");
    if (step === 1) {
      if (!state.items.length && !state.extras.length) { showErr("접수할 상품이 없습니다."); return false; }
      return true;
    }
    if (step === 2) {
      if (!state.deliveryType) { showErr("배송지 유형을 선택해 주세요."); return false; }
      if (!(state.address || "").trim()) { showErr("배송지 주소를 입력해 주세요."); markInvalid("bpAddress"); return false; }
      // 지역은 주소에서 자동 판별 (수동 입력에 4개 시 이름이 있으면 여기서도 한 번 더 반영)
      var autoCity = regionFromAddressText(state.address);
      if (autoCity) state.region = autoCity;
      if (ALLOWED_REGIONS.indexOf(state.region) < 0) {
        syncRegionNotice();
        if (state.region === REGION_OTHER) return false;   // 그 외 지역 — 안내 박스 + 권역 확대 알림 신청 버튼 표시
        showErr("[주소 검색]으로 정확한 도로명 주소를 입력해 주세요.");
        syncRegionNotice();
        markInvalid("bpAddress");
        return false;
      }
      // 수동 입력 폴백 — 학교·기관 배송이고 학교명이 비어 있으면 주소가 학교·기관명처럼 보일 때 자동 복사
      if (!(state.school || "").trim() && state.deliveryType === "학교·기관·군부대") {
        var a = (state.address || "").trim();
        if (a && a.length <= 25 && !/[0-9]/.test(a) && /(초|중|고|유치원|대학|청|센터|기관)/.test(a)) state.school = a;
      }
      return true;
    }
    if (step === 3) {
      if (!(state.school || "").trim()) { showErr("학교·기관·군부대명을 입력해 주세요."); markInvalid("bpSchool"); return false; }
      if (!(state.manager || "").trim()) { showErr("담당자를 입력해 주세요."); markInvalid("bpManager"); return false; }
      if (!(state.contact || "").trim()) { showErr("연락처를 입력해 주세요."); markInvalid("bpContact"); return false; }
      if (!state.payment) { showErr("결제 방식을 선택해 주세요."); return false; }
      return true;
    }
    if (step === 4) {
      if (!state.consent) { showErr("개인정보 수집·이용 동의에 체크해 주세요."); return false; }
      return true;
    }
    return false;
  }

  /* ============================================================
   * payload 만들기 · 전송
   * ============================================================ */
  var MAX_PHOTOS_PAYLOAD = 5;
  function parseDataPhoto(v) {
    var m = /^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i.exec(String(v || ""));
    if (!m) return null;
    var mime = m[1].toLowerCase();
    if (mime === "image/jpg") mime = "image/jpeg";
    var b64 = m[2].replace(/\s+/g, "");
    var pad = b64.slice(-2) === "==" ? 2 : (b64.slice(-1) === "=" ? 1 : 0);
    var bytes = Math.floor(b64.length * 3 / 4) - pad;
    if (bytes <= 0 || bytes > 1024 * 1024) return null;   // 서버 장당 1MB 상한과 동일
    return { mimeType: mime, dataBase64: b64 };
  }
  function collectPhotos(items) {
    var out = [];
    for (var i = 0; i < items.length && out.length < MAX_PHOTOS_PAYLOAD; i++) {
      var it = items[i] || {};
      var p = parseDataPhoto(it.photo);
      if (!p) continue;
      var nm = String(it.name || "").trim() || String(it.alias || "").trim() || ("상품 #" + (i + 1));
      out.push({
        name: "photo_" + (out.length + 1) + "." + (p.mimeType === "image/png" ? "png" : (p.mimeType === "image/webp" ? "webp" : "jpg")),
        itemName: nm,
        mimeType: p.mimeType,
        dataBase64: p.dataBase64
      });
    }
    return out;
  }

  function buildPayload() {
    var items = [];
    var urls = [];
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      var u = String(it.originalUrl || "").trim();
      if (u && urls.indexOf(u) < 0) urls.push(u);
      items.push({
        name: String(it.name || ""),
        alias: String(it.alias || ""),
        qty: itemQtyText(it),
        unit: String(it.unit || "개"),
        option: itemOptionText(it),
        originalUrl: u
      });
    }
    var lines = [];
    for (var k = 0; k < state.items.length; k++) {
      var x = state.items[k];
      var nm = String(x.name || "").trim() || String(x.alias || "").trim() || ("상품 #" + (k + 1));
      var parts = [nm];
      if (x.alias && String(x.alias).trim() && String(x.alias).trim() !== nm) parts.push("별칭 " + x.alias);
      var xq = itemQtyText(x);
      if (xq) parts.push(xq);
      var xo = itemOptionText(x);
      if (xo) parts.push(xo);
      lines.push((k + 1) + ") " + parts.join(" · "));
    }
    for (var e = 0; e < state.extras.length; e++) {
      if (state.extras[e] && state.extras[e].value) lines.push("· " + state.extras[e].label + ": " + state.extras[e].value);
    }
    var qtys = [];
    for (var q = 0; q < state.items.length; q++) {
      var qq = itemQtyText(state.items[q]);
      if (qq) qtys.push((q + 1) + ") " + qq);
    }
    var packageInfo = [];
    for (var p = 0; p < state.extras.length; p++) {
      if (state.extras[p] && state.extras[p].value) packageInfo.push(state.extras[p].label + ": " + state.extras[p].value);
    }
    var budgetText = "";
    try { budgetText = state.cfg && state.cfg.getBudgetText ? String(state.cfg.getBudgetText() || "") : ""; } catch (e2) { budgetText = ""; }
    return {
      type: state.type,
      page: (state.cfg && state.cfg.page) || "",
      submittedAt: new Date().toISOString(),
      school: String(state.school || "").trim(),
      manager: String(state.manager || "").trim(),
      contact: String(state.contact || "").trim(),
      region: state.region,
      deliveryType: state.deliveryType,
      address: composeAddress(),
      entrance: String(state.entrance || "").trim(),
      items: items,
      itemsSummary: lines.join("\n"),
      quantity: qtys.join(" · "),
      payment: state.payment,
      budget: budgetText,
      request: composeRequest(),
      packageInfo: packageInfo.join(" · "),
      originalUrl: urls,
      photos: collectPhotos(state.items),   // ← 추가 (최대 5장 · 선택)
      consent: state.consent === true
    };
  }

  function submit() {
    if (state.submitting) return;
    // 전송 직전 2차 검증 — 원본 링크 도메인 / 지역
    var payload = buildPayload();
    for (var i = 0; i < payload.originalUrl.length; i++) {
      if (!isAllowedProductUrl(payload.originalUrl[i])) {
        state.step = 1; render(); showErr(DOMAIN_MSG); return;
      }
    }
    if (ALLOWED_REGIONS.indexOf(payload.region) < 0) { state.step = 2; render(); syncRegionNotice(); if (payload.region !== REGION_OTHER) showErr("[주소 검색]으로 정확한 도로명 주소를 입력해 주세요."); return; }

    state.submitting = true;
    state.error = "";
    var foot = $("bpFoot");
    if (foot) foot.innerHTML = footHtml();
    var nextBtn = $("bpNextBtn");
    if (nextBtn) nextBtn.disabled = true;

    fetch(APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.text();
    }).then(function (txt) {
      var data = null;
      try { data = JSON.parse(txt); } catch (e0) { data = null; }
      if (data && data.result === "success") {
        state.success = data;
        state.submitting = false;
        render();
        return;
      }
      state.submitting = false;
      var msg = (data && data.message) || "접수 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.";
      if (data && data.code === "REGION_NOT_ALLOWED") {
        state.step = 2; render(); syncRegionNotice(); return;
      }
      if (data && data.code === "DOMAIN_NOT_ALLOWED") {
        state.step = 1; render(); showErr(msg); return;
      }
      if (foot) foot.innerHTML = footHtml();
      showErr(msg);
    }).catch(function () {
      state.submitting = false;
      var foot2 = $("bpFoot");
      if (foot2) foot2.innerHTML = footHtml();
      showErr("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
    });
  }

  /* ============================================================
   * 열기 · 닫기
   * ============================================================ */
  function normalizeItem(it, i) {
    it = it || {};
    var pu = parseItemQty(it.qty, it.unit);
    return {
      name: String(it.name || ""),
      alias: String(it.alias || ""),
      qty: pu.qty,
      unit: pu.unit,
      qtyText: pu.qty ? (pu.qty + " " + pu.unit) : "",
      option: String(it.option || it.note || ""),
      originalUrl: String(it.originalUrl || it.url || "").trim(),
      photo: String(it.photo || "")
    };
  }

  function open(cfg) {
    if (!APPS_SCRIPT_URL) return false;
    ensureDom();
    cfg = cfg || {};
    var items = (typeof cfg.getItems === "function" ? cfg.getItems() : cfg.items) || [];
    var extras = (typeof cfg.getExtras === "function" ? cfg.getExtras() : cfg.extras) || [];

    state.open = true;
    state.step = 1;
    state.cfg = cfg;
    state.items = [];
    for (var i = 0; i < items.length; i++) {
      var it = normalizeItem(items[i], i);
      if (it.name || it.alias || it.qty || it.option || it.originalUrl || it.photo) state.items.push(it);
      // (qty 는 숫자만 보관하고 표시용 qtyText 로 합산 — 상품 카드에서 비어 있으면 “수량 미입력”)
    }
    state.extras = [];
    for (var e = 0; e < extras.length; e++) {
      if (extras[e] && extras[e].value) state.extras.push({ label: String(extras[e].label || ""), value: String(extras[e].value) });
    }
    // 열기 직전 2차 도메인 검증 (허용 도메인 외 링크가 있으면 열지 않고 안내)
    for (var u = 0; u < state.items.length; u++) {
      if (state.items[u].originalUrl && !isAllowedProductUrl(state.items[u].originalUrl)) {
        state.open = false;
        if (typeof cfg.onError === "function") cfg.onError(DOMAIN_MSG);
        return true;
      }
    }
    state.type = String(cfg.type || "");
    state.deliveryType = "";
    state.region = "";
    state.postcodeAddr = "";
    state.address = "";
    state.addressDetail = "";
    state.entrance = "";
    state.school = "";
    state.manager = "";
    state.contact = "";
    state.payment = "";
    state.progressMode = PROGRESS_MODE_DEFAULT;
    state.request = "";
    state.sticker = false;
    state.stickerLines = ["", "", "", ""];
    state.deliveryDate = "";
    state.deliveryTime = "";
    state.consent = false;
    state.submitting = false;
    state.error = "";
    state.success = null;

    var kicker = $("bpKicker");
    if (kicker) kicker.textContent = cfg.kicker || "알파종합 · 주문 접수";
    var title = $("bpTitle");
    if (title) title.textContent = cfg.title || "주문 접수";

    state.prevOverflow = document.body.style.overflow || "";
    document.body.style.overflow = "hidden";
    root.hidden = false;
    root.setAttribute("aria-hidden", "false");
    render();
    try { root.querySelector(".bp-sheet").focus({ preventScroll: true }); } catch (e3) {}
    return true;
  }

  function close() {
    if (!root || !state.open) return;
    closePostcodeLayer();
    state.open = false;
    state.cfg = null;
    state.success = null;
    state.submitting = false;
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    document.body.style.overflow = state.prevOverflow || "";
  }

  window.AlphaDirectOrder = {
    isReady: function () { return !!APPS_SCRIPT_URL; },
    open: open,
    close: close,
    regionMessage: REGION_MSG,
    copyRegionWaitText: REGION_WAIT_TEXT
  };
})();
