"use strict";
/* FM Face Studio — 화면 로직 */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const ico = (n, cls = "i") => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const GROUPS = { local: "내 PC · 무료", free_web: "무료 · 웹에서 직접", free_auto: "무료 · 자동", sub: "구독", api: "API 키 · 쓴 만큼 요금" };
const TAG = { local: ["free", "내 PC"], free_web: ["free", "무료"], free_auto: ["free", "무료"], sub: ["sub", "구독"], api: ["paid", "유료"] };
const HOWTO = {
  web_gemini: ["'사이트 열기'를 누르면 프롬프트가 복사되고 제미나이가 열려요.", "참고 사진을 켰으면 사진 파일이 있는 폴더가 같이 열려요. 사진을 제미나이 입력창에 끌어다 놓아요.", "입력창에 Ctrl+V로 프롬프트를 붙여넣고 보내요.", "완성된 사진을 우클릭 → 이미지 복사 후, 이 프로그램에서 Ctrl+V."],
  local: ["엔비디아(RTX) 그래픽카드가 필요해요. 그래픽카드 메모리 8GB 이상.", "첫 화면의 'AI로 한꺼번에 그리기' → 그리는 곳에서 '내 PC 그림도구'를 고르면 설치·지우기 칸이 나와요.", "처음 설치할 때 20GB 안팎을 받아요."],
  codex: ["ChatGPT 유료 구독(Plus 이상)이 필요해요.", "Node.js 설치 후 명령 프롬프트에서: npm i -g @openai/codex", "codex login 으로 ChatGPT 계정 로그인.", "프로그램을 다시 켜면 '설치됨'으로 바뀌어요. 한 장에 30초~1분 걸려요."],
  gemini: ["aistudio.google.com/apikey 에서 키를 만들어요.", "이미지 생성은 결제를 등록한 계정에서만 돼요 (무료 키는 오류).", "키를 아래에 넣어요."],
  openai: ["platform.openai.com/api-keys 에서 키를 만들어요.", "크레딧 충전이 필요해요.", "키를 아래에 넣어요."],
  xai: ["console.x.ai 에서 키를 만들어요.", "크레딧 충전이 필요해요.", "키를 아래에 넣어요. 참고 사진은 못 보내요."],
};
const BILLING_URL = { gemini: "https://aistudio.google.com/billing", openai: "https://platform.openai.com/settings/organization/billing/overview", xai: "https://console.x.ai/" };
const KEY_URL = { gemini: "https://aistudio.google.com/apikey", openai: "https://platform.openai.com/api-keys", xai: "https://console.x.ai/" };

const S = {
  kind: "player",
  people: { loaded: false, count: 0, my_clubs: [] },
  results: [],
  selUid: null,
  photo: null,            // {img, w, h, box:[cx,cy,side], auto, nobg, isOriginal}
  queue: [],
  applied: [],
  aSel: new Set(),
  settings: {},
  ai: [],
  styles: {},
  defaultPrompt: "",
  deco: { caption: false, text: "", style: "gold", rounded: false, radius: 14, border: false, text_color: "", border_color: "" },
  decoTextDirty: false,
};

/* ------------------------------------------------------------------ API */
let API = null;
function ready() {
  return new Promise((res) => {
    if (window.pywebview && window.pywebview.api) return res(window.pywebview.api);
    window.addEventListener("pywebviewready", () => res(window.pywebview.api));
    setTimeout(() => {   // 개발용: 브라우저에서 dev_server.py로 열었을 때
      if (!window.pywebview && location.protocol.startsWith("http")) {
        window.pywebview = { api: new Proxy({}, { get: (_, n) => n === "then" ? undefined : (...a) =>
          fetch("/api/" + n, { method: "POST", body: JSON.stringify(a) }).then((r) => r.json()) }) };
        res(window.pywebview.api);
      }
    }, 400);
  });
}
async function call(name, ...args) {
  try {
    const r = await API[name](...args);
    if (r && typeof r === "object" && !Array.isArray(r) && r.error) {
      if (r.error === "need_key") return r;
      if (r.blocked) { confirmBox("사진을 쓰지 못했어요", r.error, "확인", false, "닫기"); return null; }   // 랜섬웨어 방지 안내는 길어서 창으로
      toast(r.error, "err");
      return null;
    }
    return r;
  } catch (e) {
    toast("오류: " + (e && e.message ? e.message : e), "err");
    return null;
  }
}

/* ------------------------------------------------------------------ 공통 UI */
function toast(msg, kind = "info", ms = 3800) {
  const t = document.createElement("div");
  t.className = "toast " + kind;
  t.innerHTML = ico(kind === "ok" ? "check" : kind === "err" ? "alert" : "info") + `<div>${esc(msg)}</div>`;
  $("#toasts").appendChild(t);
  setTimeout(() => { t.style.transition = ".3s"; t.style.opacity = 0; setTimeout(() => t.remove(), 300); }, kind === "err" ? ms + 3000 : ms);
}
function confirmBox(title, body, yes = "확인", danger = false, no = "취소") {
  return new Promise((res) => {
    $("#cTitle").textContent = title;
    $("#cBody").textContent = body;
    const y = $("#cYes"), n = $("#cNo");
    y.textContent = yes; n.textContent = no;
    y.className = "btn " + (danger ? "danger" : "primary");
    const close = (v) => { $("#mConfirm").classList.remove("on"); y.onclick = n.onclick = null; res(v); };
    y.onclick = () => close(true);
    n.onclick = () => close(false);
    $("#mConfirm").classList.add("on");
  });
}
let progTimer = null;
function busy(on, text = "처리 중…", sub = "") {
  $("#busy").classList.toggle("on", on);
  $("#busyText").textContent = text;
  $("#busySub").textContent = sub;
  clearInterval(progTimer);
  if (on) progTimer = setInterval(async () => {
    const p = await API.progress();
    if (p && p.task) {
      $("#busyText").textContent = p.task;
      $("#busySub").textContent = p.total ? `${Math.floor(p.done / p.total * 100)}% · ${(p.done / 1048576).toFixed(0)} / ${(p.total / 1048576).toFixed(0)} MB` : `${(p.done / 1048576).toFixed(0)} MB`;
    }
  }, 500);
}
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function initials(name) {
  const p = String(name || "?").trim().split(/\s+/);
  return ((p[0] || "?")[0] + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
}
function avatar(p) {
  if (p.face) return `<div class="av"><img src="${p.face}"></div>`;
  const h = hue(p.name || p.uid);
  return `<div class="av" style="background:linear-gradient(135deg,hsl(${h} 55% 42%),hsl(${(h + 40) % 360} 60% 30%))">${esc(initials(p.name))}</div>`;
}
async function copyText(t) {
  try { const r = await window.pywebview.api.copy_text(String(t)); if (r && r.ok) return true; } catch (e) { /* 아래 방식으로 */ }
  try { await navigator.clipboard.writeText(t); return true; } catch (e) { /* 아래 방식으로 */ }
  const ta = document.createElement("textarea");
  ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}

/* ------------------------------------------------------------------ 탭 */
$$(".tab").forEach((b) => b.onclick = () => {
  $$(".tab").forEach((x) => x.classList.toggle("on", x === b));
  $$(".page").forEach((p) => p.classList.toggle("on", p.id === b.dataset.page));
  if (b.dataset.page === "pageApplied") { loadApplied(); tourMaybe("applied", 700); }
  else requestAnimationFrame(drawStage);
});

/* ------------------------------------------------------------------ 1. 첫 화면: 선수 카드 */
S.filter = "all"; S.squad = ""; S.bItems = []; S.bTotal = 0; S.bEmpty = true; S.bIndex = {}; S.peopleVer = -1; S.indexCount = -1;
async function pickSave() {
  toast("세이브를 고르면 읽는 데 시간이 걸릴 수 있어요…", "info", 4000);
  const r = await call("pick_save");
  if (r) afterSave(r);
}
async function readSaveNow(which) {
  const r = await call("read_save_now", which);
  if (!r) return;
  toast(`세이브를 읽고 있어요: ${(r.path || "").split(/[\\/]/).pop()}\n처음엔 수십 초 걸릴 수 있어요.`, "info", 5000);
  pollStatus();
}
async function reloadSave() { return readSaveNow("reload"); }
function afterSave(r) {
  S.people = r;
  if (r.loaded) toast(`인물 ${r.count.toLocaleString()}명을 불러왔어요${r.cached ? " (저장된 목록 사용)" : r.seconds ? ` (${r.seconds}초)` : ""}.`, "ok");
  doSearch(true);
  pollStatus();
}
let bLoading = false;
async function doSearch(reset = true) {
  if (bLoading && !reset) return;
  bLoading = true;
  const n = $("#qName").value.trim(), t = $("#qTeam").value.trim();
  const club = S.teamClub && S.teamClub.name === t ? S.teamClub.cuid : "";
  const r = await call("browse", n, t, S.kind, S.filter, 0, 50, S.kind === "player" ? S.squad : "", club);
  bLoading = false;
  if (!r) return;
  S.bTotal = r.total; S.bEmpty = r.empty_query; S.bIndex = r.index;
  S.bPin = (r.pinned || []).length;
  S.bItems = (r.pinned || []).concat(r.items); S.bMax = r.max || 50;
  updAbCnt();
  renderBrowse(reset);
}
function cardHtml(p, i) {
  const st = p.queued ? ["q", "대기 중"] : p.face_state === "ours" ? ["ours", "내 사진"] : p.face_state === "none" ? ["none", "사진 없음"]
    : ["pack", "다른 페이스팩"];
  const sq = p.squad && p.squad !== "1군" ? ` · ${esc(p.squad)}` : "";
  const extra = (p.me ? " · 내 감독" : "") + (p.newgen ? " · 뉴젠" : "");
  return `<div class="pcard2${SEL.has(String(p.uid)) ? " sel" : ""}${p.queued ? " queued" : ""}${p.pinned ? " pinned" : ""}" data-i="${i}">
    <div class="ph2">${p.face ? `<img src="${p.face}" loading="lazy">` : ""}<span class="selck" title="고르기 (Ctrl+클릭·Shift+클릭·끌어서 여러 명)"></span><button class="pinb${p.pinned ? " on" : ""}" title="${p.pinned ? "고정 풀기" : "고정: 다른 팀을 검색해도 맨 위에 보여요"}">📌</button><div class="dropcue">사진을 놓으면<br>바로 대기열에</div></div>
    <div class="nm">${esc(p.name)}</div>
    <div class="sub"><span class="cl">${esc(p.club || "무소속")}${p.alt ? ` (${esc(p.alt)})` : ""}</span><span class="rest">${sq}${p.age ? " · " + esc(p.age) + "세" : ""}${p.job && !p.me ? " · " + esc(p.job) : ""}${extra}</span></div>
    <div class="fst ${st[0]}"${st[0] === "pack" && p.pack ? ` title="페이스팩 폴더: ${esc(p.pack)}"` : ""}><i></i>${esc(st[1])}</div></div>`;
}
/* ---------------- 여러 명 고르기 */
const SEL = new Map();          // uid → 사람
let selLast = -1, lassoMoved = false;
function selToggle(i, on) {
  const p = S.bItems[i]; if (!p) return;
  const k = String(p.uid), want = on === undefined ? !SEL.has(k) : on;
  want ? SEL.set(k, p) : SEL.delete(k);
  const c = $(`.pcard2[data-i="${i}"]`); if (c) c.classList.toggle("sel", want);
  selLast = i; renderSelBar();
}
function selRange(i) {
  if (selLast < 0) { selToggle(i, true); return; }
  const [a, b] = selLast < i ? [selLast, i] : [i, selLast];
  for (let k = a; k <= b; k++) selToggle(k, true);
  selLast = i;
}
function renderSelBar() {
  const n = SEL.size;
  $("#selBar").hidden = !n;
  document.body.classList.toggle("selmode", !!n);
  $("#selCnt").textContent = `${n}명 선택됨`;
  updAbCnt();
}
function updAbCnt() {
  const n = SEL.size;
  $("#abCnt").textContent = n ? `선택한 ${n}명` : S.bTotal ? `지금 목록 ${S.bTotal.toLocaleString()}명` : "지금 목록";
  $("#btnAB").classList.toggle("picked", !!n);
}
$("#selClear").onclick = () => { SEL.clear(); $$("#bgrid .pcard2.sel").forEach((c) => c.classList.remove("sel")); renderSelBar(); };
$("#selDeco").onclick = () => openMultiDeco();
/* 빈 곳에서 끌어서 네모로 고르기 */
(() => {
  const wrap = $("#bwrap"), box = $("#lasso");
  let x0, y0, on = false, add = false;
  wrap.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest(".pcard2, button, a, input")) return;
    const r = wrap.getBoundingClientRect();
    x0 = e.clientX - r.left + wrap.scrollLeft; y0 = e.clientY - r.top + wrap.scrollTop;
    on = true; add = e.ctrlKey || e.metaKey; lassoMoved = false;
  });
  window.addEventListener("mousemove", (e) => {
    if (!on) return;
    const r = wrap.getBoundingClientRect();
    const x1 = e.clientX - r.left + wrap.scrollLeft, y1 = e.clientY - r.top + wrap.scrollTop;
    if (!lassoMoved && Math.abs(x1 - x0) + Math.abs(y1 - y0) < 8) return;
    lassoMoved = true; box.hidden = false;
    const L = Math.min(x0, x1), T = Math.min(y0, y1), W = Math.abs(x1 - x0), H = Math.abs(y1 - y0);
    Object.assign(box.style, { left: L + "px", top: T + "px", width: W + "px", height: H + "px" });
    const lr = { l: r.left + L - wrap.scrollLeft, t: r.top + T - wrap.scrollTop };
    lr.r = lr.l + W; lr.b = lr.t + H;
    $$("#bgrid .pcard2").forEach((c) => {
      const b = c.getBoundingClientRect();
      const hit = b.left < lr.r && b.right > lr.l && b.top < lr.b && b.bottom > lr.t;
      const i = +c.dataset.i, k = String(S.bItems[i].uid);
      if (hit && !SEL.has(k)) selToggle(i, true);
      else if (!hit && !add && SEL.has(k) && c.dataset.lasso === "1") selToggle(i, false);
      if (hit) c.dataset.lasso = "1";
    });
  });
  window.addEventListener("mouseup", () => {
    if (!on) return;
    on = false; box.hidden = true;
    $$("#bgrid .pcard2").forEach((c) => delete c.dataset.lasso);
    setTimeout(() => { lassoMoved = false; }, 0);
  });
})();
/* ---------------- 여러 명 꾸미기 */
const MD = { deco: { caption: true, style: "gold", rounded: false, border: false }, people: [], t: 0 };
function openMultiDeco() {
  MD.people = [...SEL.values()];
  $("#mdModal").classList.add("on");
  renderMDOpts(); mdPreview();
}
function renderMDOpts() {
  const d = MD.deco;
  $("#mdCap").checked = d.caption; $("#mdRound").checked = d.rounded; d.border = false;
  $$("#mdStyle button").forEach((b) => b.classList.toggle("on", b.dataset.v === d.style));
  $("#mdStyle").style.opacity = d.caption ? 1 : .4;
}
function mdPreview() {
  clearTimeout(MD.t);
  MD.t = setTimeout(async () => {
    $("#mdSum").textContent = `${MD.people.length}명`;
    const r = await call("multi_deco_preview", MD.people, MD.deco, 200);
    if (!r) return;
    $("#mdGrid").innerHTML = MD.people.map((p) => {
      const t = r.thumbs[String(p.uid).replace(/^r-/, "")];
      return `<div class="abp"><div class="im">${t ? `<img src="${t}">` : "사진 없음"}</div><div class="nm">${esc(p.name)}</div><div class="sb">${esc(p.club || "")}</div></div>`;
    }).join("");
    $("#mdNote").textContent = r.none.length ? `지금 사진이 없는 ${r.none.length}명은 빼고 넣어요.` : "";
  }, 120);
}
$("#mdCap").onchange = (e) => { MD.deco.caption = e.target.checked; renderMDOpts(); mdPreview(); };
$("#mdRound").onchange = (e) => { MD.deco.rounded = e.target.checked; renderMDOpts(); mdPreview(); };
$$("#mdStyle button").forEach((b) => b.onclick = () => { MD.deco.style = b.dataset.v; MD.deco.caption = true; renderMDOpts(); mdPreview(); });
$("#mdClose").onclick = () => $("#mdModal").classList.remove("on");
$("#mdGo").onclick = async () => {
  const r = await call("multi_deco_apply", MD.people, MD.deco);
  if (!r) return;
  S.queue = r.queue; renderQueue();
  $("#mdModal").classList.remove("on");
  toast(`${r.count}명을 대기열에 넣었어요.${r.skipped ? ` (사진 없는 ${r.skipped}명은 뺐어요)` : ""}`, "ok", 3000);
  doSearch(false);
};

function renderBrowse(reset = true) {
  const g = $("#bgrid"), more = $("#bmore"), sv = (ST && ST.save) || {};
  const loaded = S.people.loaded || (sv.loaded);
  const reading = sv.reading && sv.reading.active;
  const idxTxt = S.bIndex && S.bIndex.building ? " · 기존 사진 찾는 중…" : S.bIndex && S.bIndex.count ? ` · 기존 사진 ${S.bIndex.count.toLocaleString()}장` : "";
  $("#bStat").textContent = loaded ? `${S.bEmpty && S.kind !== "manager" ? "내 팀 " : ""}${S.bTotal.toLocaleString()}명${idxTxt}` : "";
  if (!loaded) {
    g.innerHTML = `<div class="empty" style="grid-column:1/-1;padding:70px 20px">${reading
      ? `<div><div class="spin"></div><b style="color:var(--text);font-size:14px">세이브를 읽는 중이에요</b><br>${esc((sv.reading.path || "").split(/[\\\\/]/).pop())}<br>처음엔 수십 초 걸릴 수 있어요.</div>`
      : `<div>${ico("folder")}<br><b style="color:var(--text);font-size:14px">불러온 세이브가 없어요</b><br>버튼을 눌러야 세이브를 읽어요. 시작할 때는 자동으로 읽지 않아요.<br><br><button class="btn primary" id="btnReadCur">게임의 최근 세이브 읽기</button>&nbsp;<button class="btn" id="btnPickSave2">세이브 직접 고르기</button>&nbsp;<button class="btn" id="btnManual2">UID로 직접 편집</button></div>`}</div>`;
    more.innerHTML = "";
    const b0 = $("#btnReadCur"), b1 = $("#btnPickSave2"), b2 = $("#btnManual2");
    if (b0) b0.onclick = () => readSaveNow("current");
    if (b1) b1.onclick = pickSave;
    if (b2) b2.onclick = () => openManual();
    return;
  }
  if (!S.bItems.length) {
    g.innerHTML = `<div class="empty" style="grid-column:1/-1;padding:70px 20px"><div>${ico(S.kind === "support" ? "users" : "search")}<br>${S.kind === "support"
      ? "세이브 파일에는 지원 스태프(개인 비서·언론 담당자·선수 연락 담당자)가 없어요.<br>게임 프로필의 고유번호로 <b>'UID로 직접 편집'</b>에서 넣어 주세요. r-는 자동으로 붙어요."
      : S.kind === "manager" ? "세이브에서 내 감독을 찾지 못했어요. 세이브를 다시 읽어 보세요."
      : S.bEmpty ? "이름이나 팀으로 검색해 보세요." : "조건에 맞는 인물이 없어요."}</div></div>`;
    more.innerHTML = "";
    return;
  }
  g.innerHTML = S.bItems.map((p, i) => (S.bPin && i === 0 ? '<div class="bsec">📌 고정한 선수</div>' : "")
    + (S.bPin && i === S.bPin ? '<div class="bsec">검색 결과</div>' : "") + cardHtml(p, i)).join("");
  $$(".pinb", g).forEach((b) => b.onclick = async (e) => {
    e.stopPropagation();
    const p = S.bItems[+b.closest(".pcard2").dataset.i];
    const r = await call("toggle_pin", p.uid, p.name);
    if (r) { toast(r.pinned ? `${p.name} 고정했어요. 다른 팀을 검색해도 맨 위에 보여요.` : `${p.name} 고정을 풀었어요.`, "ok", 2200); doSearch(false); }
  });
  $$(".pcard2", g).forEach((c) => bindCardDrop(c));
  $$(".pcard2", g).forEach((c) => c.onclick = (e) => {
    const i = +c.dataset.i;
    if (e.target.closest(".selck") || e.ctrlKey || e.metaKey) { selToggle(i); return; }
    if (e.shiftKey) { selRange(i); return; }
    if (lassoMoved) return;
    c.classList.add("picked");
    setTimeout(() => { c.classList.remove("picked"); pickPerson(S.bItems[+c.dataset.i], +c.dataset.i); }, 130);
  });
  more.innerHTML = S.bTotal > S.bItems.length ? `<div class="capnote">최대 ${S.bMax}명까지만 보여요 (전체 ${S.bTotal.toLocaleString()}명). 이름이나 팀을 더 입력해 주세요.</div>` : "";
  if (S.kind === "manager" && S.bItems.length) more.innerHTML = `<div class="capnote">내 감독 사진은 플러그인이 있어야 게임에 반영돼요. (감독 사진은 config.xml로는 안 바뀌어요)</div>`;
  if (reset) $("#bwrap").scrollTop = 0;
}
$$("#sqChips .chip").forEach((c) => c.onclick = () => {
  S.squad = c.dataset.s;
  $$("#sqChips .chip").forEach((x) => x.classList.toggle("on", x === c));
  doSearch(true);
});
let qTimer;
["#qName", "#qTeam"].forEach((s) => $(s).addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(() => doSearch(true), 200); }));
/* 팀 고르기: 이름이 같은 다른 클럽(예: 우루과이 리버풀)과 섞이지 않게 목록에서 정확히 고른다 */
S.teamClub = null;
let ddTimer;
function setTeamClub(c) {
  S.teamClub = c; $("#qTeamOk").hidden = !c; $("#qTeamF").classList.toggle("picked", !!c);
}
$("#qTeam").addEventListener("input", () => {
  if (S.teamClub && $("#qTeam").value.trim() !== S.teamClub.name) setTeamClub(null);
  clearTimeout(ddTimer);
  ddTimer = setTimeout(async () => {
    const q = $("#qTeam").value.trim(), dd = $("#teamDD");
    if (!q || S.teamClub) { dd.hidden = true; return; }
    const list = await call("clubs", q) || [];
    dd.innerHTML = list.map((c, i) => `<div class="tdi" data-i="${i}"><b>${esc(c.name)}</b>${c.mine ? ' <span class="tg">내 팀</span>' : ""}${c.alt ? ` <span class="tg2">${esc(c.alt)}</span>` : ""}<small>선수 ${c.players}명${c.example ? " · 예: " + esc(c.example) : ""}</small></div>`).join("")
;
    $$(".tdi", dd).forEach((el) => el.onmousedown = (e) => {
      e.preventDefault();
      const c = list[+el.dataset.i];
      $("#qTeam").value = c.name; setTeamClub(c); dd.hidden = true; doSearch(true);
    });
    dd.hidden = !list.length;
  }, 180);
});
$("#qTeam").addEventListener("blur", () => setTimeout(() => { $("#teamDD").hidden = true; }, 120));
$("#qTeam").addEventListener("keydown", (e) => { if (e.key === "Escape") $("#teamDD").hidden = true; });
$$("#fChips .chip").forEach((c) => c.onclick = () => {
  S.filter = c.dataset.f;
  $$("#fChips .chip").forEach((x) => x.classList.toggle("on", x === c));
  doSearch(true);
});
$("#btnMyTeam").onclick = () => {
  const clubs = S.people.my_clubs || [];
  if (!clubs.length) { $("#qTeam").value = ""; doSearch(true); return; }
  const cur = $("#qTeam").value.trim();
  const i = clubs.indexOf(cur);
  $("#qTeam").value = i >= 0 && clubs.length > 1 ? clubs[(i + 1) % clubs.length] : clubs[0];
  setTeamClub(null);
  doSearch(true);
};
$$("#kindSeg button").forEach((b) => b.onclick = () => { setKind(b.dataset.kind); doSearch(true); });

/* 화면 전환 */
function animate(el, cls) {
  el.classList.remove("anim-in-r", "anim-in-l", "anim-swap");
  void el.offsetWidth;
  el.classList.add(cls);
  el.addEventListener("animationend", () => el.classList.remove(cls), { once: true });
}
function showView(v) {
  const was = $("#viewEdit").classList.contains("on") ? "edit" : "browse";
  $("#viewBrowse").classList.toggle("on", v === "browse");
  $("#viewEdit").classList.toggle("on", v === "edit");
  if (v === "edit") { if (was !== "edit") animate($("#viewEdit"), "anim-in-r"); requestAnimationFrame(drawStage); tourMaybe("edit", 500); }
  else if (was === "edit") animate($("#viewBrowse"), "anim-in-l");
}
function inEdit() { return $("#viewEdit").classList.contains("on") && $("#pageMake").classList.contains("on"); }
async function goBack() {
  if (!inEdit()) return;
  showView("browse");
  await doSearch(true);
  const i = S.bItems.findIndex((p) => p.uid === S.selUid);
  const c = i >= 0 ? $(`.pcard2[data-i="${i}"]`) : null;
  if (c) { c.scrollIntoView({ block: "nearest" }); c.classList.add("flash"); setTimeout(() => c.classList.remove("flash"), 900); }
}
$("#btnBack").onclick = goBack;
function updatePN() {
  const i = S.curIdx ?? -1, n = S.bItems.length;
  const show = i >= 0 && n > 1 && S.bItems[i] && S.bItems[i].uid === S.selUid;
  $(".pn").style.visibility = show ? "visible" : "hidden";
  if (!show) return;
  $("#pnCount").textContent = `${i + 1} / ${n}`;
  $("#btnPrev").disabled = i <= 0;
  $("#btnNext").disabled = i >= n - 1;
}
async function stepPerson(d) {
  const i = (S.curIdx ?? -1) + d;
  if (!inEdit() || i < 0 || i >= S.bItems.length) return;
  animate($("#viewEdit"), "anim-swap");
  await pickPerson(S.bItems[i], i);
}
$("#btnPrev").onclick = () => stepPerson(-1);
$("#btnNext").onclick = () => stepPerson(1);
function openManual() {
  S.selUid = null; S.curIdx = -1;
  fillPerson({ kind: S.kind === "manager" ? "staff" : S.kind, me: S.kind === "manager", newgen: S.kind === "support" || S.kind === "manager" });
  if (S.kind === "support") $("#fUid").value = "r-";
  resetEditor();
  showCurrent(null);
  showView("edit");
  $("#infoBox").hidden = false; $("#infoBox").open = true;
  $("#fUid").focus();
}
$("#btnManual").onclick = openManual;
$("#qUid").addEventListener("keydown", async (e) => {
  if (e.key !== "Enter") return;
  const v = $("#qUid").value.trim();
  if (!v) { openManual(); return; }
  const r = await call("find_uid", v);
  if (!r) return;
  if (r.person) { await pickPerson(r.person, -1); }
  else {
    openManual();
    $("#fUid").value = v; $("#fUid").dispatchEvent(new Event("input"));
    toast("세이브에 없는 번호라 직접 편집으로 열었어요.", "info", 2500);
  }
  $("#qUid").value = "";
});
$("#btnEditAI").onclick = () => {
  const uid = (S.selUid || $("#fUid").value.trim().replace(/^r-/, "")).trim();
  if (!uid || !S.people.loaded) { toast("세이브에서 고른 사람만 AI로 그릴 수 있어요. 첫 화면에서 사람을 골라 주세요.", "warn"); return; }
  AB.preselect = [uid]; openAB();
};
let pvGen = 0;
function resetEditor() {
  pvGen++;
  S.photo = null;
  ctx.clearRect(0, 0, cv.width, cv.height);
  $("#drop").style.display = "";
  ["#btnAuto", "#btnNobg", "#zoom"].forEach((s) => $(s).disabled = true);
  $("#btnRevert").disabled = true;
  $("#pvImg").hidden = true; $("#pvBox .ph0").style.display = "";
  $("#zoomTxt").textContent = "-";
}
function showCurrent(r) {
  const box = $("#curFace");
  if (r && r.face) {
    box.innerHTML = `<img src="${r.face}">`;
    $("#curFrom").textContent = "지금 쓰이는 사진 · " + (r.ours ? "내가 넣은 사진" : r.pack);
    $("#btnUseCur").hidden = false;
  } else {
    box.innerHTML = ico("users");
    $("#curFrom").textContent = r ? "지금은 사진이 없어요 (게임 기본 얼굴)" : "";
    $("#btnUseCur").hidden = true;
  }
  const lk = $("#curLook");
  lk.hidden = !(r && r.look);
  if (r && r.look) lk.textContent = "게임 외모 · " + r.look;
  if (S.selUid == null) updatePN();
}
$("#btnUseCur").onclick = async () => {
  const uid = $("#fUid").value.trim();
  if (!uid) return;
  busy(true, "사진 불러오는 중…");
  const r = await call("load_existing", uid);
  busy(false);
  if (r) setPhoto(r);
};

function setKind(k) {
  S.kind = k;
  $$("#kindSeg button").forEach((x) => x.classList.toggle("on", x.dataset.kind === k));
  $("#sqRow").hidden = k !== "player";
}
function person() {
  return {
    uid: $("#fUid").value.trim(), name: $("#fName").value.trim(), club: $("#fClub").value.trim(),
    age: $("#fAge").value.trim(), nationality: $("#fNat").value.trim(),
    kind: S.kind === "manager" ? "staff" : S.kind, me: S.kind === "manager", newgen: $("#fNewgen").checked,
  };
}
function fillPerson(p) {
  $("#fUid").value = p.uid || ""; $("#fName").value = p.name || ""; $("#fClub").value = p.club || "";
  $("#fAge").value = p.age || ""; $("#fNat").value = p.nationality || ""; $("#fNewgen").checked = !!p.newgen;
  if (p.me) setKind("manager"); else if (p.kind) setKind(p.kind);
  $("#fClubHint").value = ((S.settings.club_hints || {})[p.club || ""]) || "";
  S.decoTextDirty = false;
  syncDecoText();
  updateCard();
}
async function pickPerson(p, idx) {
  resetEditor();          // 앞 사람 사진이 오른쪽 미리보기에 남지 않게 먼저 비운다
  S.cur = p;
  S.selUid = p.uid;
  S.curIdx = typeof idx === "number" ? idx : -1;
  fillPerson(p);
  $("#infoBox").hidden = true;
  showView("edit");
  updatePN();
  const cur = await call("current_face", p.uid);
  showCurrent(cur || { face: "" });
  if (p.queued) {
    busy(true, "대기열 사진 불러오는 중…");
    const r = await call("load_queued", p.uid);
    busy(false);
    if (r && !r.error) { await setPhoto(r); toast("대기열에 넣었던 사진이에요. 고친 뒤 다시 대기열에 넣으면 바뀌어요.", "ok", 2500); return; }
  }
  if (cur && cur.face) {
    busy(true, "지금 사진 불러오는 중…");
    const r = await call("load_existing", p.uid);
    busy(false);
    if (r) await setPhoto(r);
  } else {
    resetEditor();
  }
}
$("#btnClear").onclick = () => { S.selUid = null; fillPerson({ kind: S.kind, newgen: S.kind === "support" }); showCurrent(null); };
["#fClub", "#fAge", "#fNat"].forEach((s) => $(s).addEventListener("input", () => { updateCard(); }));
$("#fName").addEventListener("input", () => { syncDecoText(); updateCard(); });
$("#fNewgen").onchange = updateCard;
$("#fUid").addEventListener("input", async () => {
  const raw = $("#fUid").value;
  const cleaned = raw.replace(/^\s*[rR]\s*-\s*/, "r-").replace(/[^0-9r-]/g, "");
  if (cleaned !== raw) $("#fUid").value = cleaned;
  if (S.selUid && cleaned.replace(/^r-/, "") !== S.selUid) { S.selUid = null; }
  if (/^r-/.test(cleaned)) $("#fNewgen").checked = true;
  else if (!S.selUid && cleaned.length >= 10) $("#fNewgen").checked = !!(await call("guess_newgen", cleaned));
  updateCard();
});
function updateCard() {
  const p = person();
  $("#whoName").textContent = p.name || "이름 없음";
  $("#crumbName").textContent = p.name || (p.uid ? p.uid : "새 인물");
  $("#whoSub").textContent = [p.club || "소속 없음", p.age ? p.age + "세" : ""].filter(Boolean).join(" · ");
  $("#pvName").textContent = p.name || "이름 없음";
  $("#pvSub").textContent = [p.club || "소속 없음", p.age ? p.age + "세" : ""].filter(Boolean).join(" · ");
  const uid = p.uid.replace(/^r-/, "");
  $("#whoTags").innerHTML = $("#pvTags").innerHTML = (uid ? `<span class="badge uid">${esc(uid)}</span>` : "") +
    (p.newgen ? '<span class="badge ng">뉴젠</span>' : "") +
    `<span class="badge face">${({ player: "선수", staff: "스태프", support: "지원 스태프", manager: "내 감독" })[S.kind]}</span>`;
}

/* ------------------------------------------------------------------ 2. 편집기 (틀 고정, 사진 이동) */
const cv = $("#cv"), ctx = cv.getContext("2d");
let view = { s: 1, fx: 0, fy: 0, F: 0 };

function setPhoto(payload, keepBox = false) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const old = S.photo;
      S.photo = {
        img, w: payload.w, h: payload.h, nobg: payload.nobg,
        isOriginal: payload.is_original ?? (old ? old.isOriginal : true),
        box: keepBox && old ? old.box : payload.box, auto: payload.box || (old && old.auto),
      };
      $("#drop").style.display = "none";
      ["#btnAuto", "#btnNobg", "#zoom"].forEach((s) => $(s).disabled = false);
      $("#btnRevert").disabled = S.photo.isOriginal;
      $("#btnNobg").classList.toggle("on", !!S.photo.nobg);
      $("#pvBox").classList.toggle("checker", !!S.photo.nobg);
      S.photo.box = clampBox(S.photo.box);
      syncZoom(); drawStage(); res();
    };
    img.src = payload.url;
  });
}
function clampBox([cx, cy, side]) {
  const { w, h } = S.photo;
  side = Math.max(16, Math.min(side, Math.min(w, h)));
  cx = Math.min(Math.max(cx, side / 2), w - side / 2);
  cy = Math.min(Math.max(cy, side / 2), h - side / 2);
  return [cx, cy, side];
}
function framePath(x, y, d) {
  const r = S.deco.rounded ? d * S.deco.radius / 100 : 0;
  ctx.beginPath();
  if (r > 0 && ctx.roundRect) ctx.roundRect(x, y, d, d, r); else ctx.rect(x, y, d, d);
}
function drawStage() {
  const st = $("#stage"), dpr = window.devicePixelRatio || 1;
  const W = st.clientWidth, H = st.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const P = S.photo;
  if (!P) return;
  const F = Math.min(W, H) - 48, fx = (W - F) / 2, fy = (H - F) / 2;
  const [cx, cy, side] = P.box, s = F / side;
  view = { s, fx, fy, F };
  const ox = fx - (cx - side / 2) * s, oy = fy - (cy - side / 2) * s;
  if (P.nobg) {   // 투명 표시용 체크무늬 (틀 안)
    ctx.save(); framePath(fx, fy, F); ctx.clip();
    const c = 12;
    for (let y = 0; y < F; y += c) for (let x = 0; x < F; x += c) {
      ctx.fillStyle = ((x + y) / c) % 2 ? "#2c3653" : "#3a4566"; ctx.fillRect(fx + x, fy + y, c, c);
    }
    ctx.restore();
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(P.img, ox, oy, P.w * s, P.h * s);
  // 틀 바깥 어둡게
  ctx.save();
  ctx.fillStyle = "rgba(5,8,18,.7)";
  ctx.beginPath(); ctx.rect(0, 0, W, H);
  const r = S.deco.rounded ? F * S.deco.radius / 100 : 0;
  if (r > 0 && ctx.roundRect) ctx.roundRect(fx, fy, F, F, r); else ctx.rect(fx, fy, F, F);
  ctx.fill("evenodd");
  // 삼등분 선
  ctx.save(); framePath(fx, fy, F); ctx.clip();
  ctx.strokeStyle = "rgba(255,255,255,.22)"; ctx.lineWidth = 1; ctx.setLineDash([4, 5]);
  for (const k of [1, 2]) {
    ctx.beginPath(); ctx.moveTo(fx + F * k / 3, fy); ctx.lineTo(fx + F * k / 3, fy + F); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(fx, fy + F * k / 3); ctx.lineTo(fx + F, fy + F * k / 3); ctx.stroke();
  }
  ctx.restore();
  ctx.setLineDash([]);
  const g = ctx.createLinearGradient(fx, fy, fx + F, fy + F);
  g.addColorStop(0, "#9a85ff"); g.addColorStop(1, "#1fd1a5");
  ctx.strokeStyle = g; ctx.lineWidth = 2.5; framePath(fx, fy, F); ctx.stroke();
  ctx.restore();
  requestPreview();
}
// 오른쪽 미리보기: 꾸미기까지 적용된 실제 결과 (파이썬이 그림)
let pvBusy = false, pvAgain = false;
async function requestPreview() {
  if (!S.photo) return;
  if (pvBusy) { pvAgain = true; return; }
  pvBusy = true;
  const gen = pvGen;
  const url = await API.preview(S.photo.box, S.deco, 300).catch(() => "");
  pvBusy = false;
  if (gen !== pvGen || !S.photo) { pvAgain = false; return; }     // 그 사이 다른 사람으로 넘어감
  if (typeof url === "string" && url) {
    $("#pvImg").src = url; $("#pvImg").hidden = false; $("#pvBox .ph0").style.display = "none";
  }
  if (pvAgain) { pvAgain = false; requestPreview(); }
}
// 확대 슬라이더 (로그 스케일): 오른쪽일수록 확대
function zoomRange() { const P = S.photo, mx = Math.min(P.w, P.h); return [Math.log(mx), Math.log(Math.max(16, mx * 0.08))]; }
function syncZoom() {
  if (!S.photo) return;
  const [a, b] = zoomRange(), v = (Math.log(S.photo.box[2]) - a) / (b - a);
  $("#zoom").value = Math.round(Math.max(0, Math.min(1, v)) * 1000);
  $("#zoomTxt").textContent = Math.round(Math.min(S.photo.w, S.photo.h) / S.photo.box[2] * 100) + "%";
}
$("#zoom").addEventListener("input", () => {
  if (!S.photo) return;
  const [a, b] = zoomRange(), v = $("#zoom").value / 1000;
  const [cx, cy] = S.photo.box;
  S.photo.box = clampBox([cx, cy, Math.exp(a + (b - a) * v)]);
  $("#zoomTxt").textContent = Math.round(Math.min(S.photo.w, S.photo.h) / S.photo.box[2] * 100) + "%";
  drawStage();
});
let drag = null;
cv.addEventListener("mousedown", (e) => { if (S.photo) { drag = { x: e.clientX, y: e.clientY, box: [...S.photo.box] }; $("#stage").focus(); } });
window.addEventListener("mousemove", (e) => {
  if (!drag) return;
  const [cx, cy, side] = drag.box;
  // 사진이 마우스를 따라 움직임 = 자르기 영역은 반대로
  S.photo.box = clampBox([cx - (e.clientX - drag.x) / view.s, cy - (e.clientY - drag.y) / view.s, side]);
  drawStage();
});
window.addEventListener("mouseup", () => drag = null);
cv.addEventListener("wheel", (e) => {
  if (!S.photo) return;
  e.preventDefault();
  const [cx, cy, side] = S.photo.box;
  S.photo.box = clampBox([cx, cy, side * (e.deltaY < 0 ? 0.93 : 1.075)]);
  syncZoom(); drawStage();
}, { passive: false });
cv.addEventListener("dblclick", () => autoFit());
$("#stage").addEventListener("keydown", (e) => {
  if (!S.photo) return;
  const step = (e.shiftKey ? 10 : 2) / view.s;
  const d = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
  if (!d) return;
  e.preventDefault();
  const [cx, cy, side] = S.photo.box;
  S.photo.box = clampBox([cx + d[0], cy + d[1], side]);
  drawStage();
});
new ResizeObserver(() => drawStage()).observe($("#stage"));
async function autoFit() {
  if (!S.photo) return;
  const r = await call("auto_box");
  if (Array.isArray(r)) { S.photo.box = clampBox(r); S.photo.auto = r; syncZoom(); drawStage(); }
}

// 사진 넣기
function readFile(file) {
  if (!file || !file.type.startsWith("image/")) { toast("이미지 파일만 넣을 수 있어요.", "err"); return; }
  const fr = new FileReader();
  fr.onload = async () => {
    busy(true, "사진 불러오는 중…");
    const r = await call("load_image", fr.result);
    busy(false);
    if (r) await setPhoto(r);
  };
  fr.readAsDataURL(file);
}
$("#drop").onclick = $("#btnOpen").onclick = () => $("#file").click();
$("#file").onchange = (e) => { readFile(e.target.files[0]); e.target.value = ""; };
["dragenter", "dragover"].forEach((ev) => document.addEventListener(ev, (e) => {
  e.preventDefault();
  if (inEdit()) $("#stage").classList.add("drag");
}));
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("#stage").classList.remove("drag"); });
document.addEventListener("drop", (e) => {
  e.preventDefault(); $("#stage").classList.remove("drag");
  if (e.dataTransfer.files.length && inEdit()) readFile(e.dataTransfer.files[0]);
  else if (e.dataTransfer.files.length && $("#viewBrowse").classList.contains("on") && !$("#bulkModal").classList.contains("on")) openBulk(Array.from(e.dataTransfer.files));
});
document.addEventListener("paste", (e) => {
  if (e.target.matches("input,textarea")) return;
  const it = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith("image/"));
  if (it) { e.preventDefault(); readFile(it.getAsFile()); }
});
$("#btnPaste").onclick = async () => {
  busy(true, "클립보드 읽는 중…");
  const r = await call("paste_clipboard");
  busy(false);
  if (r) setPhoto(r);
};
$("#btnAuto").onclick = autoFit;
$("#btnRevert").onclick = async () => { const r = await call("revert_original"); if (r) setPhoto(r); };
$("#btnNobg").onclick = async () => {
  if (!S.photo) return;
  const on = !S.photo.nobg;
  if (on && !S.bgReady && !await confirmBox("배경 제거 모델 받기", "배경 제거를 처음 쓰려면 AI 모델(약 170MB)을 한 번 내려받아야 해요.\n받은 뒤에는 인터넷 없이도 바로 작동해요.\n\n지금 받을까요?", "받기")) return;
  busy(true, on ? "배경 지우는 중…" : "되돌리는 중…");
  const r = await call("set_nobg", on);
  busy(false);
  if (r) { if (on) S.bgReady = true; setPhoto(r, true); }
};

/* ------------------------------------------------------------------ 꾸미기 */
function renderDeco() {
  const d = S.deco;
  d.border = false;
  $("#dCaption").checked = d.caption; $("#dRound").checked = d.rounded;
  $("#dRadius").value = d.radius; $("#dRadius").disabled = !d.rounded;
  $(".deco").classList.toggle("off-cap", !d.caption);
  $(".deco").classList.toggle("on-round", !!d.rounded);
  $("#dStyle").innerHTML = Object.entries(S.styles).map(([k, v]) => `<button class="chip ${d.style === k ? "on" : ""}" data-k="${k}">${esc(v)}</button>`).join("");
  $$("#dStyle .chip").forEach((b) => b.onclick = () => { S.deco.style = b.dataset.k; decoChanged(); });
  const def = STYLE_COL[d.style] || STYLE_COL.gold;
  $("#dTextCol").value = d.text_color || def[0];
  $("#dTextColW").hidden = !d.caption;
  $("#dTextColW").classList.toggle("custom", !!d.text_color);
}
const STYLE_COL = { gold: ["#dec38b", "#e0d1af"], white: ["#ffffff", "#ffffff"], navy: ["#ecf0fa", "#7b8cff"] };
$("#dTextCol").oninput = (e) => { S.deco.text_color = e.target.value; decoChanged(); };
$$(".dcol [data-reset]").forEach((b) => b.onclick = (e) => { e.preventDefault(); S.deco[b.dataset.reset] = ""; decoChanged(); });
function syncDecoText() {
  if (!S.decoTextDirty) { $("#dText").value = $("#fName").value.trim(); S.deco.text = $("#dText").value; requestPreview(); }
}
let decoSaveTimer;
function decoChanged() {
  renderDeco(); drawStage();
  clearTimeout(decoSaveTimer);
  decoSaveTimer = setTimeout(() => call("save_settings", { deco: S.deco }), 600);
}
$("#dCaption").onchange = () => { S.deco.caption = $("#dCaption").checked; decoChanged(); };
$("#dRound").onchange = () => { S.deco.rounded = $("#dRound").checked; decoChanged(); };
$("#dRadius").addEventListener("input", () => { S.deco.radius = +$("#dRadius").value; drawStage(); clearTimeout(decoSaveTimer); decoSaveTimer = setTimeout(() => call("save_settings", { deco: S.deco }), 600); });
$("#dText").addEventListener("input", () => { S.decoTextDirty = true; S.deco.text = $("#dText").value; requestPreview(); });

/* 게임 유니폼 고르기 창: 모인 유니폼 전부를 구단 이름으로 검색, 아무 유니폼이나 입히기, 구단 짝 기억 */
const KIND_KO = { home: "홈", away: "원정", third: "서드" };
let KIT_PICK_CB = null;          // 'AI로 한꺼번에'에서 유니폼 하나를 고를 때
async function renderKitGrid() {
  const r = await call("kit_list", $("#kitQ").value.trim());
  const g = $("#kitGrid");
  if (!r || !r.items) { g.innerHTML = ""; return; }
  const cur = "", curName = "";
  if (!r.items.length) {
    g.innerHTML = `<div class="hint" style="padding:30px;text-align:center">${$("#kitQ").value.trim() ? "찾는 구단의 유니폼이 없어요." : "아직 모인 유니폼이 없어요. 게임에서 구단 프로필을 열어 주세요 (플러그인 필요)."}</div>`;
    return;
  }
  const pk = KIT_PICK_CB && AB.kitNum ? String(AB.kitNum) : "";
  g.innerHTML = r.items.map((x, i) => `<div class="kcard ${cur && x.club === cur ? "mine" : ""}${pk && String(x.num) === pk ? " picked" : ""}" data-i="${i}">
      <div class="kh"><b>${esc(x.name || `유니폼 ${x.num}번`)}</b>${x.alt ? ` <span class="tg2">${esc(x.alt)}</span>` : ""}${!x.known ? ' <span class="tg2">세이브에 없는 구단 (여성팀 등)</span>' : ""}${x.reg ? ' <span class="tg">내 생성 구단</span>' : ""}${x.file ? "" : '<button class="khide" title="이 유니폼 숨기기">숨기기</button>'}${x.user ? ' <span class="tg">직접 지정</span>' : ""}${cur && x.club === cur ? ' <span class="tg">이 선수 구단</span>' : ""}</div>
      ${pk && String(x.num) === pk ? '<div class="tg" style="display:inline-block;margin:2px 0 4px">지금 입히는 것</div>' : ""}
      <div class="kk">${["home", "away", "third"].filter((k) => x.kits[k]).map((k) => `<button class="kimg${pk && String(x.num) === pk && AB.kitNumKind === k ? " picked" : ""}" data-k="${k}" title="${KIND_KO[k]} 유니폼 입히기"><img src="${x.kits[k]}"><span>${KIND_KO[k]}</span></button>`).join("")}</div>
      ${cur && x.club !== cur ? `<button class="btn sm ghost kmem">이 유니폼을 '${esc(curName || "이 선수 구단")}' 것으로 기억</button>` : ""}
    </div>`).join("") + (r.total > r.items.length ? `<div class="hint">… 외 ${r.total - r.items.length}개 · 검색해서 찾아 주세요</div>` : "");
  $("#kitNote").innerHTML = r.hidden ? `숨긴 유니폼 ${r.hidden}개 · <a id="kitUnhide">다시 보이기</a>` : "게임에서 구단 프로필을 열면 그 구단 유니폼이 여기에 모여요 (플러그인).";
  const uh = $("#kitUnhide"); if (uh) uh.onclick = async () => { await call("unhide_kits"); renderKitGrid(); };
  $$(".kcard", g).forEach((el) => {
    const x = r.items[+el.dataset.i];
    $$(".kimg", el).forEach((b) => b.onclick = async () => {
      if (KIT_PICK_CB) KIT_PICK_CB(x, b.dataset.k);
      KIT_PICK_CB = null; $("#kitModal").classList.remove("on");
    });
    const kh = $(".khide", el); if (kh) kh.onclick = async () => { await call("hide_kit", x.num, true); toast("유니폼을 숨겼어요. 창 아래에서 다시 보이게 할 수 있어요.", "info", 2200); renderKitGrid(); };
  });
}
let kitQT;
$("#kitQ").addEventListener("input", () => { clearTimeout(kitQT); kitQT = setTimeout(renderKitGrid, 200); });
$("#kitX").onclick = () => { KIT_PICK_CB = null; $("#kitModal").classList.remove("on"); };
let hintTimer;
$("#fClubHint").addEventListener("input", () => {
  clearTimeout(hintTimer);
  hintTimer = setTimeout(async () => {
    const club = $("#fClub").value.trim(), hint = $("#fClubHint").value.trim();
    if (!club) return;
    S.settings.club_hints = S.settings.club_hints || {};
    if (hint) S.settings.club_hints[club] = hint; else delete S.settings.club_hints[club];
    await call("set_club_hint", club, hint);
  }, 400);
});
$("#fClub").addEventListener("input", () => { $("#fClubHint").value = ((S.settings.club_hints || {})[$("#fClub").value.trim()]) || ""; });
/* ------------------------------------------------------------------ 3. 대기열 */
let _qSig = null, _qTimer = 0;
function cardsFollowQueue() {
  // 대기열이 바뀌면(빼기·비우기·적용) 첫 화면 카드의 "대기 중" 사진도 맞춰 다시 그린다
  const sig = S.queue.map((q) => q.uid).sort().join(",");
  if (_qSig !== null && sig !== _qSig && S.bItems && S.bItems.length) {
    clearTimeout(_qTimer); _qTimer = setTimeout(async () => { const y = $("#bwrap").scrollTop; await doSearch(true); $("#bwrap").scrollTop = y; }, 150);
  }
  _qSig = sig;
}
function renderQueue() {
  cardsFollowQueue();
  const el = $("#queue");
  $("#qCount").textContent = S.queue.length;
  $("#btnApply").disabled = !S.queue.length;
  if (!S.queue.length) {
    el.innerHTML = `<div class="empty"><div>${ico("layers")}<br>사진을 편집해서<br><b style="color:var(--muted)">대기열에 추가</b>해 보세요</div></div>`;
    return;
  }
  el.innerHTML = S.queue.map((q) => `
    <div class="qitem"><img src="${q.thumb}">
      <div class="tx"><div class="nm">${esc(q.name || "이름 없음")}</div>
        <div class="qmeta"><span class="cp">${esc(q.uid)}</span>${q.newgen ? " · 뉴젠" : ""}${q.kind === "staff" ? " · 스태프" : q.kind === "support" ? " · 지원 스태프" : ""}</div></div>
      <button class="x" data-id="${q.id}" title="빼기">${ico("x")}</button></div>`).join("");
  $$(".x", el).forEach((b) => b.onclick = async () => { const r = await call("queue_remove", [b.dataset.id]); if (r) { S.queue = r.queue; renderQueue(); } });
}
$("#btnAdd").onclick = async () => {
  const p = person();
  if (!/^(r-)?\d+$/.test(p.uid)) { toast("UID(숫자)를 입력하거나 검색 결과에서 인물을 골라 주세요.", "err"); $("#fUid").focus(); return; }
  if (!S.photo) { toast("먼저 사진을 넣거나 AI로 만들어 주세요.", "err"); return; }
  let r = await call("add_to_queue", p, S.photo.box, S.deco, false);
  if (r && r.confirm === "duplicate") {
    if (!await confirmBox("이미 대기열에 있어요", `UID ${p.uid}가 대기열에 있어요.\n새 사진으로 바꿀까요?`, "바꾸기")) return;
    r = await call("add_to_queue", p, S.photo.box, S.deco, true);
  }
  if (r && r.queue) { S.queue = r.queue; renderQueue(); toast(`${p.name || p.uid} 대기열에 추가`, "ok", 2000); }
};
$("#btnQClear").onclick = async () => {
  if (!S.queue.length) return;
  if (!await confirmBox("대기열 비우기", "대기열을 모두 비울까요?", "비우기", true)) return;
  const r = await call("queue_clear"); if (r) { S.queue = r.queue; renderQueue(); }
};
$("#btnApply").onclick = async () => {
  $("#btnApply").disabled = true;
  let r = await call("apply_all", false);
  if (r && r.confirm === "fm_running") {
    if (!await confirmBox("FM27이 켜져 있어요", "적용은 되지만 게임을 완전히 껐다 켜야 바뀐 사진이 보여요.\n계속할까요?", "적용")) { renderQueue(); return; }
    r = await call("apply_all", true);
  }
  if (r && r.queue) {
    S.queue = r.queue; renderQueue();
    if (r.refresh && r.refresh.ok) toast(`${r.count}명 적용 완료!\n게임에도 바로 반영했어요. 다른 화면으로 갔다 오면 바뀐 사진이 보여요.`, "ok", 7000);
    else if (r.refresh) toast(`${r.count}명 적용 완료!\n게임 실시간 반영은 실패했어요: ${r.refresh.message}\nFM27을 껐다 켜면 반영돼요.`, "err", 7000);
    else toast(`${r.count}명 적용 완료!\nFM27을 완전히 종료한 뒤 다시 켜면 반영돼요.`, "ok", 6000);
    pollStatus();
    if (r.conflicts && r.conflicts.length) await showConflicts(r.conflicts);
    refreshAppliedCount();
    doSearch();
  } else renderQueue();
};

/* ------------------------------------------------------------------ 적용된 얼굴 */
async function refreshAppliedCount() {
  const r = await call("applied_list");
  if (Array.isArray(r)) { S.applied = r; $("#appliedCnt").textContent = r.length; }
}
async function loadApplied() { await refreshAppliedCount(); S.aSel.clear(); renderApplied(); }
function renderApplied() {
  const q = $("#aq").value.trim().toLowerCase();
  const list = S.applied.filter((a) => !S.aPend.has(a.uid) && (!q || `${a.name} ${a.club} ${a.uid}`.toLowerCase().includes(q)));
  $("#aStat").textContent = `게임에 들어간 사진 ${S.applied.length}장` + (q ? ` · 표시 ${list.length}` : "") + (S.aSel.size ? ` · 선택 ${S.aSel.size}` : "");
  $("#btnADel").hidden = !S.aSel.size;
  if (!S.applied.length) {
    $("#agrid").innerHTML = `<div class="empty" style="grid-column:1/-1;padding:80px">${ico("layers")}<br>아직 적용한 얼굴이 없어요</div>`;
    return;
  }
  $("#agrid").innerHTML = list.map((a) => `
    <div class="fcard ${S.aSel.has(a.uid) ? "sel" : ""}" data-uid="${a.uid}">
      <img src="${a.thumb}">
      <span class="chk"><svg viewBox="0 0 24 24"><path d="m5 12 5 5L20 7"/></svg></span>
      <div class="tags">${a.newgen ? '<span class="badge ng">뉴젠</span>' : ""}</div>
      <div class="foot"><div class="tx"><div class="nm">${esc(a.name || "이름 없음")}</div>
        <div class="sub">${esc(a.club || "")}${a.club ? " · " : ""}${esc(a.uid)}</div></div>
        <button class="btn icon sm" data-edit="${a.uid}" title="다시 편집">${ico("edit")}</button>
        <button class="btn icon sm del" data-del="${a.uid}" title="이 사진 지우기">${ico("trash")}</button></div>
    </div>`).join("");
  $$(".fcard").forEach((c) => c.onclick = (e) => {
    const ed = e.target.closest("[data-edit]");
    if (ed) return editApplied(ed.dataset.edit);
    const dl = e.target.closest("[data-del]");
    if (dl) { e.stopPropagation(); return deleteLater(dl.dataset.del); }
    const u = c.dataset.uid;
    S.aSel.has(u) ? S.aSel.delete(u) : S.aSel.add(u);
    renderApplied();
  });
}
$("#aq").addEventListener("input", renderApplied);
$("#btnSelAll").onclick = () => {
  const vis = $$(".fcard").map((c) => c.dataset.uid);
  const all = vis.every((u) => S.aSel.has(u));
  vis.forEach((u) => all ? S.aSel.delete(u) : S.aSel.add(u));
  renderApplied();
};
$("#btnADel").onclick = async () => {
  if (!S.aSel.size) { toast("삭제할 얼굴을 골라 주세요."); return; }
  if (!await confirmBox("얼굴 삭제", `${S.aSel.size}명의 사진을 게임에서 빼고 파일을 지울까요?\n(config.xml 백업은 남아요)`, "삭제", true)) return;
  const r = await call("applied_remove", [...S.aSel]);
  if (Array.isArray(r)) { S.applied = r; S.aSel.clear(); $("#appliedCnt").textContent = r.length; renderApplied(); toast("삭제했어요.", "ok"); }
};
/* 한 장씩 지우기 + 되돌리기 줄 (6초 뒤 실제로 지움) */
S.aPend = new Map();
const UNDO_SEC = 6;
async function deleteLater(uid) {
  const a = S.applied.find((x) => x.uid === uid);
  const r = await call("applied_remove_later", uid, UNDO_SEC);
  if (!r || !r.ok) return;
  S.aSel.delete(uid);
  const row = document.createElement("div");
  row.className = "undorow";
  row.innerHTML = `${a && a.thumb ? `<img src="${a.thumb}">` : ""}<span class="t"><b>${esc((a && a.name) || uid)}</b> 사진을 지웠어요</span><button class="btn sm">되돌리기 <span class="n">${UNDO_SEC}</span></button>`;
  $("#undoStack").appendChild(row);
  let left = UNDO_SEC;
  const tick = setInterval(() => {
    left -= 1; $(".n", row).textContent = left;
    if (left <= 0) { clearInterval(tick); finish(); }
  }, 1000);
  const finish = () => {
    row.classList.add("out"); setTimeout(() => row.remove(), 250);
    S.aPend.delete(uid);
    clearTimeout(S.aRefreshT); S.aRefreshT = setTimeout(async () => { if (!S.aPend.size) { await refreshAppliedCount(); renderApplied(); doSearch(true); } }, 900);
  };
  $("button", row).onclick = async () => {
    clearInterval(tick);
    const u = await call("applied_undo", uid);
    S.aPend.delete(uid);
    row.classList.add("out"); setTimeout(() => row.remove(), 250);
    renderApplied();
    if (u && u.ok) toast(`${(a && a.name) || uid} 사진을 되돌렸어요.`, "ok", 1800);
  };
  S.aPend.set(uid, row);
  $("#appliedCnt").textContent = S.applied.length - S.aPend.size;
  const card = document.querySelector(`.fcard[data-uid="${CSS.escape(uid)}"]`);    // 전체 다시 그리지 않고 그 카드만
  if (card) { card.style.transition = ".2s"; card.style.opacity = "0"; card.style.transform = "scale(.94)"; setTimeout(() => card.remove(), 200); }
  $("#aStat").textContent = `총 ${S.applied.length - S.aPend.size}명`;
}
async function editApplied(uid) {
  const r = await call("applied_edit", uid);
  if (!r) return;
  $$(".tab")[0].click();
  S.selUid = null;
  fillPerson(r.person);
  showView("edit");
  showCurrent(await call("current_face", r.person.uid));
  if (r.photo) await setPhoto(r.photo);
}
$("#btnConflict").onclick = async () => {
  const b0 = $("#btnConflict"), t0 = b0.innerHTML;
  b0.disabled = true; b0.textContent = "검사 중…";
  toast("다른 페이스팩과 겹치는지 검사 중… (메가팩이 크면 몇 초 걸려요)", "info", 2500);
  const r = await call("conflict_report");
  b0.disabled = false; b0.innerHTML = t0;
  if (!r || !r.groups) return;
  const body = $("#cfBody");
  if (!r.total) body.innerHTML = `<div class="cfhead">아직 적용한 사진이 없어요.</div>`;
  else if (!r.groups.length) body.innerHTML = `<div class="cfhead ok">내 사진 ${r.total}명 중 다른 페이스팩과 겹치는 사람이 없어요.</div>`;
  else {
    body.innerHTML = `<div class="cfhead ${r.lost ? "bad" : "ok"}">내 사진 ${r.total}명 중 <b>${r.overlap}명</b>이 다른 페이스팩과 겹쳐요 · ` +
      (r.lost ? `<b>${r.lost}명은 다른 팩에 가려져요</b>` : "모두 내 사진이 이겨요") + `</div>` +
      r.groups.map((g, gi) => `<div class="cfg ${g.win ? "win" : "lose"}" data-g="${gi}">
        <div class="cfgh"><span class="res">${g.win ? "✅ 이김" : "⚠️ 짐"}</span><code>${esc(g.pack)}</code><span class="cnt">${g.items.length}명</span>
          <span class="names">${esc(g.items.slice(0, 4).map((i) => i.name).join(", "))}${g.items.length > 4 ? " …" : ""}</span>
          <button class="btn sm" data-open="${gi}">폴더 열기</button><span class="car">▾</span></div>
        <div class="cfgb" hidden></div></div>`).join("") +
      (r.lost ? `<div class="hint" style="margin-top:10px">⚠️ 진 사람은 그 폴더 이름이 우리 폴더(<code>${esc(r.ours)}</code>)보다 뒤라서 그래요. 그 폴더에서 이 사람 사진을 지우면 내 사진이 보여요.</div>` : "");
    $$(".cfg", body).forEach((el) => {
      const g = r.groups[+el.dataset.g];
      $("[data-open]", el).onclick = (e) => { e.stopPropagation(); call("open_dir", g.dir); };
      $(".cfgh", el).onclick = async () => {
        const b = $(".cfgb", el);
        b.hidden = !b.hidden; el.classList.toggle("open", !b.hidden);
        if (b.hidden || b.dataset.done) return;
        b.dataset.done = 1;
        const items = g.items.slice(0, 100);
        b.innerHTML = items.map((i, k) => `<div class="cfi" data-k="${k}"><img class="m"><span class="vs">${g.win ? "›" : "‹"}</span><img class="o"><span class="nm">${esc(i.name)}<small>${esc(i.uid)}</small></span></div>`).join("") +
          (g.items.length > 100 ? `<div class="hint">… 외 ${g.items.length - 100}명</div>` : "");
        const th = await call("thumbs", items.flatMap((i) => [i.mine, i.other])) || {};
        $$(".cfi", b).forEach((row) => { const i = items[+row.dataset.k]; $(".m", row).src = th[i.mine] || ""; $(".o", row).src = th[i.other] || ""; });
      };
    });
  }
  $("#cfModal").classList.add("on");
};
$("#cfX").onclick = () => $("#cfModal").classList.remove("on");
async function showConflicts(list) {
  // 우리 폴더보다 이름이 뒤인 페이스팩만 온다 (FM은 뒤에 읽은 폴더가 이긴다)
  const body = "아래 인물은 다른 페이스팩도 사진을 지정하고 있어요. 그 폴더가 이름순으로 우리보다 뒤에 있어서 게임에서는 그쪽 사진이 보여요.\n" +
    "내 사진을 쓰려면 그 폴더에서 이 사람 사진을 지워 주세요.\n\n" +
    list.slice(0, 12).map((c) => `• ${c.name} (${c.uid})\n   graphics\\${c.packs.join("\n   graphics\\")}`).join("\n") +
    (list.length > 12 ? `\n… 외 ${list.length - 12}명` : "");
  const dir = list[0].dirs && list[0].dirs[0];
  if (await confirmBox("다른 페이스팩에 가려져요", body, dir ? "그 폴더 열기" : "확인", false, dir ? "확인" : "닫기") && dir) call("open_dir", dir);
}

/* ------------------------------------------------------------------ 설정 */
let setAI = {}, setSel = null, setUse = null;
function setPane(k) {
  $$("#setNav button").forEach((b) => b.classList.toggle("on", b.dataset.p === k));
  $$(".spane").forEach((p) => p.classList.toggle("on", p.dataset.p === k));
}
$$("#setNav button").forEach((b) => b.onclick = () => setPane(b.dataset.p));
function openSettings(focusId) {
  setPane(focusId ? "ai" : "gen");
  const s = S.settings;
  $("#sG").value = s.graphics_dir || ""; $("#sSize").value = s.output_size || 512; $("#sTpl").value = s.prompt_template || ""; $("#sLang").value = s.prompt_lang || "ko"; $("#sUpd").checked = s.check_updates !== false; $("#sBeta").checked = !!s.beta_updates; $("#updVer").textContent = ""; $("#sPack").value = s.pack_folder || "zzz_FMFaceStudio"; packOrder();
  setAI = {};
  S.ai.forEach((a) => setAI[a.id] = { key: a.key, account: a.account, model: a.model, size: a.size || "" });
  setUse = s.ai_provider;
  setSel = focusId || s.ai_provider;
  renderAIList();
  $("#mSettings").classList.add("on");
}
function renderAIList() {
  $("#aiList").innerHTML = Object.entries(GROUPS).filter(([g]) => S.ai.some((a) => a.group === g)).map(([g, label]) =>
    `<div class="aigrp">${esc(label)}</div>` + S.ai.filter((a) => a.group === g).map((a) => {
      const ok = ["바로 사용", "키 있음", "설치됨"].includes(a.status);
      return `<div class="airow ${a.id === setSel ? "on" : ""} ${a.id === setUse ? "use" : ""}" data-id="${a.id}"><span class="rd"></span>
        <span class="nm">${esc(a.name)}</span><span class="st ${ok ? "ok" : ""}">${esc(a.status)}</span></div>`;
    }).join("")).join("");
  $$("#aiList .airow").forEach((r) => r.onclick = () => { setSel = r.dataset.id; setUse = r.dataset.id; renderAIList(); });
  renderAIDetail();
}
/* 설명 속 주소(aistudio.google.com/apikey 같은)를 누를 수 있게 */
function linkify(html) {
  return html.replace(/\b((?:[a-z0-9-]+\.)+(?:com|ai|dev)(?:\/[\w\-\/]*)?)/gi, (m) => `<a data-url="https://${m}">${m}</a>`);
}
function renderAIDetail() {
  const a = S.ai.find((x) => x.id === setSel);
  if (!a) return;
  const c = setAI[a.id] || {};
  const [tc, tl] = TAG[a.group];
  let fields = "";
  if (a.group === "api") {
    fields += `<div><span class="lbl">API 키</span><div class="rowf"><label class="field"><input data-f="key" type="password" value="${esc(c.key || "")}"></label><button class="btn" id="btnShowKey">보기</button></div></div>`;
    if (a.models && a.models.length) {
      const cur = c.model || "", known = a.models.some((m) => m.id === cur) || !cur;
      fields += `<div><span class="lbl">모델 <span class="hint">· 1장 예상 요금 (1024px)</span></span>
        <select class="msel" id="mSel">${a.models.map((m) => `<option value="${m.id}"${(cur || a.default_model) === m.id ? " selected" : ""}>${esc(m.name)} — 약 ${m.won}원</option>`).join("")}
        <option value="@custom"${known ? "" : " selected"}>직접 입력</option></select>
        <label class="field" id="mCustom" style="margin-top:6px${known ? ";display:none" : ""}"><input data-f="model" value="${esc(known ? "" : cur)}" placeholder="모델 이름"></label></div>`;
    } else
      fields += `<div><span class="lbl">모델 <span class="hint">· 비우면 기본값 ${esc(a.default_model)}</span></span><label class="field"><input data-f="model" value="${esc(c.model || "")}" placeholder="${esc(a.default_model)}"></label></div>`;
    if (a.id === "gemini") fields += `<div id="sizeRow"><span class="lbl">그림 크기 <span class="hint">· 512px는 나노 바나나 2에서만 돼요</span></span>
        <select class="msel" id="sizeSel"><option value="">1K · 기본</option><option value="512">512px · 약 65원, 조금 덜 선명</option></select></div>`;
    if (KEY_URL[a.id]) fields += `<div class="hint"><a data-url="${KEY_URL[a.id]}">발급 페이지 열기</a>${BILLING_URL[a.id] ? ` · <a data-url="${BILLING_URL[a.id]}">잔액 보기</a>` : ""}</div>`;
  }
  $("#aiDetail").innerHTML = `<h4>${esc(a.name)}<span class="tag ${tc}">${tl}</span></h4>
    <div class="muted" style="font-size:12px">${esc(a.desc)}</div>
    <ol>${(HOWTO[a.id] || []).map((t) => `<li>${linkify(esc(t))}</li>`).join("")}</ol>${fields}`;
  const zs = $("#sizeSel");
  const sizeVis = () => { const m = (setAI[a.id] && setAI[a.id].model) || c.model || a.default_model; $("#sizeRow").style.display = m === "gemini-3.1-flash-image" ? "" : "none"; };
  if (zs) {
    zs.value = c.size || "";
    zs.onchange = () => { setAI[a.id] = setAI[a.id] || {}; setAI[a.id].size = zs.value; };
    sizeVis();
  }
  const ms = $("#mSel");
  if (ms) ms.onchange = () => {
    const custom = ms.value === "@custom";
    $("#mCustom").style.display = custom ? "" : "none";
    setAI[a.id] = setAI[a.id] || {};
    setAI[a.id].model = custom ? $("#mCustom input").value : (ms.value === a.default_model ? "" : ms.value);
    if (zs) sizeVis();
  };
  $$("#aiDetail [data-f]").forEach((inp) => inp.addEventListener("input", () => {
    setAI[a.id] = setAI[a.id] || {}; setAI[a.id][inp.dataset.f] = inp.value;
  }));
  const sk = $("#btnShowKey");
  if (sk) sk.onclick = () => { const k = $('#aiDetail [data-f="key"]'); k.type = k.type === "password" ? "text" : "password"; };
  $$("#aiDetail [data-url]").forEach((l) => l.onclick = () => call("open_url", l.dataset.url));
}
$("#btnSettings").onclick = () => openSettings();
$$("[data-close]").forEach((b) => b.onclick = () => b.closest(".modal").classList.remove("on"));
$("#lnkDefault").onclick = () => $("#sTpl").value = "";
$("#btnPickG").onclick = async () => { const r = await call("pick_folder", $("#sG").value); if (r) $("#sG").value = r; };
$("#btnSaveSettings").onclick = async () => {
  const r = await call("save_settings", {
    graphics_dir: $("#sG").value, output_size: +$("#sSize").value || 512, prompt_template: $("#sTpl").value, prompt_lang: $("#sLang").value,
    ai_provider: setUse, ai_cfg: setAI,
  });
  if (!r) return;
  applyState(r);
  $("#mSettings").classList.remove("on");
  toast("설정을 저장했어요.", "ok", 2000);
  if ($("#abModal").classList.contains("on") && !$("#abSetup").hidden) { delete $("#abWebTpl").dataset.loaded; AB.tplKey = null; renderABEngines(); }
};
$("#btnFolder").onclick = () => call("open_pack_dir");
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if ($("#lookPop").classList.contains("on")) { $("#lookPop").classList.remove("on"); return; }
  if ($("#mReport").classList.contains("on")) { closeReport(); return; }
  if ($("#decoPop").classList.contains("on")) { closeDecoPop(); return; }
  if ($("#mSettings").classList.contains("on")) { $("#mSettings").classList.remove("on"); return; }
  $$(".modal.on").forEach((m) => m.classList.remove("on"));
});

/* ------------------------------------------------------------------ 상단 상태 배지 */
let ST = null, popKind = null;
const fmtTime = (t) => t ? new Date(t * 1000).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "-";
function setPill(id, cls, text) { const b = $(id); b.className = "pill " + cls + (popKind && b.dataset.pop === popKind ? " on" : ""); $("span", b).textContent = text; }
async function pollStatus() {
  const r = await API.status_all().catch(() => null);
  if (!r || r.error) return;
  ST = r;
  const sv = r.save, g = r.game;
  setPill("#bSave", sv.loaded ? (sv.changed || !sv.exists ? "warn" : "ok") : "", sv.loaded ? (sv.changed ? "세이브 바뀜 · 다시 읽기" : sv.name) : "세이브 없음");
  setPill("#bGame", g.running ? (g.connected ? "ok" : "warn") : "", g.running ? (g.connected ? "FM27 실행 중 · 연결됨" : "FM27 실행 중") : (g.game_found ? "FM27 꺼짐" : "FM27 못 찾음"));
  const pOk = g.plugin_installed && g.plugin_up_to_date && g.bepinex;
  setPill("#bPlugin", pOk ? "ok" : (g.game_found ? "warn" : ""), pOk ? "플러그인" : g.plugin_installed ? "플러그인 업데이트" : "플러그인 설치 필요");
  $("#applyHint").textContent = g.connected && ST.auto_refresh
    ? "게임과 연결돼 있어요. 적용하면 게임에 바로 반영돼요."
    : "적용 후 FM27을 완전히 껐다 켜야 바뀐 사진이 보여요. (플러그인이 있으면 바로 반영)";
  const ver = sv.version || 0, ic = (sv.index && sv.index.count) || 0;
  const readingNow = !!(sv.reading && sv.reading.active);
  if (ver !== S.peopleVer || ic !== S.indexCount || readingNow !== S.wasReading) {
    const first = S.peopleVer === -1;
    S.peopleVer = ver; S.indexCount = ic; S.wasReading = readingNow;
    if (sv.loaded && (!S.people.loaded || !first)) { const st = await call("get_state"); if (st) S.people = st.people; }
    if (!first || sv.loaded) { if ($("#viewBrowse").classList.contains("on")) doSearch(true); }
    if (sv.loaded && !readingNow) checkClubGroups();
  }
  if (popKind) renderPop();
}
function row(k, v, cls = "") { return `<div class="k">${esc(k)}</div><div class="v ${cls}">${esc(v)}</div>`; }
function renderPop() {
  if (!ST || !popKind) return;
  const sv = ST.save, g = ST.game, el = $("#pop");
  let html = "";
  if (popKind === "save") {
    const c = sv.counts || {};
    html = `<h4><i class="${sv.loaded ? (sv.changed ? "warn" : "ok") : ""}"></i>${sv.loaded ? "세이브가 연결되어 있어요" : "연결된 세이브가 없어요"}</h4>
      <div class="kv">${sv.loaded ? row("이 세이브", sv.name) + row("위치", sv.path, "dim") + row("선수", (c.player || 0).toLocaleString() + "명")
        + row("스태프", (c.staff || 0).toLocaleString() + "명") + row("읽은 시각", fmtTime(sv.read_at))
        + row("상태", !sv.exists ? "세이브 파일이 없어졌어요" : sv.changed ? "게임에서 새로 저장됐어요 — 다시 읽어 주세요" : "최신", !sv.exists || sv.changed ? "warn" : "ok")
        : row("안내", sv.reading && sv.reading.active ? "세이브를 읽는 중이에요…" : "FM27에서 세이브를 불러오거나 저장하면 자동으로 연결돼요.")}
        ${sv.reading && sv.reading.active ? row("읽는 중", (sv.reading.path || "").split(/[\\/]/).pop(), "warn") : ""}</div>
      <div style="margin-top:10px"><label class="switch"><input type="checkbox" id="optFollow" ${sv.follow ? "checked" : ""}><i></i>게임에서 새로 저장하면 자동으로 다시 읽기</label></div>
      <div class="acts">${sv.loaded ? `<button class="btn" data-act="reload">${ico("refresh")}다시 읽기</button>` : ""}<button class="btn ${sv.loaded ? "" : "primary"}" data-act="readcur">게임의 최근 세이브</button><button class="btn" data-act="pick">${ico("folder")}직접 고르기</button></div>`;
  } else if (popKind === "game") {
    html = `<h4><i class="${g.running ? (g.connected ? "ok" : "warn") : ""}"></i>${g.running ? "FM27이 켜져 있어요" : g.game_found ? "FM27이 꺼져 있어요" : "FM27을 찾지 못했어요"}</h4>
      <div class="kv">${row("상태", g.running ? "실행 중" : "꺼짐", g.running ? "ok" : "")}
        ${row("게임 연결", g.connected ? `연결됨 (플러그인 ${g.heartbeat.plugin || ""})` : g.running ? "플러그인 응답 없음" : "-", g.connected ? "ok" : g.running ? "warn" : "")}
        ${row("설치 폴더", g.game_dir || "찾지 못함", "dim")}${row("graphics", ST.graphics_dir, "dim")}</div>
      <div class="acts">${!g.running && g.game_found && /steamapps/i.test(g.game_dir) ? `<button class="btn primary" data-act="launch">FM27 켜기</button>` : ""}${g.game_found ? `<button class="btn" data-act="gamefolder">${ico("folder")}설치 폴더</button>` : ""}<button class="btn ${g.game_found ? "" : "primary"}" data-act="setgame">${ico("folder")}${g.game_found ? "다른 폴더 지정" : "설치 폴더 지정"}</button></div>
      ${g.game_found ? "" : `<div class="note">스팀이 아닌 곳(게임패스·Xbox 앱 등)에 설치했으면 직접 지정해 주세요. 게임패스는 보통 <b>C:\\XboxGames\\Football Manager 27\\Content</b> 예요.</div>`}
      ${g.running && !g.connected ? `<div class="note">게임은 켜져 있는데 플러그인이 답하지 않아요. 플러그인이 설치돼 있는지, 세이브를 불러왔는지 확인해 주세요.</div>` : ""}`;
  } else if (popKind === "plugin") {
    const pOk = g.plugin_installed && g.plugin_up_to_date && g.bepinex;
    const diagOn = g.connected && g.heartbeat && g.heartbeat.diagnosing;
    html = `<h4><i class="${pOk ? "ok" : "warn"}"></i>${pOk ? "플러그인이 설치되어 있어요" : g.plugin_installed ? "플러그인을 업데이트해야 해요" : "플러그인이 설치되어 있지 않아요"}</h4>
      <div class="kv">${row("BepInEx", g.bepinex ? (g.bepinex_ready ? "설치됨" : "설치됨 · 게임을 한 번 켜야 준비돼요") : "없음 — 먼저 설치해 주세요", g.bepinex ? "ok" : "warn")}
        ${row("플러그인", (g.plugin_installed ? (g.plugin_up_to_date ? "설치됨 (최신)" : "예전 버전") : "없음") + (g.plugin_installed && (g.plugin_file_version || (g.heartbeat && g.heartbeat.plugin)) ? ` · ${g.plugin_file_version || g.heartbeat.plugin}` : ""), g.plugin_installed && g.plugin_up_to_date ? "ok" : "warn")}
        ${g.connected && g.heartbeat && g.heartbeat.plugin && g.plugin_file_version && g.heartbeat.plugin !== g.plugin_file_version ? row("게임 안", `아직 ${g.heartbeat.plugin} 이 돌고 있어요 — 게임을 껐다 켜 주세요`, "warn") : ""}
        ${row("게임 연결", g.connected ? "연결됨" : g.running ? "응답 없음" : "게임 꺼짐", g.connected ? "ok" : "")}
        ${row("설치 폴더", g.game_dir || "찾지 못함 — 아래에서 지정해 주세요", g.game_dir ? "dim" : "warn")}
        ${g.heartbeat && g.heartbeat.last ? row("최근 결과", g.heartbeat.last, "dim") : ""}</div>
      <div class="note">플러그인이 있으면 '한 번에 적용' 후 게임을 끄지 않아도 사진이 바로 바뀌어요.${g.bepinex ? "" : `<br><b style="color:var(--warn)">BepInEx 6 (Unity IL2CPP, win-x64, be.793 이상)</b>를 먼저 FM27 설치 폴더에 설치하고 게임을 한 번 켰다 꺼 주세요. <a data-act="bepinex">BepInEx 받는 곳</a>`}</div>
      <div style="margin-top:10px"><label class="switch"><input type="checkbox" id="optAuto" ${ST.auto_refresh ? "checked" : ""}><i></i>적용 후 게임에 자동 반영</label></div>
      <div class="acts"><button class="btn" data-act="setgame">${ico("folder")}설치 폴더 지정</button>${!pOk && g.bepinex ? `<button class="btn primary" data-act="install">${ico("upload")}${g.plugin_installed ? "플러그인 업데이트" : "플러그인 설치"}</button>` : ""}
        ${g.connected ? `<button class="btn" data-act="refresh">${ico("refresh")}지금 반영</button>` : ""}</div>
      <hr><div class="k" style="font-size:12px;color:var(--muted);font-weight:700">이미지 수집 (유니폼 연구용)</div>
      <div class="note" style="margin-top:6px">켜고 2분 동안 게임에서 구단 프로필(유니폼이 보이는 화면)을 열어 주세요. 게임이 화면에 건 그림을 모아요. 끝나면 '모은 그림 폴더'를 눌러 폴더를 압축해서 보내 주세요.</div>
      <div class="acts">${g.connected ? (g.heartbeat && g.heartbeat.collecting ? `<button class="btn" data-act="collectstop">수집 끝내기 (${g.heartbeat.collected || 0}장)</button>` : `<button class="btn" data-act="collect">이미지 수집 시작 (2분)</button>`) : `<span class="hint">게임을 켜고 세이브를 불러오면 쓸 수 있어요</span>`}<button class="btn" data-act="diagfolder">${ico("folder")}모은 그림 폴더</button></div>`;
  }
  el.innerHTML = html;
  const b = $(`.pill[data-pop="${popKind}"]`).getBoundingClientRect();
  el.style.left = Math.max(12, Math.min(window.innerWidth - 372, b.right - 360)) + "px";
  $$("[data-act]", el).forEach((x) => x.onclick = () => popAction(x.dataset.act, x));
  const of = $("#optFollow", el);
  if (of) of.onchange = async () => { await call("set_option", "follow_save", of.checked); pollStatus(); };
  const oa = $("#optAuto", el);
  if (oa) oa.onchange = async () => { await call("set_option", "auto_refresh", oa.checked); pollStatus(); };
}
async function popAction(act, btn) {
  if (act === "reload") { closePop(); await reloadSave(); }
  else if (act === "pick") { closePop(); await pickSave(); }
  else if (act === "readcur") { closePop(); await readSaveNow("current"); }
  else if (act === "launch") { await call("launch_game"); toast("Steam으로 FM27을 켰어요.", "ok", 2500); }
  else if (act === "gamefolder") call("open_game_folder");
  else if (act === "setgame") {
    const r = await call("pick_folder", (ST.game && ST.game.game_dir) || "");
    if (!r) return;
    const ok = await call("set_option", "game_dir", r);
    if (ok && ok.error) return toast(ok.error, "err", 6000);
    toast("FM27 설치 폴더를 지정했어요.", "ok", 2500);
    await pollStatus(); renderPop();
  }
  else if (act === "diagfolder") call("open_diag_folder");
  else if (act === "bepinex") call("open_url", ST.bepinex_url);
  else if (act === "install") {
    const g = ST.game;
    if (g.running) { toast("FM27이 켜져 있어요. 게임을 완전히 끈 다음 설치해 주세요.", "err"); return; }
    if (!await confirmBox("플러그인 설치", "FM Face Studio 플러그인을 BepInEx\\plugins 폴더에 넣어요. BepInEx와 다른 플러그인은 건드리지 않아요.\n\n게임 폴더(Program Files)에 쓰려면 관리자 권한이 필요해요. 권한 창이 뜨면 '예'를 눌러 주세요.\n\n설치할까요?", "설치")) return;
    btn.disabled = true; btn.textContent = "설치 중…";
    const r = await call("install_plugin");
    if (r && r.done) toast("설치 완료: " + r.done.join(", ") + "\n게임을 켜면 플러그인이 적용돼요.", "ok", 7000);
    pollStatus();
  } else if (act === "refresh") {
    btn.disabled = true;
    const r = await call("plugin_refresh");
    if (r) toast(r.message, r.ok ? "ok" : "err", 6000);
    pollStatus();
  } else if (act === "collect" || act === "collectstop") {
    const r = await call(act === "collect" ? "plugin_collect" : "plugin_collect_stop", 120);
    if (r) toast(r.message, r.ok ? "ok" : "err", 9000);
    pollStatus();
  } else if (act === "diag" || act === "diagstop") {
    const r = await call(act === "diag" ? "plugin_diag" : "plugin_diag_stop", 120);
    if (r) toast(r.message, r.ok ? "ok" : "err", 9000);
    pollStatus();
  }
}
function closePop() { popKind = null; $("#pop").classList.remove("on"); $$(".pill").forEach((p) => p.classList.remove("on")); }
$$(".pill").forEach((p) => p.onclick = (e) => {
  e.stopPropagation();
  if (popKind === p.dataset.pop) { closePop(); return; }
  popKind = p.dataset.pop;
  $$(".pill").forEach((x) => x.classList.toggle("on", x === p));
  $("#pop").classList.add("on");
  renderPop(); pollStatus();
});
document.addEventListener("click", (e) => { if (popKind && !e.target.closest("#pop") && !e.target.closest(".pill") && !e.target.closest(".modal")) closePop(); });

/* ------------------------------------------------------------------ 시작 */
function applyState(st) {
  S.settings = st.settings; S.ai = st.ai; S.styles = st.styles; S.defaultPrompt = st.default_prompt;
  S.people = st.people; S.queue = st.queue; S.bgReady = st.bg_ready; S.expressions = st.expressions;
  S.deco = { ...S.deco, ...(st.settings.deco || {}), text: S.deco.text };
  $("#ver").textContent = "v" + st.version;
  if (!st.face_ai) $("#btnAuto").title = "얼굴 인식 모델이 없어 기본 위치로 맞춰요";
  renderQueue(); renderDeco();
}
(async () => {
  API = await ready();
  const st = await call("get_state");
  const boot = $("#boot");
  if (boot) { boot.classList.add("done"); setTimeout(() => boot.remove(), 400); }
  if (!st) return;
  applyState(st);
  updateCard();
  refreshAppliedCount();
  doSearch(true);
  pollStatus();
  refreshMax();
  setInterval(pollStatus, 3000);
  if (st.pack_moved === "moved") toast("내 사진 폴더 이름을 zzz_FMFaceStudio로 바꿨어요.\n이제 다른 페이스팩보다 내 사진이 먼저 보여요. (게임을 켜 놨다면 한 번 껐다 켜 주세요)", "ok", 8000);
  else if (st.pack_moved === "moved_in") toast("graphics 폴더가 페이스팩 폴더 하나로 잡혀 있어서 graphics 폴더로 바로잡았어요.\n이제 다른 페이스팩도 다 보여요. (게임을 켜 놨다면 한 번 껐다 켜 주세요)", "ok", 9000);
  else if (st.pack_moved === "failed_in") toast("graphics 폴더를 바로잡았는데, 내 사진 폴더를 옮기지 못했어요. FM27을 끄고 프로그램을 다시 켜 주세요.", "err", 9000);
  else if (st.pack_moved === "failed") toast("내 사진 폴더 이름을 바꾸지 못했어요. FM27을 끄고 프로그램을 다시 켜 주세요.", "err", 8000);
  setTimeout(() => checkUpdate(false), 200);
  setTimeout(() => showNews(false), 900);
  setTimeout(checkReplies, 3500);
  setInterval(checkReplies, 3 * 60 * 1000);     // 켜 두는 동안에도 3분마다 답장 확인     // 켜 두는 동안에도 3분마다 답장 확인
  tourMaybe("main", 1200);
  setTimeout(async () => {             // 지난번에 튕겼으면 한 번 물어보기
    const rp = await call("report_pending");
    if (!rp || !rp.crash) return;
    if (await confirmBox("지난번에 앱이 제대로 꺼지지 않았어요", "튕겼거나 강제로 꺼진 것 같아요.\n그때 기록을 개발자에게 보내 주시면 고치는 데 큰 도움이 돼요.", "보내기", false, "괜찮아요")) openReport("지난번 기록도 같이 보내요.");
    else call("report_dismiss");
  }, 2500);
})();

/* ------------------------------------------------------------------ 바뀐 점 */
async function showNews(all) {
  const r = await call("whats_new", all);
  if (!r) return;
  if (!r.show) { if (all) toast(r.error || "보여 줄 바뀐 점이 없어요.", r.error ? "err" : "ok", 2500); return; }
  if (!all && $(".modal.on")) { setTimeout(() => renderNews(r, all), 4000); return; }
  renderNews(r, all);
}
function renderNews(r, all) {
  $("#newsHint").textContent = "설정 → 업데이트에서 다시 볼 수 있어요.";
  $("#newsT").textContent = all ? "최근 바뀐 점" : `${r.version}로 업데이트했어요`;
  $("#newsBody").innerHTML = r.items.map((x) => `<div class="newsv"><h4>${esc(x.version)}${x.title ? " · " + esc(x.title) : ""}${x.test ? '<span class="tag">테스트</span>' : ""}<small>${esc(x.date || "")}</small></h4><pre>${esc((x.notes || "").replace(/\*\*|`/g, ""))}</pre></div>`).join("");
  $("#mNews").classList.add("on");
}
$("#btnNews").onclick = () => showNews(true);

/* ------------------------------------------------------------------ 오류 보고 답장 */
const REP = { items: [], unread: [], popped: new Set() };
const repHtml = (items, unread) => items.map((x) => `<div class="newsv"><h4>보고 번호 ${esc(x.rid)}${unread.includes(x.rid) ? '<span class="tag new">새 답장</span>' : ""}<small>${esc(x.date || "")}</small></h4><pre>${esc(x.text)}</pre></div>`).join("");
function repBadge() {
  const n = REP.unread.length, b = $("#btnFix");
  let d = b.querySelector(".rdot");
  if (!n) { if (d) d.remove(); b.title = "개발자에게 오류 보내기"; return; }
  if (!d) { d = document.createElement("span"); d.className = "rdot"; b.appendChild(d); }
  d.textContent = n > 9 ? "9+" : String(n);
  b.title = `개발자 답장 ${n}개가 왔어요 · 눌러서 보기`;
}
function repRead() {
  if (!REP.unread.length) return;
  call("report_replies_read", REP.unread); REP.unread = []; repBadge();
}
async function checkReplies() {
  const r = await call("report_replies");
  if (!r || r.error) return r;
  REP.items = r.items || []; REP.unread = r.unread || [];
  repBadge();
  const fresh = REP.unread.filter((k) => !REP.popped.has(k));
  if (fresh.length && !$(".modal.on")) {           // 처음 본 답장만 창으로 (놓쳐도 문제 해결 버튼에 표시가 남는다)
    fresh.forEach((k) => REP.popped.add(k));
    showReplies(false);
  } else if (fresh.length) {
    fresh.forEach((k) => REP.popped.add(k));
    toast("개발자 답장이 왔어요. 위쪽 '⚠ 문제 해결'을 눌러 보세요.", "info", 8000);
  }
  return r;
}
async function showReplies(all) {
  if (all) { const r = await checkReplies(); if (r && r.error) { toast(r.error, "err", 3000); return; } }
  const items = all ? REP.items : REP.items.filter((x) => REP.unread.includes(x.rid));
  if (!items.length) { if (all) toast("아직 답장이 없어요.", "ok", 2500); return; }
  $("#newsT").textContent = all ? "개발자 답장" : "개발자 답장이 왔어요";
  $("#newsHint").textContent = "위쪽 '⚠ 문제 해결'에서 다시 볼 수 있어요.";
  $("#newsBody").innerHTML = repHtml(items, REP.unread);
  $("#mNews").classList.add("on");
  if (all) repRead();          // 저절로 뜬 알림 창만으론 읽음 처리 안 함 → 문제 해결을 열 때까지 숫자 유지
}
$("#btnReplies").onclick = () => showReplies(true);

/* ------------------------------------------------------------------ 자동 업데이트 */
let UPD = null;
async function checkUpdate(manual) {
  const r = await call("check_update", manual);
  if (!r) return;
  if (manual) $("#updVer").textContent = r.version ? `지금 ${r.current} · 최신 ${r.label || r.version}` : (r.error || "");
  if (r.available) {
    UPD = r;
    $("#updText").textContent = `새 버전 ${r.label || r.version}이 나왔어요 (지금 ${r.current})`;
    $("#updBar").hidden = false;
  } else if (manual) toast(r.error || "최신 버전을 쓰고 있어요.", r.error ? "err" : "ok", 2500);
}
$("#updX").onclick = () => { $("#updBar").hidden = true; };
$("#updSkip").onclick = async () => { if (UPD) await call("set_option", "skip_version", UPD.version); $("#updBar").hidden = true; };
$("#updNotes").onclick = () => { if (UPD) confirmBox(`새 버전 ${UPD.version}`, (UPD.notes || "바뀐 점이 적혀 있지 않아요.").replace(/\*\*|`/g, ""), "지금 업데이트").then((ok) => ok && $("#updGo").click()); };
$("#updGo").onclick = async () => {
  if (S.queue.length && !await confirmBox("업데이트", `대기열에 ${S.queue.length}명이 있어요. 대기열은 그대로 남아 있으니 업데이트 뒤에 이어서 하면 돼요.\n\n업데이트할까요?`, "업데이트")) return;
  $("#updBar").hidden = true;
  $$(".modal.on").forEach((m) => { if (m.id !== "updModal") m.classList.remove("on"); });   // 다른 창은 닫고 업데이트 창만
  $("#updModal").classList.add("on");
  $("#updMsg").textContent = `새 버전 ${UPD.version} 받는 중…`; $("#updFill").style.width = "0%"; $("#updSub").textContent = "";
  const t = setInterval(async () => {
    const p = await API.progress();
    if (p && p.total) { const pc = Math.floor(p.done / p.total * 100); $("#updFill").style.width = pc + "%"; $("#updSub").textContent = `${(p.done / 1048576).toFixed(0)} / ${(p.total / 1048576).toFixed(0)} MB · ${pc}%`; }
  }, 400);
  const r = await call("do_update");
  clearInterval(t);
  if (r && r.ok) { $("#updFill").style.width = "100%"; $("#updMsg").textContent = "다 받았어요. 설치를 시작해요"; $("#updSub").textContent = "프로그램이 잠깐 꺼졌다가 설치가 끝나면 다시 켜져요 (10~20초)"; }
  else $("#updModal").classList.remove("on");
};
async function packOrder() {
  const r = await call("pack_folder_info");
  if (!r || !r.folders) return;
  const i = r.folders.indexOf(r.name), n = r.folders.length;
  const after = i >= 0 ? r.folders.slice(i + 1) : [];
  $("#packOrder").textContent = i < 0 ? "FM은 graphics 안 폴더를 이름순으로 읽고, 뒤에 오는 폴더가 이겨요."
    : after.length ? `지금 ${n}개 폴더 중 ${i + 1}번째예요. 뒤에 있는 ${after.slice(0, 3).join(", ")}${after.length > 3 ? " 등" : ""}은(는) 내 사진을 이길 수 있어요.`
    : `지금 ${n}개 폴더 중 맨 뒤라서 다른 페이스팩보다 내 사진이 보여요.`;
}
$("#btnPack").onclick = async () => {
  const v = $("#sPack").value.trim();
  if (!await confirmBox("폴더 이름 바꾸기", `내 사진 폴더 이름을 '${v || "zzz_FMFaceStudio"}'(으)로 바꿀까요?\n안의 사진도 함께 옮겨져요. 게임은 꺼 두는 게 좋아요.\n\n이름순으로 뒤에 올수록 다른 페이스팩을 이겨요.`, "바꾸기")) return;
  const r = await call("rename_pack_folder", v);
  if (r && r.ok) { S.settings.pack_folder = r.name; $("#sPack").value = r.name; toast(`폴더 이름을 ${r.name}(으)로 바꿨어요. FM27을 껐다 켜면 반영돼요.`, "ok", 4500); packOrder(); }
};
$("#btnUpdNow").onclick = () => checkUpdate(true);
$("#sUpd").onchange = (e) => call("set_option", "check_updates", e.target.checked);
$("#sBeta").onchange = async (e) => { await call("set_option", "beta_updates", e.target.checked); if (e.target.checked) checkUpdate(true); };


/* ------------------------------------------------------------------ 단축키 */
function openKeys() { $("#keysModal").classList.add("on"); }
$("#keysX").onclick = () => $("#keysModal").classList.remove("on");
$("#btnKeys").onclick = openKeys;
function typing(e) {
  const t = e.target;
  return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}
document.addEventListener("keydown", (e) => {
  const anyModal = $(".modal.on");
  if (e.key === "Escape") {
    if (anyModal) { anyModal.classList.remove("on"); e.preventDefault(); return; }
    if ($("#pop").classList.contains("on")) { closePop(); return; }
    if (inEdit() && !typing(e)) { e.preventDefault(); goBack(); }
    else if (inEdit() && typing(e)) e.target.blur();
    return;
  }
  if (anyModal) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    e.preventDefault();
    if (!inEdit()) return;
    if (e.key === "ArrowRight") stepPerson(1);
    else if ((S.curIdx ?? -1) > 0) stepPerson(-1); else goBack();
    return;
  }
  if (ctrl && (e.key === "g" || e.key === "G")) { if (inEdit()) { e.preventDefault(); $("#btnEditAI").click(); } return; }
  if (ctrl && e.key === "Enter") { if (inEdit() && !$("#btnAdd").disabled) { e.preventDefault(); $("#btnAdd").click(); } return; }
  if (ctrl && (e.key === "f" || e.key === "F")) {
    e.preventDefault();
    if (!$("#pageMake").classList.contains("on")) $$(".tab")[0].click();
    if (inEdit()) goBack();
    setTimeout(() => { $("#qName").focus(); $("#qName").select(); }, 60);
    return;
  }
  if (e.key === "?" && !typing(e)) { e.preventDefault(); openKeys(); }
});
// 마우스 뒤로가기 버튼(엄지 버튼)
window.addEventListener("mousedown", (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); });
window.addEventListener("mouseup", (e) => {
  if (e.button === 3) { e.preventDefault(); goBack(); }
  else if (e.button === 4) { e.preventDefault(); if (inEdit()) stepPerson(1); }
});

/* ------------------------------------------------------------------ 제목줄 (창 버튼·크기 조절) */
async function refreshMax() {
  const r = await call("win_state");
  const m = !!(r && r.maximized);
  document.body.classList.toggle("maxed", m);
  $("#wMax").title = m ? "이전 크기로" : "최대화";
  $("#wMax").innerHTML = m
    ? '<svg viewBox="0 0 12 12"><rect x="2" y="3.6" width="6.4" height="6.4" rx="1"/><path d="M4 3.6V2.6a.6.6 0 0 1 .6-.6h4.8a.6.6 0 0 1 .6.6v4.8a.6.6 0 0 1-.6.6H8.4"/></svg>'
    : '<svg viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1"/></svg>';
}
$("#wMin").onclick = () => call("win_min");
$("#wMax").onclick = async () => { await call("win_toggle_max"); refreshMax(); };
$("#wClose").onclick = () => call("win_close");
["#dragFill", ".brand"].forEach((sel) => $(sel).addEventListener("dblclick", async () => { await call("win_toggle_max"); refreshMax(); }));
(function grips() {
  let drag = null, pending = null, busyR = false;
  async function flush() {
    if (busyR || !pending) return;
    busyR = true;
    const p = pending; pending = null;
    await call("win_resize", p.w, p.h, p.k);
    busyR = false;
    if (pending) flush();
  }
  $$(".grip").forEach((g) => g.addEventListener("mousedown", async (e) => {
    e.preventDefault();
    const st = await call("win_state");
    if (!st || st.maximized) return;
    drag = { kind: g.dataset.g, x: e.screenX, y: e.screenY, w: st.width, h: st.height };
  }));
  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const dx = e.screenX - drag.x, dy = e.screenY - drag.y, k = drag.kind;
    const dw = k.includes("r") ? dx : k.includes("l") ? -dx : 0;
    const dh = k.includes("b") ? dy : k.includes("t") ? -dy : 0;
    pending = { w: Math.max(1240, drag.w + dw), h: Math.max(760, drag.h + dh), k };
    flush();
  });
  window.addEventListener("mouseup", () => { drag = null; });
})();

function openReport(why) {
  $("#repWhy").hidden = !why; $("#repWhy").textContent = why || "";
  $("#repNote").value = "";
  const rb = $("#repReplies");                     // 받은 답장도 여기서 보여 준다
  rb.hidden = !REP.items.length;
  rb.innerHTML = REP.items.length ? `<span class="lbl3">개발자 답장</span>` + repHtml(REP.items.slice(0, 5), REP.unread) : "";
  $("#mReport").classList.add("on");
  repRead();
  setTimeout(() => $("#repNote").focus(), 50);
}
const closeReport = () => $("#mReport").classList.remove("on");
$("#btnReport").onclick = () => openReport("");
$("#btnFix").onclick = () => openReport("");
$("#repX").onclick = closeReport;
$("#repNo").onclick = closeReport;
$("#repGo").onclick = async () => {
  const b = $("#repGo"); b.disabled = true; b.textContent = "보내는 중…";
  const r = await call("send_report", $("#repNote").value);
  b.disabled = false; b.textContent = "보내기";
  if (r && r.ok) { closeReport(); toast(`보냈어요. 고마워요! (보고 번호 ${r.rid})\n개발자가 답장하면 앱을 켤 때 알려 드려요.`, "ok", 6000); }
  else toast((r && r.error) || "보내지 못했어요.", "err", 5000);
};
$("#repFile").onclick = async () => {
  const r = await call("make_report");
  if (r && r.ok) toast("바탕화면에 오류 보고 파일을 만들었어요.", "ok", 3500);
};


/* ------------------------------------------------------------------ 카드에 사진 끌어다 놓기 */
function fileToDataUrl(f) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
}
function bindCardDrop(c) {
  let depth = 0;
  const has = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
  c.addEventListener("dragenter", (e) => { if (!has(e)) return; e.preventDefault(); depth++; c.classList.add("dropon"); });
  c.addEventListener("dragover", (e) => { if (!has(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
  c.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; c.classList.remove("dropon"); } });
  c.addEventListener("drop", async (e) => {
    if (!has(e)) return;
    e.preventDefault(); e.stopPropagation();
    depth = 0; c.classList.remove("dropon");
    const f = Array.from(e.dataTransfer.files).find((x) => /^image\//.test(x.type) || /\.(png|jpe?g|webp|bmp|gif)$/i.test(x.name));
    if (!f) { toast("사진 파일만 놓을 수 있어요.", "err"); return; }
    const p = S.bItems[+c.dataset.i];
    if (!p) return;
    c.classList.add("dropbusy");
    const r = await call("quick_add", p, await fileToDataUrl(f));
    c.classList.remove("dropbusy");
    if (!r || r.error) return;
    S.queue = r.queue; renderQueue();
    p.queued = true; p.face = r.thumb;
    const img = $(".ph2", c);
    img.innerHTML = `<img src="${r.thumb}"><div class="dropcue">사진을 놓으면<br>바로 대기열에</div>`;
    const t = $(".tag", c); if (t) { t.className = "tag queued"; t.textContent = "대기 중"; }
    c.classList.add("flash"); setTimeout(() => c.classList.remove("flash"), 900);
    toast(`${p.name} 사진을 대기열에 넣었어요. 얼굴 맞춤으로 자동으로 잘랐어요.\n손볼 건 카드를 눌러 편집하세요.`, "ok", 3500);
  });
}



/* ------------------------------------------------------------------ 대량으로 바꾸기 */
S.bulk = [];
const IMG_RE = /\.(png|jpe?g|webp|bmp|gif)$/i;
function candLabel(c) {
  if (!c.name) return `UID ${c.uid} (세이브에 없음)`;
  return `${c.name} · ${c.club || "무소속"}${c.alt ? " (" + c.alt + ")" : ""}${c.age ? " · " + c.age + "세" : ""}${c.me ? " · 내 감독" : ""}`;
}
function decoSummary() {
  const d = S.deco || {}, out = [];
  if (d.caption) out.push(`이름 띠(${({ gold: "금색", white: "흰색", navy: "남색" })[d.style] || d.style})`);
  if (d.rounded) out.push("둥근 모서리");
  if (d.border) out.push("테두리");
  return out.length ? out.join(" · ") : "꾸미기 없음";
}
function renderBulkOpts() {
  const st = S.settings || {}, crop = st.bulk_crop || "face", deco = st.bulk_deco || "none";
  $$("#bCrop button").forEach((b) => b.classList.toggle("on", b.dataset.v === crop));
  $$("#bDeco button").forEach((b) => b.classList.toggle("on", b.dataset.v === deco));
  $("#bOptSum").textContent = (crop === "face" ? "얼굴을 찾아 가운데로" : "사진 구도 그대로 (세로 사진은 위쪽 맞춤)") +
    " · " + (deco === "follow" ? "편집 화면 꾸미기: " + decoSummary() : "꾸미기 없이 사진만");
  $("#bDecoChip").hidden = deco !== "follow";
  $("#bDecoTxt").textContent = decoSummary();
  const d = S.deco || {}, th = $("#bDecoThumb");
  th.style.borderRadius = d.rounded ? "8px" : "4px";
  th.style.boxShadow = d.border ? "inset 0 0 0 2px #e8ecf6" : "none";
  th.innerHTML = d.caption ? `<i style="background:${({ gold: "#c9a34a", white: "#f2f2f2", navy: "#1b2a4a" })[d.style] || "#c9a34a"}"></i>` : "";
}
function openDecoPop() {
  const deco = $(".pvdeco .deco") || $("#decoPopBody .deco");
  $("#decoPopBody").appendChild(deco);
  $("#decoPop").classList.add("on");
}
function closeDecoPop() {
  const deco = $("#decoPopBody .deco");
  if (deco) $(".pvdeco").appendChild(deco);
  $("#decoPop").classList.remove("on");
  renderBulkOpts();
  if (typeof renderMDSum === "function") renderMDSum();
}
$("#bDecoChip").onclick = (e) => { e.preventDefault(); openDecoPop(); };
$("#decoPopOk").onclick = closeDecoPop;
$("#decoPopX").onclick = closeDecoPop;
$$("#bCrop button").forEach((b) => b.onclick = () => { S.settings.bulk_crop = b.dataset.v; call("set_option", "bulk_crop", b.dataset.v); renderBulkOpts(); });
$$("#bDeco button").forEach((b) => b.onclick = () => {
  const was = S.settings.bulk_deco;
  S.settings.bulk_deco = b.dataset.v; call("set_option", "bulk_deco", b.dataset.v); renderBulkOpts();
  if (b.dataset.v === "follow" && was !== "follow" && decoSummary() === "꾸미기 없음") openDecoPop();
});
function openBulk(files) {
  renderBulkOpts();
  $("#bulkModal").classList.add("on");
  tourMaybe("bulk", 400);
  if (files && files.length) bulkFromFiles(files);
  else if (!S.bulk.length) { $("#bulkHelp").hidden = false; $("#bulkTable").hidden = true; renderBulkSum(); }
}
async function bulkFromFiles(files) {
  files = files.filter((f) => IMG_RE.test(f.name));
  if (!files.length) { toast("사진 파일이 없어요.", "err"); return; }
  const r = await call("bulk_match", files.map((f) => f.name));
  if (!r) return;
  if (!r.loaded) toast("세이브를 아직 안 읽어서 이름으로는 못 찾아요. 고유번호 파일만 연결돼요.", "info", 5000);
  S.bulk = r.rows.map((row, i) => ({ ...row, fileObj: files[i], thumb: URL.createObjectURL(files[i]) }));
  S.bulkFolder = ""; initPicks(); renderBulk();
}
async function bulkFromFolder() {
  const r = await call("bulk_pick_folder");
  if (!r || r.cancel) return;
  if (!r.rows.length) { toast("그 폴더에 사진 파일이 없어요.", "err"); return; }
  if (!r.loaded) toast("세이브를 아직 안 읽어서 이름으로는 못 찾아요. 고유번호 파일만 연결돼요.", "info", 5000);
  S.bulk = r.rows; S.bulkFolder = r.folder || ""; initPicks(); renderBulk();
}
async function bulkRescan() {
  // 파일 이름을 고친 뒤: 같은 폴더를 다시 읽는다 (끌어다 놓은 사진은 다시 끌어다 놓아야 새 이름이 보여요)
  if (S.bulkFolder) {
    const r = await call("bulk_scan", S.bulkFolder);
    if (!r || r.error) return;
    S.bulk = r.rows; initPicks(); renderBulk();
    toast(`폴더를 다시 읽었어요 (사진 ${r.rows.length}장).`, "ok", 2000);
  } else if (S.bulk.length) {
    const r = await call("bulk_match", S.bulk.map((x) => x.file));
    if (!r) return;
    S.bulk = S.bulk.map((x, i) => ({ ...x, ...r.rows[i] })); initPicks(); renderBulk();
    toast("다시 짝지었어요. 파일 이름을 고쳤다면 사진을 다시 끌어다 놓아 주세요.", "info", 3500);
  }
}
function bulkReset() {
  S.bulk = []; S.bulkFolder = "";
  $("#bulkHelp").hidden = false; $("#bulkTable").hidden = true; $("#bulkNote").textContent = "위에서 고른 자르기·꾸미기는 첫 화면 카드에 사진을 끌어다 놓을 때도 똑같이 쓰여요.";
  renderBulkSum();
}
function initPicks() {
  // 같은 이름 파일이 여러 장이면(김민재.png, 김민재 (2).png) 후보를 겹치지 않게 차례로 나눠 준다
  const used = {};
  S.bulk.forEach((row) => {
    row.manual = ""; row.done = false;
    if (!row.candidates.length) { row.pick = ""; return; }
    const k = row.key || row.file, n = used[k] || 0;
    row.pick = n < row.candidates.length ? row.candidates[n].uid : "";
    used[k] = n + 1;
  });
}
function dupPicks() {
  const c = {};
  S.bulk.forEach((r) => { const u = r.pick === "@manual" ? r.manual.trim() : r.pick; if (u && !r.done) c[u] = (c[u] || 0) + 1; });
  return c;
}
function rowStatus(row, dups) {
  if (row.done) return ["done", "대기열에 넣음"];
  const u = row.pick === "@manual" ? row.manual.trim() : row.pick;
  if (u && (dups || dupPicks())[u] > 1) return ["none", "같은 사람이 두 번 골라졌어요"];
  if (row.pick === "") return row.status === "none" ? ["none", "못 찾음"] : ["skip", "건너뛰기"];
  if (row.pick === "@manual") return row.manual.trim() ? ["ok", "직접 입력"] : ["none", "UID를 넣어 주세요"];
  if (row.status === "multi") return ["multi", `동명이인 ${row.candidates.length}명 · 확인`];
  if (row.status === "multi" && row.how === "order") return ["multi", "이름 순서가 달라요 · 확인"];
  return ["ok", "찾음"];
}
function renderBulk() {
  $("#bulkHelp").hidden = true; $("#bulkTable").hidden = false;
  const dups = dupPicks();
  const rows = S.bulk.map((row, i) => {
    const [cls, txt] = rowStatus(row, dups);
    const opts = row.candidates.map((c) => `<option value="${esc(c.uid)}" ${row.pick === c.uid ? "selected" : ""}>${esc(candLabel(c))}</option>`).join("")
      + `<option value="@manual" ${row.pick === "@manual" ? "selected" : ""}>UID 직접 입력…</option><option value="" ${row.pick === "" ? "selected" : ""}>— 건너뛰기 —</option>`;
    return `<tr data-i="${i}"><td>${row.thumb ? `<img src="${row.thumb}">` : ""}</td><td class="fn" title="${esc(row.file)}">${esc(row.file)}</td>
      <td><select class="bpick" ${row.done ? "disabled" : ""}>${opts}</select>${row.pick === "@manual" ? `<input class="bman" placeholder="예: r-2002097354" value="${esc(row.manual)}" style="margin-top:4px">` : ""}</td>
      <td><span class="st ${cls}">${txt}</span></td></tr>`;
  }).join("");
  $("#bulkTable").innerHTML = `<table><thead><tr><th></th><th>파일</th><th>연결할 사람</th><th>상태</th></tr></thead><tbody>${rows}</tbody></table>`;
  $$("#bulkTable tr[data-i]").forEach((tr) => {
    const row = S.bulk[+tr.dataset.i];
    $(".bpick", tr).onchange = (e) => { row.pick = e.target.value; if (row.status === "multi" && row.pick && row.pick !== "@manual") row.status = "ok"; renderBulk(); };
    const m = $(".bman", tr); if (m) m.oninput = (e) => { row.manual = e.target.value; renderBulkSum(); refreshBulkStatus(); };
  });
  renderBulkSum();
}
function refreshBulkStatus() {
  const d = dupPicks();
  $$("#bulkTable tr[data-i]").forEach((tr) => { const [c, t] = rowStatus(S.bulk[+tr.dataset.i], d); const st = $(".st", tr); st.className = "st " + c; st.textContent = t; });
}
function bulkTargets() {
  return S.bulk.filter((r) => !r.done && r.pick && (r.pick !== "@manual" || r.manual.trim()));
}
function renderBulkSum() {
  const n = S.bulk.length, go = bulkTargets().length;
  const multi = S.bulk.filter((r) => !r.done && r.status === "multi" && r.pick).length;
  const none = S.bulk.filter((r) => rowStatus(r)[0] === "none").length;
  $("#bulkSum").textContent = n ? `사진 ${n}장 · 넣을 사람 ${go}명${multi ? ` · 확인 필요 ${multi}` : ""}${none ? ` · 못 찾음 ${none}` : ""}` : "";
  $("#bulkGo").disabled = !go;
  ["#bulkRepick", "#bulkRescan", "#bulkReset"].forEach((k) => { $(k).hidden = !n; });
  $("#bulkGo").textContent = go ? `${go}명 대기열에 넣기` : "대기열에 넣기";
}
$("#btnBulk").onclick = () => openBulk();
$("#bulkFolder").onclick = bulkFromFolder;
$("#bulkRepick").onclick = bulkFromFolder;
$("#bulkRescan").onclick = bulkRescan;
$("#bulkReset").onclick = bulkReset;
$("#bulkClose").onclick = () => $("#bulkModal").classList.remove("on");
$("#bulkGo").onclick = async () => {
  const list = bulkTargets();
  if (Object.values(dupPicks()).some((n) => n > 1)) { toast("같은 사람이 두 번 골라진 줄이 있어요. 빨간 줄을 고쳐 주세요.", "err", 3500); return; }
  const multi = list.filter((r) => r.status === "multi").length;
  if (multi && !await confirmBox("동명이인 확인", `동명이인(또는 이름 순서가 다른) 사진이 ${multi}장 있어요. 노란 줄을 확인했나요?\n\n그대로 넣을까요?`, "그대로 넣기")) return;
  $("#bulkGo").disabled = true;
  let ok = 0;
  for (const [k, row] of list.entries()) {
    $("#bulkNote").textContent = `넣는 중… ${k + 1} / ${list.length}  (${row.file})`;
    const person = row.pick === "@manual" ? { uid: row.manual.trim(), name: "", kind: S.kind === "manager" ? "staff" : S.kind, newgen: /^r-/i.test(row.manual.trim()) }
      : row.candidates.find((c) => c.uid === row.pick);
    const data = row.fileObj ? await fileToDataUrl(row.fileObj) : "";
    const r = await call("bulk_add_one", person, row.path || "", data);
    if (r && r.ok) { row.done = true; ok++; }
  }
  $("#bulkNote").textContent = `${ok}명을 대기열에 넣었어요. 오른쪽 '한 번에 적용'을 누르면 게임에 들어가요.`;
  const q = await call("queue_view"); if (q) { S.queue = q.queue; renderQueue(); }
  renderBulk(); doSearch(true);
  toast(`${ok}명을 대기열에 넣었어요.`, "ok", 3000);
};
(function bulkDrop() {
  const dlg = $(".dlg.bulk");
  dlg.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); dlg.classList.add("dropon"); });
  dlg.addEventListener("dragleave", (e) => { if (!dlg.contains(e.relatedTarget)) dlg.classList.remove("dropon"); });
  dlg.addEventListener("drop", (e) => {
    e.preventDefault(); e.stopPropagation(); dlg.classList.remove("dropon");
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) bulkFromFiles(files);
  });
})();

/* ================================================================ AI로 한꺼번에 그리기 */
const AB = { banner: "none", deco: { caption: false, style: "gold", rounded: false, border: false }, kitNum: "", kitNumKind: "home", kitNumImg: "", kitNumName: "", people: [], sel: new Set(), task: "face", kitKind: "home", thumbs: {}, ver: {}, items: [], pick: new Set(), timer: 0, running: false, price: null, big: null };
// 무료 → 유료 → 구독
const AB_ENG = ["local", "local_adv", "web", "gemini", "openai", "xai", "codex"];
const ENG_Q = { gemini: ["최고", "q4"], openai: ["최고", "q4"], xai: ["최고", "q4"], codex: ["최고", "q4"], web: ["좋음", "q3"], local: ["낮음", "q2"], local_adv: ["좋음", "q3"] };
const ENG_NAME = { local: "내 PC · 일반 (무제한)", local_adv: "내 PC · 고급 (무제한)", web: "웹사이트 (하루 한도)", gemini: "제미나이 API" };
const PC_TIP = "<b>더 정확하게 그리려면</b> FM27에서 선수 <b>프로필 화면</b>을 한 번씩 열어 두세요. 플러그인이 그 선수의 외모 정보(인종·피부·머리)를 읽어 두어서 더 정확해져요. 안 열어 봐도 지금 사진이 있으면 거기서 피부·머리 색은 읽어요.";
const ENG_HELP = {
  local: `<ul><li>요금 없이 <b>무제한</b>, 내 그래픽카드로 그려요. 한 명 약 10초.</li>
    <li>지금 얼굴·<b>유니폼 그림을 보고</b> 그려서 닮게 그리고 유니폼도 잘 입혀요. '유니폼만'도 돼요.</li>
    <li>대신 <b>사진 품질은 낮은 편</b>이에요 (매끈한 피부, 어색한 손가락 등).</li>
    <li><b>설치</b>: 이 카드를 고르고 [그림도구 설치] → 약 21GB (프로그램 약 5GB + 모델 약 16GB), 처음 한 번만. 엔비디아(RTX) 그래픽카드, 메모리 8GB 이상.</li></ul>${PC_TIP}`,
  local_adv: `<ul><li>요금 없이 <b>무제한</b>, 내 그래픽카드로 그려요. 한 명 약 30초.</li>
    <li><b>사진 같은 품질은 일반보다 좋아요.</b></li>
    <li>대신 <b>글로만 그려서 사진을 못 봐요</b>. 유니폼 그림을 못 입히고(구단 이름만 글로 넣어요), 얼굴도 닮게는 못 그려요. '유니폼만'은 안 돼요.</li>
    <li><b>설치</b>: 일반을 먼저 설치한 뒤 이 카드에서 [받기] → 약 21GB 더.</li></ul>${PC_TIP}`,
  web: `<ul><li>앱이 제미나이 웹 사이트를 열어 주고, 한 명씩 <b>사진·프롬프트를 붙여넣어</b> 그려요. 나온 그림을 복사해서 앱에 붙여넣어요.</li>
    <li>무료 계정은 <b>하루 한도</b>가 있어요. 제미나이 구독 중이면 그 계정 한도로 더 많이 그려요.</li>
    <li>사진을 보고 그려서 닮게 나와요. 대신 손이 많이 가요.</li></ul>`,
  gemini: `<ul><li>한 명 약 <b>100원</b> (미리 충전한 금액에서 빠져요). 품질 최고, 사진·유니폼을 잘 따라와요.</li>
    <li>aistudio.google.com에서 API 키를 만들고 결제를 등록한 뒤, [모델·키 설정]에 키를 넣어요.</li></ul>`,
  openai: `<ul><li>OpenAI 이미지 API. 쓴 만큼 요금이 나가요. [모델·키 설정]에 키를 넣어요.</li></ul>`,
  xai: `<ul><li>xAI(그록) 이미지 API. 쓴 만큼 요금이 나가요. [모델·키 설정]에 키를 넣어요.</li></ul>`,
  codex: `<ul><li>ChatGPT 유료 구독 사용량으로 그려요. Codex CLI 설치와 로그인이 필요해요 (실험 기능). 한 명 30초~1분.</li></ul>`,
};
function abEngId() { const v = $("#abEngine").value; return v === "local_adv" ? "local" : v; }
const AB_TASK_HINT = { face: "게임 외모 설명(피부·머리)으로 새 얼굴을 그려요.", kit: "지금 사진의 얼굴은 두고 옷만 바꿔요. 지금 사진이 있는 사람만 돼요.", gunzo: "경기장에서 뛰는 모습을 그려요. 얼굴 참고를 켜면 지금 얼굴로 그려요." };

const won = (n) => Math.round(n).toLocaleString("ko-KR");

async function openAB() {
  $("#abModal").classList.add("on");
  AB.eng = "";

  showABSetup();                 // 항상 설정 화면부터. 지난 결과는 맨 위 띠로
}
let abPrevTimer = 0;
async function renderABPrev() {
  clearTimeout(abPrevTimer);
  const el = $("#abPrev");
  if (!$("#abModal").classList.contains("on") || $("#abSetup").hidden) return;
  const st = await call("batch_status");
  if (!st || !st.items.length) { el.hidden = true; AB.items = []; AB.running = false; return; }
  AB.items = st.items; AB.running = st.running;
  const c = st.counts, tot = st.items.length;
  el.hidden = false;
  el.innerHTML = st.running
    ? `<span>그리는 중이에요 · ${c.done + c.fail}/${tot}명</span>${st.meta.engine === "local" ? '<button class="btn sm" id="abPrevOff">멈추고 그림도구 끄기</button>' : '<button class="btn sm" id="abPrevStop">멈추기</button>'}<button class="btn sm primary" id="abPrevGo">진행 보기</button>`
    : `<span>지난번 그린 그림 ${c.done}장이 남아 있어요${c.done ? " · 아직 대기열에 안 넣었어요" : ""}${c.wait ? ` · 못 그린 ${c.wait}명` : ""}</span><button class="btn sm primary" id="abPrevGo">보러 가기</button>`;
  $("#abPrevGo").onclick = async () => { if (st.meta.web && c.wait) { AB.wi = null; showABWeb(); } else showABRun(await call("batch_status")); };
  const off = $("#abPrevOff");
  if (off) off.onclick = async () => { await call("batch_stop"); await dtStop(); renderABPrev(); loadDT(false); };
  const sp = $("#abPrevStop");
  if (sp) sp.onclick = async () => { await call("batch_stop"); toast("멈췄어요.", "info", 1800); renderABPrev(); };
  if (st.running) abPrevTimer = setTimeout(renderABPrev, 2000);
}
async function showABSetup() {
  stopABPoll(); abWebSet(false);
  $("#abSetup").hidden = false; $("#abRun").hidden = true;
  ["#abNew", "#abStop", "#abResume", "#abSelAll", "#abQueue", "#abClearAll"].forEach((k) => $(k).hidden = true);
  setABStep(1);
  $("#abSum").textContent = ""; $("#abNote").textContent = "";
  renderABPrev();
  renderABEngines();
  renderABOpts();
  $("#abPeople").innerHTML = `<div class="empty" style="grid-column:1/-1;padding:30px"><div><div class="spin"></div>목록을 모으는 중…</div></div>`;
  const n = $("#qName").value.trim(), t = $("#qTeam").value.trim();
  const club = S.teamClub && S.teamClub.name === t ? S.teamClub.cuid : "";
  const r = await call("batch_people", n, t, S.kind, S.filter, S.kind === "player" ? S.squad : "", club, AB.preselect || []);
  if (!r || !r.items) {
    $("#abPeople").innerHTML = `<div class="empty" style="grid-column:1/-1;padding:30px">목록을 못 불러왔어요. ${esc((r && r.error) || "")}<br>위쪽 ⚠ 문제 해결로 보내 주시면 고칠게요.</div>`;
    AB.people = []; return;
  }
  AB.people = r.items;
  AB.sel = new Set(AB.preselect || []);     // 첫 화면에서 고른 사람만 (없으면 아무도 안 고른 채로)
  AB.total = r.total; AB.max = r.max;
  renderABPeople();
}
const ENG_DESC = { web: "제미나이 웹에 한 명씩 붙여넣어요", local: "사진·유니폼을 보고 그려요 · 한 명 약 10초", local_adv: "유니폼은 못 입혀요 · 글로만 그려요 · 한 명 약 30초", gemini: "한 명 약 100원", openai: "쓴 만큼 요금", xai: "쓴 만큼 요금", codex: "ChatGPT 구독 사용량으로" };
function renderABEngines() {
  const sel = $("#abEngine"), cur = AB.eng || "";       // 처음엔 아무것도 안 고른 상태
  const loc = S.ai.find((x) => x.id === "local");
  const list = AB_ENG.map((id) => id === "web" ? { id: "web", name: "웹사이트", group: "free_web", status: "" }
    : id === "local_adv" ? (loc ? { ...loc, id: "local_adv" } : null) : S.ai.find((x) => x.id === id)).filter(Boolean);
  $("#abHold").append($("#abCost"), $("#abLocal"), $("#abWebSet"));
  const es = $("#abEngSet"); if (es) es.remove();
  sel.innerHTML = `<option value=""></option>` + list.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
  sel.value = list.some((a) => a.id === cur) ? cur : "";
  $("#abEngCards").innerHTML = list.map((a) => {
    const paid = a.group === "api", tag = a.group === "sub" ? "구독" : paid ? "유료" : "무료";
    const q = ENG_Q[a.id] || ["", ""];
    return `<div class="engc" data-id="${a.id}"><button class="enghd"><span class="rd"></span><span class="grow"><b>${esc(ENG_NAME[a.id] || a.name)}</b><small>${esc(ENG_DESC[a.id] || a.status)}</small></span><span class="etags"><span class="etag ${paid ? "paid" : a.group === "sub" ? "sub" : ""}">${tag}</span><span class="eq ${q[1]}">품질 ${esc(q[0])}</span>${a.id === "local_adv" ? '<span class="eq qno">유니폼 ✕</span>' : ""}</span></button>
      ${ENG_HELP[a.id] ? `<button class="enghelp" title="이 도구 설명">?</button><div class="engtip" hidden>${ENG_HELP[a.id]}</div>` : ""}
      <div class="engdet"><div class="engin"></div></div></div>`;
  }).join("");
  $$("#abEngCards .engc").forEach((c) => {
    c.querySelector(".enghd").onclick = () => {
      if (sel.value === c.dataset.id) return;
      sel.value = c.dataset.id; AB.eng = c.dataset.id;
      AB.localModel = c.dataset.id === "local_adv" ? "adv" : "std";
      abPrice();
      try { renderDT(); } catch (_) { /* 무시 */ }
    };
    const hb = c.querySelector(".enghelp");
    if (hb) hb.onclick = (e) => { e.stopPropagation(); const t = c.querySelector(".engtip"); t.hidden = !t.hidden; hb.classList.toggle("on", !t.hidden); };
  });
  abPrice();
}
function placeABEngine() {
  const eng = $("#abEngine").value;
  $$("#abEngCards .engc").forEach((c) => c.classList.toggle("on", c.dataset.id === eng));
  loadABTpl();
  const box = $(`#abEngCards .engc[data-id="${eng}"] .engin`);
  if (!box) return;
  if (eng === "local" || eng === "local_adv") box.appendChild($("#abLocal"));
  else if (eng === "web") { box.appendChild($("#abWebSet")); renderABWebSet(); }
  else {
    box.appendChild($("#abCost"));
    if (!$("#abEngSet") || $("#abEngSet").parentNode !== box) {
      const old = $("#abEngSet"); if (old) old.remove();
      const d = document.createElement("div"); d.id = "abEngSet"; d.className = "engset";
      d.innerHTML = `<button class="btn sm" id="abEngSetBtn">모델·키 설정</button>`;
      box.appendChild(d);
      $("#abEngSetBtn").onclick = () => { AB.fromSettings = true; openSettings(eng); };
    }
  }
}
async function abPrice() {
  const eng = abEngId();
  placeABEngine();
  if (!eng) { AB.price = { kind: "none" }; $("#abLocal").hidden = true; $("#abCost").hidden = true; renderABCost(); return; }
  AB.price = eng === "web" ? { kind: "web" } : await call("batch_price", eng);
  $("#abLocal").hidden = eng !== "local";
  $("#abCost").hidden = eng === "local";
  if (eng === "local") loadDT(true);
  renderABCost();
}
/* ---------------- 내 PC 그림도구 (설치·지우기) */
let DT = null, dtTimer = 0;
async function dtStop() {
  let r = await call("drawtool_stop", false);
  if (r && r.ask) {
    if (!await confirmBox("그림도구 끄기", `지금 ${r.name ? r.name + "을(를) " : ""}그리는 중이에요.\n그리던 건 버리고 바로 끌까요? 그 사람은 '기다리는 중'으로 돌아가서 나중에 이어서 그릴 수 있어요.`, "버리고 끄기", true)) return;
    r = await call("drawtool_stop", true);
  }
  if (r && r.error) toast(r.error, "err", 3000);
  else if (r && r.stopped) toast("그림도구를 껐어요.", "ok", 1800);
}
const DT_WARN = "그림도구가 켜져 있는 동안 그래픽카드 메모리와 PC 메모리를 많이 써요. 게임이나 다른 프로그램이 느려질 수 있어요.\n다 그렸으면 '그림도구 끄기'를 누르거나 앱을 끄세요. 3분 동안 안 쓰면 저절로 꺼져요.";
const gb = (b) => (b / 1e9).toFixed(b >= 1e10 ? 0 : 1);
async function loadDT(gpu) {
  const r = await call("drawtool_status", !!gpu);
  if (!r) return;
  DT = r; renderDT();
  try { renderABCost(); } catch (_) { /* 무시 */ }
  clearTimeout(dtTimer);
  if (r.task && r.task.active && $("#abModal").classList.contains("on")) dtTimer = setTimeout(() => loadDT(false), 1500);
}
function renderDT() {
  const el = $("#abLocal"), d = DT; if (!d) return;
  const g = d.gpu || {}, t = d.task || {};
  const gpuTxt = g.ok ? `<span class="gpu ok">✓ ${esc(g.name)} · ${g.vram}GB</span>${g.tight ? ' <span class="hint">메모리가 빠듯해서 조금 느릴 수 있어요</span>' : ""}` : `<span class="gpu no">✕ ${esc(g.reason || "그래픽카드를 확인하지 못했어요")}</span>`;
  let h = `<div class="lrow">${gpuTxt}</div>`;
  if (t.active) {
    const pct = t.total ? Math.min(99, Math.round(t.done / t.total * 100)) : 0;
    h += `<div class="lrow"><b>설치 중</b><span>${esc(t.step || "")}</span></div>
      <div class="abprog"><div class="abbar"><i style="width:${pct}%"></i></div><span>${gb(t.done)} / 약 ${gb(t.total)}GB${t.rate > 1e6 ? ` · ${Math.round(t.rate / 1e6)}MB/s` : ""}</span></div>
      ${t.last ? `<div class="hint" style="font-family:Consolas,monospace;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(t.last)}</div>` : ""}
      <div class="lrow"><span class="hint grow">이 창을 닫아도 설치는 계속돼요. 큰 파일은 한동안 멈춘 것처럼 보일 수 있어요.</span><button class="btn sm" id="dtCancel">설치 취소</button></div>`;
  } else if (d.installed) {
    const mk = AB.localModel === "adv" ? "adv" : "std", m = d.models[mk];
    h += `<div class="mlist"><div class="mrow2">${m.installed ? '<span class="done">✓</span>' : '<span class="nd">·</span>'}<span class="grow">${esc(m.name.replace(/\s*\(.*\)/, ""))} 모델</span><span class="sz">${m.installed ? "받음 · " : ""}약 ${gb(m.size)}GB</span>${m.installed ? "" : `<button class="btn sm" data-add="${mk}">받기</button>`}</div></div>`;
    h += `<label class="lpause"><span class="switch"><input type="checkbox" id="dtPause"${S.settings.pause_on_fm ? " checked" : ""}><i></i></span><span>FM27이 켜져 있으면 잠깐 멈추기<small>게임을 끄면 이어서 그려요</small></span></label>`;
    h += `<div class="lbtns"><span class="grow"></span>${d.runner && d.runner.state !== "off" ? `<button class="btn sm warnb" id="dtOff" title="그래픽카드·메모리를 바로 돌려줘요">${d.batch_busy ? "멈추고 끄기" : "그림도구 끄기"}</button>` : ""}<button class="btn sm ghost" id="dtDel">지우기</button></div>
    ${d.runner && d.runner.state !== "off" ? `<div class="abwarn"><span>⚠ ${DT_WARN}</span></div>` : ""}`;
  } else {
    const adv = AB.localModel === "adv";
    const need = d.pkg_est + d.models.std.size + (adv ? d.models.adv.size : 0);
    h += `<div class="lrow"><b>설치 폴더</b><code>${esc(d.root)}</code><button class="btn sm" id="dtDir">폴더 바꾸기</button></div>
      ${adv ? `<div class="mrow"><span>${esc(d.models.adv.name)}</span><span class="sz">약 ${gb(d.models.adv.size)}GB</span></div>
      <div class="mrow"><span class="hint">고급도 그림도구 본체가 필요해서 일반(${esc(d.models.std.name)}, 약 ${gb(d.models.std.size)}GB)을 같이 받아요.</span></div>`
      : `<div class="mrow"><span>${esc(d.models.std.name)}</span><span class="sz">약 ${gb(d.models.std.size)}GB</span></div>`}
      <div class="lrow"><span>받는 용량 약 <b>${gb(need)}GB</b> · 남은 공간 ${gb(d.free)}GB</span>${d.free < need * 1.1 + 2e9 ? '<span class="gpu no">공간이 모자라요. 폴더를 다른 드라이브로 바꿔 주세요.</span>' : ""}<span class="hint">프로그램(파이썬·PyTorch 약 ${gb(d.pkg_est)}GB) 포함</span></div>
      ${t.error ? `<div class="err">지난 설치가 멈췄어요: ${esc(t.error)}</div>` : ""}
      <div class="lrow"><span class="hint grow">인터넷 속도에 따라 수십 분 걸려요. 중간에 끊겨도 다시 누르면 이어서 받아요.</span><button class="btn primary" id="dtGo"${g.ok && d.free >= need * 1.1 + 2e9 ? "" : " disabled"}>그림도구 설치</button></div>`;
  }
  el.innerHTML = h;
  const on = (id, fn) => { const b = $(id); if (b) b.onclick = fn; };
  on("#dtCancel", async () => { await call("drawtool_cancel"); toast("설치를 멈추는 중이에요.", "info", 2000); setTimeout(() => loadDT(false), 1200); });
  on("#dtDir", async () => { const r = await call("drawtool_pick_dir"); if (r && !r.cancel) { DT = r; renderDT(); } });
  on("#dtOff", async () => { if (d.batch_busy) await call("batch_stop"); await dtStop(); loadDT(false); renderABPrev(); });
  const pz = $("#dtPause"); if (pz) pz.onchange = () => { S.settings.pause_on_fm = pz.checked; call("set_option", "pause_on_fm", pz.checked); };
  on("#dtGo", async () => {
    const keys = ["std"].concat(AB.localModel === "adv" ? ["adv"] : []);
    const r = await call("drawtool_install", keys);
    if (r && r.error) { toast(r.error, "err", 4500); return; }
    if (r) { DT = r; renderDT(); loadDT(false); }
  });
  $$("#abLocal [data-add]").forEach((b) => b.onclick = async () => {
    const r = await call("drawtool_install", [b.dataset.add]);
    if (r && r.error) { toast(r.error, "err", 4500); return; }
    if (r) { DT = r; renderDT(); loadDT(false); }
  });
  on("#dtDel", async () => {
    const mk = AB.localModel === "adv" ? "adv" : "std", m = d.models[mk];
    const others = Object.entries(d.models).filter(([k, x]) => k !== mk && x.installed);
    const msg = others.length
      ? `${m.name.replace(/\s*\(.*\)/, "")} 모델만 지워요 (약 ${gb(m.size)}GB).\n${others.map(([, x]) => x.name.replace(/\s*\(.*\)/, "")).join(", ")}과 그림도구 프로그램은 그대로 남아요.`
      : `남은 모델이 이것뿐이라 그림도구 프로그램까지 통째로 지워요.\n${d.root}\n\n다시 쓰려면 처음부터 받아야 해요.`;
    if (!await confirmBox(`${m.name.replace(/\s*\(.*\)/, "")} 지우기`, msg, "지우기", true)) return;
    busy(true, "지우는 중…");
    const r = await call("drawtool_uninstall", mk);
    busy(false);
    if (r && r.error) { toast(r.error, "err", 4000); return; }
    if (r) toast(`${r.all ? "그림도구를 지웠어요" : "모델을 지웠어요"}. 약 ${gb(r.freed || 0)}GB를 비웠어요.${r.left ? " (일부 파일은 남았어요)" : ""}`, "ok", 4000);
    loadDT(false); renderABEngines();
  });
  if (!t.active && t.finished && !t.error && !DT._toasted) { DT._toasted = true; }
}
function renderKitSave() {
  // 내 사진 유니폼: 미리보기 아래 버튼으로 고른 사람들 구단에 저장 (다음부터 그 구단 선수는 알아서 입는다)
  const ks = $("#abKitSave"), clubs = new Map();
  if (AB.kitFile) for (const p of abTargets()) if (p.cuid && !clubs.has(String(p.cuid))) clubs.set(String(p.cuid), p.club || String(p.cuid));
  ks.innerHTML = [...clubs].slice(0, 3).map(([c, n]) => `<button class="btn sm primary kitsave" data-c="${esc(c)}" data-n="${esc(n)}" title="다음부터 ${esc(n)} 선수는 알아서 이 유니폼을 입어요">💾 ${esc(n)} 유니폼으로 저장</button>`).join("");
  $$(".kitsave", ks).forEach((a) => a.onclick = async () => {
    const r = await call("club_kit_set", a.dataset.c, a.dataset.n, AB.kitFile);
    if (!r || r.error) { toast((r && r.error) || "저장하지 못했어요", "err"); return; }
    toast(`${a.dataset.n} 유니폼으로 저장했어요. 다음부터 이 구단 선수는 알아서 입어요.`, "ok", 3500);
    AB.kitFile = ""; AB.kitFileImg = ""; renderABOpts();
  });
}
function renderABOpts() {
  $$("#abTask button").forEach((b) => b.classList.toggle("on", b.dataset.v === AB.task));
  $$("#abKitKind button").forEach((b) => b.classList.toggle("on", b.dataset.v === "none" ? !$("#abKit").checked : $("#abKit").checked && b.dataset.v === AB.kitKind));
  $("#abTaskHint").textContent = AB_TASK_HINT[AB.task] || "";
  loadABTpl();
  $("#abRefRow").style.display = AB.task !== "kit" ? "" : "none";
  $$(".gzrow").forEach((r) => r.style.display = AB.task === "gunzo" ? "" : "none");
  $("#abKitNow").textContent = !$("#abKit").checked ? "지금: 유니폼 안 입힘 (구단 이름으로만)"
    : AB.kitFile ? "지금: 내 유니폼 사진 (모두 같은 유니폼)"
    : AB.kitNum ? `지금: ${AB.kitNumName} ${KIND_KO[AB.kitNumKind] || ""} (모두 같은 유니폼)` : `지금: 각자 구단 ${KIND_KO[AB.kitKind] || "홈"} 유니폼`;
  const kp = $("#abKitPicked");
  kp.hidden = !AB.kitNum && !AB.kitFile;
  if (AB.kitNum || AB.kitFile) kp.innerHTML = `<a id="abKitReset">✕ 각자 구단 유니폼으로 되돌리기</a>`;
  renderKitSave();
  const kr = $("#abKitReset"); if (kr) kr.onclick = () => { AB.kitNum = ""; AB.kitFile = ""; AB.kitFileImg = ""; renderABOpts(); };
  renderABKitThumbs();
  $("#abKitKind").style.display = AB.kitNum || AB.kitFile ? "none" : "";
  renderABCost();
}
function abTargets() {
  return AB.people.filter((p) => AB.sel.has(p.uid) && (AB.task !== "kit" || p.has_face));
}
function renderABCost() {
  const el = $("#abCost"), pr = AB.price, n = abTargets().length;
  if (!pr) { el.textContent = ""; return; }
  el.classList.toggle("free", pr.kind !== "paid");
  const eng = abEngId(), a = S.ai.find((x) => x.id === eng) || {};
  let warn = "";
  if (!pr.ready) warn = ` <a id="abKey">${esc(a.name)} 연결 정보 넣기</a>`;
  if (pr.kind === "web" || pr.kind === "none") el.innerHTML = "";
  else if (pr.kind === "free") el.innerHTML = `무료 사용량 안에서 그려요 (하루 한도가 있어요). 참고 사진은 못 보내서 <b>유니폼·지금 사진 참고가 빠져요</b>.${warn}`;
  else if (pr.kind === "sub") el.innerHTML = `ChatGPT 구독 사용량으로 그려요. 많이 그리면 한도에 걸릴 수 있어요.${warn}`;
  else el.innerHTML = `1장 약 <b>${won(pr.won)}원</b> × ${n}명 = 약 <b>${won(pr.won * n)}원</b> <span class="hint">(${esc(pr.model)} · 예상값이에요. 다시 그리면 그만큼 더 나가요)</span>${warn}${BILLING_URL[eng] ? ` <a class="billink" data-url="${BILLING_URL[eng]}">잔액 보기</a>` : ""}`;
  $$("#abCost [data-url]").forEach((l) => l.onclick = () => call("open_url", l.dataset.url));
  const k = $("#abKey"); if (k) k.onclick = () => { AB.fromSettings = true; openSettings(eng); };
  const advMissing = $("#abEngine").value === "local_adv" && !(DT && DT.models && DT.models.adv && DT.models.adv.installed);
  const advKit = $("#abEngine").value === "local_adv" && AB.task === "kit";
  $("#abGo").disabled = !n || !eng || advMissing || advKit;
  updABStepBtns();
  $("#abGo").textContent = !eng ? "그리기 도구를 골라 주세요" : advMissing ? "실사 고급을 먼저 받아 주세요" : advKit ? "고급은 '유니폼만'을 못 해요" : eng === "web" ? (n ? `${n}명 한 명씩 시작` : "시작") : n ? `${n}명 그리기 시작` : "그리기 시작";
}
function renderABPeople() {
  const g = $("#abPeople");
  if (!AB.people.length) { g.innerHTML = `<div class="empty" style="grid-column:1/-1;padding:30px">지금 목록에 사람이 없어요. 첫 화면에서 이름·팀·필터로 먼저 골라 주세요.</div>`; renderABSum(); return; }
  g.innerHTML = AB.people.map((p, i) => {
    const off = AB.task === "kit" && !p.has_face;
    return `<div class="abp${AB.sel.has(p.uid) && !off ? " on" : ""}" data-i="${i}" style="${off ? "opacity:.35" : ""}" title="${off ? "지금 사진이 없어서 유니폼만 바꾸기를 못 해요" : ""}">
      <span class="ck"></span>${p.pinned ? '<span class="pin" title="고정한 선수">📌</span>' : ""}${p.kits ? '<span class="tg">유니폼</span>' : ""}
      <div class="im">${p.face ? `<img src="${p.face}">` : "사진 없음"}</div>
      <div class="nm">${esc(p.name)}</div><div class="sb">${esc(p.club || "무소속")}${p.age ? " · " + esc(p.age) : ""}</div>
      <div class="lk${p.look_ed ? " ed" : ""}${p.look ? "" : " none"}" title="눌러서 외모 고치기">${p.look_ed ? '<b>수정됨</b> ' : ""}${esc(p.look || "외모 모름 (사진에서 추정)")}</div></div>`;
  }).join("");
  $$(".abp .lk", g).forEach((el) => el.onclick = (e) => { e.stopPropagation(); openLook(AB.people[+el.closest(".abp").dataset.i]); });
  $$(".abp", g).forEach((c) => c.onclick = () => {
    const p = AB.people[+c.dataset.i];
    if (AB.task === "kit" && !p.has_face) return;
    AB.sel.has(p.uid) ? AB.sel.delete(p.uid) : AB.sel.add(p.uid);
    c.classList.toggle("on", AB.sel.has(p.uid));
    renderABSum();
  });
  renderABSum();
}
// 각자 구단 유니폼일 때: 고른 사람들 구단의 유니폼을 작게 보여 준다
let kitThT = 0;
function renderABKitThumbs() {
  clearTimeout(kitThT);
  kitThT = setTimeout(async () => {
    const el = $("#abKitThumbs"); if (!el) return;
    if (!$("#abKit").checked) { el.innerHTML = `<i class="kno">안 입힘</i>`; el.className = "abkitth n1"; return; }
    if (AB.kitFile) { el.className = "abkitth n1"; el.innerHTML = AB.kitFileImg ? `<img src="${AB.kitFileImg}" title="내 유니폼 사진">` : `<i class="kno">?</i>`; return; }
    if (AB.kitNum) { el.className = "abkitth n1"; el.innerHTML = AB.kitNumImg ? `<img src="${AB.kitNumImg}" title="${esc(AB.kitNumName)}">` : `<i class="kno">?</i>`; return; }
    const seen = new Map();
    for (const p of abTargets()) if (p.cuid && !seen.has(String(p.cuid))) seen.set(String(p.cuid), p.club || "");
    if (!seen.size) { el.className = "abkitth n1"; el.innerHTML = `<i class="kno msg">사람을 고르면<br>그 구단 유니폼이<br>여기 보여요</i>`; return; }
    const r = await call("kit_thumbs", [...seen.keys()], AB.kitKind);
    if (!r || !r.items) return;
    const keys = [...seen.keys()].slice(0, 4);
    el.className = "abkitth n" + keys.length;
    el.innerHTML = keys.map((c) => r.items[c] ? `<img src="${r.items[c]}" title="${esc(seen.get(c))} ${KIND_KO[AB.kitKind] || ""}">`
      : `<i class="kno" title="${esc(seen.get(c))}: 유니폼 그림이 아직 없어요 (게임에서 구단 화면을 한 번 열면 모여요)">?</i>`).join("")
      + (seen.size > 4 ? `<b class="kmore">+${seen.size - 4}</b>` : "");
  }, 150);
}
function renderABSum() {
  try { renderABKitThumbs(); renderKitSave(); } catch (_) { /* 무시 */ }
  const n = abTargets().length;
  $("#abPickSum").textContent = `지금 목록 ${AB.people.length}명 중 ${n}명${AB.total > AB.max ? ` · 목록이 ${AB.total.toLocaleString()}명이라 앞 ${AB.max}명만 보여요` : ""}`;
  renderABCost();
}
$$("#abTask button").forEach((b) => b.onclick = () => { if (b.disabled) return; AB.task = b.dataset.v; renderABOpts(); renderABPeople(); });
$$("#abKitKind button").forEach((b) => b.onclick = () => {
  if (b.dataset.v === "none") { $("#abKit").checked = false; AB.kitNum = ""; }
  else { $("#abKit").checked = true; AB.kitKind = b.dataset.v; }
  renderABOpts();
});

$("#abKitOther").onclick = () => {
  KIT_PICK_CB = (x, kind) => {
    if (x.file) { AB.kitFile = x.file; AB.kitFileImg = x.kits.home; AB.kitNum = ""; $("#abKit").checked = true; renderABOpts(); return; }
    AB.kitNum = x.num; AB.kitNumKind = kind; AB.kitNumImg = x.kits[kind]; AB.kitNumName = x.name || `유니폼 ${x.num}번`;
    AB.kitFile = ""; AB.kitFileImg = "";
    $("#abKit").checked = true; renderABOpts();
  };
  $("#kitQ").value = ""; $("#kitModal").classList.add("on"); renderKitGrid(); setTimeout(() => $("#kitQ").focus(), 50);
};
$("#abKit").onchange = renderABOpts;
$("#abEngine").onchange = abPrice;
$("#abAll").onclick = () => { AB.sel = new Set(AB.people.map((p) => p.uid)); renderABPeople(); };
$("#abNone").onclick = () => { AB.sel.clear(); renderABPeople(); };
$("#abNoFace").onclick = () => { AB.sel = new Set(AB.people.filter((p) => !p.has_face).map((p) => p.uid)); renderABPeople(); };
$("#btnAB").onclick = () => { AB.preselect = SEL.size ? [...SEL.keys()] : null; openAB(); };
$("#btnRefresh").onclick = () => { doSearch(false); toast("목록을 다시 읽었어요.", "ok", 1500); };
$("#abRefresh").onclick = async () => {
  const keep = new Set(AB.sel), old = new Set(AB.people.map((p) => p.uid));
  await showABSetup();
  AB.sel = new Set(AB.people.filter((p) => keep.has(p.uid) || !old.has(p.uid)).map((p) => p.uid));
  renderABPeople();
};
$("#abX").onclick = () => $("#abClose").click();
$("#abClose").onclick = () => {
  $("#abModal").classList.remove("on"); stopABPoll(); AB.preselect = null;
  // 창을 닫으면 그리던 건 바로 멈추고, 그림도구도 꺼서 메모리를 돌려준다
  call("batch_stop").then(() => call("drawtool_stop", true));
};
$("#abGo").onclick = async () => {
  const list = abTargets(), pr = AB.price || {};
  if (!list.length) return;
  const prev = await call("batch_status");
  if (prev && prev.running) await call("batch_stop");
  const left = prev ? prev.counts.done : 0;
  if (left && !await confirmBox("새로 그리기", `지난번 그림 ${left}장이 지워져요. 대기열에 넣을 게 있으면 먼저 '보러 가기'에서 넣어 주세요.\n\n지우고 새로 그릴까요?`, "지우고 시작", true)) return;
  if (pr.kind === "paid" && !await confirmBox("요금 확인", `${list.length}명을 그려요. 예상 요금은 약 ${won(pr.won * list.length)}원이에요.\n\n요금은 API 키에 연결한 결제에서 빠져나가요. 시작할까요?`, "시작")) return;
  if (!await abTplCheck()) return;
  AB.freeWarned = false; AB.limitWarned = false;
  const r = await call("batch_start", list, AB.task, { site: $("#abWebSite").value, local_model: AB.localModel || "std", engine: abEngId(), kit_kind: AB.kitKind, use_kit: $("#abKit").checked, ref: $("#abRef").checked, extra: "", action: $("#abAction").value, banner: "none", deco: {}, kit_num: AB.kitNum, kit_num_kind: AB.kitNumKind, kit_file: AB.kitFile || "" });
  if (!r) return;
  if (r.error === "need_key") { toast("연결 정보가 없어요. 설정에서 넣어 주세요.", "err"); $("#abModal").classList.remove("on"); openSettings(r.engine); return; }
  if (r.skipped) toast(`지금 사진이 없는 ${r.skipped}명은 빼고 그려요.`, "info", 3500);
  AB.thumbs = {}; AB.ver = {}; AB.pick.clear();
  if (r.web) { AB.wi = 0; showABWeb(); return; }
  showABRun(await call("batch_status"));
};
/* ---------------- 웹사이트로 한 명씩 */
function renderABWebSet() {
  const ws = $("#abWebSite"), cur = ws.value || S.settings.web_site || "web_gemini";
  ws.innerHTML = S.ai.filter((a) => a.group === "free_web").map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
  ws.value = [...ws.options].some((o) => o.value === cur) ? cur : "web_gemini";
}
$("#abWebSite").onchange = () => { S.settings.web_site = $("#abWebSite").value; };

/* 프롬프트에 '누구인지' 칸이 없으면 (덧붙이는 칸인 줄 알고 통째로 바꾼 경우) 물어본다 */
const TPL_NEED = { api_face: "subject", api_gunzo: "subject", api_kit: "kit_text", local_face: "person", local_gunzo: "person", local_kit: "outfit" };
async function abTplCheck() {
  const key = abTplKey(), need = TPL_NEED[key];
  if (!need) return true;
  const ta = $("#abWebTpl");
  let text, def;
  if (AB.tplKey === key && ta.dataset.loaded) { text = ta.value; def = AB.tplDefault || ""; }
  else { const r = await call("prompt_tpl", key); if (!r || r.error) return true; text = r.text; def = r.default; }
  if (!text.trim() || text.includes("{" + need + "}")) return true;
  const ok = await confirmBox("프롬프트를 확인해 주세요",
    `지금 프롬프트에는 {${need}} 칸이 없어서, AI가 누구를 어떻게 그릴지 몰라요.\n\n지금 프롬프트:\n"${text.trim().slice(0, 200)}"\n\n원래 프롬프트 뒤에 이 말을 덧붙여서 그릴까요?`,
    "원래 프롬프트에 덧붙이기", false, "그대로 그리기");
  if (!ok) return true;
  const merged = def.trim() + " " + text.trim();
  clearTimeout(tplTimer);
  await call("prompt_tpl_set", key, merged);
  if (key === "api_face") S.settings.prompt_template = merged;
  if (AB.tplKey === key) ta.value = merged;
  toast("원래 프롬프트에 덧붙였어요. ③ 프롬프트에서 고칠 수 있어요.", "ok", 4000);
  return true;
}

/* ---------------- 기본 프롬프트 (도구 + 결과물마다 따로) */
const TPL_TASK = { face: "증명사진", kit: "유니폼만", gunzo: "건조" };
function abTplKey() {
  const e = abEngId();
  if (!e) return "";
  return (e === "local" ? "local_" : "api_") + (AB.task || "face");
}
let tplTimer = 0;
async function loadABTpl() {
  const key = abTplKey(), ta = $("#abWebTpl");
  if (AB.tplKey === key && ta.dataset.loaded) return;
  clearTimeout(tplTimer); AB.tplKey = key; delete ta.dataset.loaded;
  if (!key) { ta.value = ""; ta.disabled = true; $("#abTplWhat").textContent = ""; $("#abTplVars").innerHTML = ""; $("#abTplHint").hidden = false; return; }
  const r = await call("prompt_tpl", key);
  if (!r || r.error || AB.tplKey !== key) return;
  AB.tplDefault = r.default;
  ta.value = r.text; ta.disabled = false; ta.dataset.loaded = "1";
  $("#abTplHint").hidden = true;
  $("#abTplWhat").textContent = `· ${key.startsWith("local") ? "내 PC" : "API·웹사이트"} ${TPL_TASK[AB.task] || ""}`;
  $("#abTplVars").innerHTML = `<span class="hint">칸을 누르면 넣어져요 · 사람마다 값이 들어가요</span>` +
    r.vars.map(([k, t]) => `<button class="tv" data-v="{${k}}" title="${esc(t)}">{${k}} <small>${esc(t)}</small></button>`).join("");
  $$("#abTplVars .tv").forEach((b) => b.onclick = () => {
    const v = b.dataset.v, a = ta.selectionStart ?? ta.value.length, z = ta.selectionEnd ?? a;
    ta.value = ta.value.slice(0, a) + v + ta.value.slice(z); ta.focus(); ta.selectionStart = ta.selectionEnd = a + v.length;
    ta.dispatchEvent(new Event("input"));
  });
}
$("#abWebTpl").addEventListener("input", () => {
  const key = AB.tplKey; if (!key) return;
  clearTimeout(tplTimer);
  tplTimer = setTimeout(() => {
    call("prompt_tpl_set", key, $("#abWebTpl").value);
    if (key === "api_face") S.settings.prompt_template = $("#abWebTpl").value.trim() === (AB.tplDefault || "").trim() ? "" : $("#abWebTpl").value.trim();
  }, 600);
});
$("#abWebTplReset").onclick = () => {
  if (!AB.tplKey) return;
  $("#abWebTpl").value = AB.tplDefault || "";
  call("prompt_tpl_set", AB.tplKey, "");
  if (AB.tplKey === "api_face") S.settings.prompt_template = "";
  toast("처음 프롬프트로 돌렸어요", "info", 1500);
};

function abWebSet(on) {
  ["#abWSkip", "#abWPrev", "#abWNext", "#abWDone"].forEach((k) => $(k).hidden = !on);
  $("#abWeb").hidden = !on;
}
async function showABWeb() {
  stopABPoll();
  $("#abSetup").hidden = true; $("#abRun").hidden = true; $("#abGo").hidden = true; abStepBtnsOff();
  ["#abNew", "#abStop", "#abResume", "#abSelAll", "#abQueue", "#abClearAll"].forEach((k) => $(k).hidden = true);
  abWebSet(true);
  const st = await call("batch_status");
  if (!st) return;
  AB.items = st.items;
  if (AB.wi == null || AB.wi >= st.items.length) {
    const k = st.items.findIndex((i) => i.status !== "done");
    AB.wi = k < 0 ? 0 : k;
  }
  $("#abSum").textContent = "웹사이트 · 한 명씩";
  $("#abNote").textContent = "그림을 붙여넣으면 다음 사람으로 넘어가요.";
  renderABWeb();
}
async function renderABWeb() {
  const items = AB.items, i = AB.wi, it = items[i];
  const done = items.filter((x) => x.status === "done").length;
  $("#abWList").innerHTML = `<div class="wcnt">${done} / ${items.length} 다 됨</div>` + items.map((x, k) => `<div class="wrow2 ${k === i ? "now" : ""} ${x.status}" data-k="${k}"><span class="nm">${esc(x.name)}</span><span class="st">${x.status === "done" ? "다 됨" : k === i ? "지금" : ""}</span></div>`).join("");
  $$("#abWList .wrow2").forEach((r) => r.onclick = () => { AB.wi = +r.dataset.k; renderABWeb(); });
  $("#abWPrev").disabled = i <= 0;
  $("#abWNext").disabled = i >= items.length - 1;
  $("#abWDone").textContent = done ? `결과 보기 (${done}장)` : "결과 보기";
  $("#abWDone").disabled = !done;
  if (!it) return;
  ["#abW1", "#abW2", "#abW3"].forEach((k) => $(k).classList.remove("on", "ok"));
  const info = await call("batch_web_info", it.id);
  if (!info || AB.items[AB.wi] !== it) return;
  AB.wInfo = info;
  $("#abWPrompt").value = info.prompt;
  $("#abW1").hidden = !info.files;
  $("#abW1t").textContent = info.files > 1 ? `사진 ${info.files}장(얼굴·유니폼)이 같이 들어가요 · 사이트 입력칸에 Ctrl+V` : "사이트 입력칸에 Ctrl+V";
  $(info.files ? "#abW1" : "#abW2").classList.add("on");
  $("#abWRefs").innerHTML = info.thumbs.map((t, k) => `<div><span>${k === 0 && AB.task !== "kit" ? "참고 사진" : k === 0 ? "선수 사진" : "유니폼"}</span><img src="${t}"></div>`).join("");
  const wd = $("#abWDrop");
  wd.classList.toggle("has", it.status === "done");
  wd.style.backgroundImage = "";
  if (it.status === "done") {
    const r = await call("batch_thumbs", [it.id]);
    if (r && r.thumbs[it.id]) wd.style.backgroundImage = `url("${r.thumbs[it.id]}")`;
  }
}
$("#abWCopyPhoto").onclick = async () => {
  const it = AB.items[AB.wi]; if (!it) return;
  const r = await call("batch_web_copy_photo", it.id);
  if (!r) return;
  if (!AB.webOpened) { AB.webOpened = true; call("batch_web_open"); }
  toast(r.clip ? "사진을 복사했어요. 사이트 입력칸을 누르고 Ctrl+V 하세요." : "복사가 안 돼서 사진 폴더를 열었어요. 입력칸에 끌어다 놓아 주세요.", r.clip ? "ok" : "warn", 3500);
  $("#abW1").classList.replace("on", "ok"); $("#abW2").classList.add("on");
};
$("#abWCopyPrompt").onclick = async () => {
  const it = AB.items[AB.wi]; if (!it) return;
  await copyText($("#abWPrompt").value);
  if (!AB.webOpened) { AB.webOpened = true; call("batch_web_open"); }
  toast("프롬프트를 복사했어요. 사진 뒤에 Ctrl+V 하고 보내세요.", "ok", 3000);
  $("#abW2").classList.remove("on"); $("#abW2").classList.add("ok"); $("#abW3").classList.add("on");
};
$("#abWPrompt").addEventListener("change", () => { const it = AB.items[AB.wi]; if (it) call("batch_web_set_prompt", it.id, $("#abWPrompt").value); });
async function abWebPut(dataUrl) {
  const it = AB.items[AB.wi]; if (!it) return;
  busy(true, "그림 받는 중…");
  const r = await call("batch_web_paste", it.id, dataUrl || "");
  busy(false);
  if (!r) return;
  if (r.error) { toast(r.error, "err", 4000); return; }
  AB.items = r.items;
  toast(`${it.name} 그림을 받았어요.`, "ok", 1800);
  const nx = AB.items.findIndex((x, k) => k > AB.wi && x.status !== "done");
  if (nx >= 0) AB.wi = nx;
  renderABWeb();
}
$("#abWPasteBtn").onclick = () => abWebPut("");
document.addEventListener("paste", (e) => {
  if ($("#abWeb").hidden || !$("#abModal").classList.contains("on")) return;
  if (e.target.closest("textarea, input")) return;
  const f = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith("image/"));
  e.preventDefault(); e.stopPropagation();
  if (!f) { abWebPut(""); return; }
  const rd = new FileReader(); rd.onload = () => abWebPut(rd.result); rd.readAsDataURL(f.getAsFile());
}, true);
$("#abWDrop").addEventListener("dragover", (e) => { e.preventDefault(); $("#abWDrop").classList.add("drag"); });
$("#abWDrop").addEventListener("dragleave", () => $("#abWDrop").classList.remove("drag"));
$("#abWDrop").addEventListener("drop", (e) => {
  e.preventDefault(); e.stopPropagation(); $("#abWDrop").classList.remove("drag");
  const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith("image/"));
  if (!f) return;
  const rd = new FileReader(); rd.onload = () => abWebPut(rd.result); rd.readAsDataURL(f);
});
$("#abWDrop").onclick = () => abWebPut("");
$("#abWSkip").onclick = () => { if (AB.wi < AB.items.length - 1) { AB.wi++; renderABWeb(); } };
$("#abWPrev").onclick = () => { if (AB.wi > 0) { AB.wi--; renderABWeb(); } };
$("#abWNext").onclick = () => { if (AB.wi < AB.items.length - 1) { AB.wi++; renderABWeb(); } };
$("#abWDone").onclick = async () => { abWebSet(false); showABRun(await call("batch_status")); };

function showABRun(st) {
  abWebSet(false);
  $("#abSetup").hidden = true; $("#abRun").hidden = false; $("#abGo").hidden = true; abStepBtnsOff();
  ["#abNew", "#abSelAll", "#abQueue", "#abClearAll"].forEach((k) => $(k).hidden = false);
  $("#abNote").textContent = "다 그린 그림을 눌러 고르고 대기열에 넣어요.";
  renderABRun(st);
  startABPoll();
}
function startABPoll() { stopABPoll(); AB.timer = setInterval(pollAB, 1500); }
function stopABPoll() { if (AB.timer) clearInterval(AB.timer); AB.timer = 0; }
async function pollAB() {
  if (!$("#abModal").classList.contains("on")) { stopABPoll(); return; }
  const st = await call("batch_status");
  if (st) renderABRun(st);
  if (st && !st.running) stopABPoll();
  if (st) renderABRunLimit(st);
  if (st && !AB.freeWarned && st.items.some((i) => i.status === "fail" && (i.err || "").includes("무료 키로는"))) {
    AB.freeWarned = true;
    await call("batch_stop");
    if (await confirmBox("무료 키로는 그릴 수 없어요",
      "구글이 무료 API 키로는 이미지 그리기를 막아 두었어요 (한도 0).\n\n· 무료로 그리려면: 그리기 도구에서 '웹사이트(제미나이)'를 골라 주세요.\n· API로 그리려면: 구글 AI Studio에서 결제를 등록해 주세요.",
      "그리기 도구 다시 고르기", false, "닫기")) {
      $("#abNew").click();
      setTimeout(() => setABStep(1), 300);
    }
  }
}
async function renderABRunLimit(st) {
  const f = st.items.find((i) => i.status === "fail" && (i.err || "").includes("그림 한도를 다 썼어요"));
  if (!f || AB.limitWarned) return;
  AB.limitWarned = true;
  await call("batch_stop");                     // 남은 사람으로 사용량을 더 쓰지 않게 바로 멈춤
  if (await confirmBox("GPT 구독 그림 한도를 다 썼어요", f.err, "그리기 도구 다시 고르기", false, "닫기")) {
    $("#abNew").click();
    setTimeout(() => setABStep(1), 300);
  }
}
async function renderABRun(st) {
  AB.items = st.items; AB.running = st.running; AB.web = !!st.meta.web;
  $("#abResume").textContent = AB.web ? "이어서 붙여넣기" : "이어서 그리기";
  const need = st.items.filter((i) => i.ver && AB.ver[i.id] !== i.ver).map((i) => i.id);
  if (need.length) {
    const r = await call("batch_thumbs", need);
    if (r) for (const [k, v] of Object.entries(r.thumbs)) { AB.thumbs[k] = v; AB.ver[k] = st.items.find((i) => i.id === k).ver; }
  }
  const ids = new Set(st.items.map((i) => i.id));
  [...AB.pick].forEach((k) => { if (!ids.has(k)) AB.pick.delete(k); });
  const c = st.counts, tot = st.items.length, fin = c.done + c.fail;
  $("#abFill").style.width = tot ? `${fin / tot * 100}%` : "0";
  const task = { face: "증명사진", kit: "유니폼만 바꾸기", gunzo: "건조" }[st.meta.task] || "";
  const lp = st.meta.local_progress || {};
  const warm = st.paused ? " · FM27이 켜져 있어서 쉬는 중 (게임을 끄면 이어서 그려요)"
    : st.meta.local_state === "loading" ? " · 그림도구 켜는 중 (처음 1~2분)"
    : lp.steps ? ` · 그리는 중 ${lp.step}/${lp.steps}단계 · ${lp.secs || 0}초째` : "";
  const spent = st.meta.won && st.meta.spent ? ` · 이번에 ${st.meta.spent}장, 약 ${won(st.meta.won * st.meta.spent)}원` : "";
  $("#abProgText").textContent = `${task}${spent}${warm} · ${c.done}명 완료${c.fail ? ` · 실패 ${c.fail}` : ""}${c.wait + c.running ? ` · 남은 ${c.wait + c.running}명` : ""}${st.running ? "" : c.wait ? " · 멈춤" : " · 끝"}`;
  $("#abSum").textContent = tot ? `${tot}명` : "";
  const lw = $("#abLocalWarn"), lon = st.meta.engine === "local" && st.meta.local_state && st.meta.local_state !== "off";
  lw.hidden = !lon;
  if (lon) {
    lw.innerHTML = `<span>⚠ ${esc(DT_WARN)}</span><button class="btn sm" id="abDtOff">${st.running ? "멈추고 그림도구 끄기" : "그림도구 끄기"}</button>`;
    $("#abDtOff").onclick = async () => {
      if (AB.running) await call("batch_stop");      // 남은 사람은 더 안 그리고
      await dtStop(); pollAB(); startABPoll();
    };
  }
  $("#abStop").hidden = !st.running;
  $("#abResume").hidden = st.running || !c.wait;
  const g = $("#abResults");
  g.innerHTML = st.items.map((it, i) => {
    const im = it.status === "done" ? `<img src="${AB.thumbs[it.id] || ""}">` : it.status === "running" ? `<div class="spin" style="margin:0"></div>` : it.status === "fail" ? esc(it.err || "실패") : "기다리는 중";
    return `<div class="abp ${it.status}${AB.pick.has(it.id) ? " on" : ""}" data-i="${i}">${it.status === "done" ? '<span class="ck"></span>' : ""}
      <div class="im">${im}</div><div class="nm">${esc(it.name)}</div><div class="sb">${esc(it.club || "")}</div>
      <div class="acts">${it.status === "done" ? `<button data-a="big" title="크게 보기 · 지금 사진과 비교">크게</button>` : ""}${it.status !== "running" ? `<button data-a="again" title="다시 그리기">↻ 다시</button>` : ""}<button data-a="drop" title="빼기">✕</button></div></div>`;
  }).join("") || `<div class="empty" style="grid-column:1/-1">비어 있어요.</div>`;
  $$(".abp", g).forEach((el) => {
    const it = st.items[+el.dataset.i];
    el.onclick = (e) => {
      const a = e.target.closest("button")?.dataset.a;
      if (a === "again") { abAgain([it.id]); return; }
      if (a === "drop") { abDrop([it.id]); return; }
      if (a === "big") { openABBig(it); return; }
      if (it.status !== "done") return;
      AB.pick.has(it.id) ? AB.pick.delete(it.id) : AB.pick.add(it.id);
      el.classList.toggle("on"); abQueueBtn();
    };
  });
  abQueueBtn();
}
function abQueueBtn() {
  const n = AB.items.filter((i) => i.status === "done" && AB.pick.has(i.id)).length;
  $("#abQueue").disabled = !n;
  $("#abQueue").textContent = n ? `${n}명 대기열에 넣기` : "고른 것 대기열에 넣기";
}
async function abAgain(ids) {
  const st = await call("batch_again", ids);
  if (st) { ids.forEach((k) => { delete AB.ver[k]; AB.pick.delete(k); }); renderABRun(st); startABPoll(); }
}
async function abDrop(ids) {
  const st = await call("batch_drop", ids);
  if (st) renderABRun(st);
}
async function openABBig(it) {
  AB.big = it;
  const r = await call("batch_big", it.id);
  if (!r || r.error) return;
  $("#abBigName").textContent = r.name;
  $("#abBefore").innerHTML = r.before ? `<img src="${r.before}">` : `<div class="none">사진 없음</div>`;
  $("#abAfter").innerHTML = `<img src="${r.img}">`;
  $("#abPrompt").textContent = r.prompt || "";
  $("#abBig").classList.add("on");
}
$("#abBigX").onclick = () => $("#abBig").classList.remove("on");
$("#abBigAgain").onclick = () => { $("#abBig").classList.remove("on"); if (AB.big) abAgain([AB.big.id]); };
$("#abBigDrop").onclick = () => { $("#abBig").classList.remove("on"); if (AB.big) abDrop([AB.big.id]); };
$("#abStop").onclick = async () => { await call("batch_stop"); toast("멈췄어요.", "info", 1800); };
$("#abResume").onclick = async () => { if (AB.web) { AB.wi = null; showABWeb(); return; } const st = await call("batch_resume"); if (st) { renderABRun(st); startABPoll(); } };
$("#abSelAll").onclick = () => { AB.items.filter((i) => i.status === "done").forEach((i) => AB.pick.add(i.id)); abQueueBtn(); $$("#abResults .abp.done").forEach((e) => e.classList.add("on")); };
$("#abClearAll").onclick = async () => {
  const items = AB.items || [];
  if (!items.length) { showABSetup(); return; }
  if (!await confirmBox("전부 지우기", `그리던 것과 다 그린 그림 ${items.length}개를 모두 지울까요?\n대기열에 넣은 건 그대로 있어요.`, "전부 지우기", true)) return;
  if (AB.running) { await call("batch_stop"); await new Promise((r) => setTimeout(r, 800)); }
  await call("batch_drop", items.map((i) => i.id));
  AB.pick.clear();
  toast("모두 지웠어요.", "ok", 1800);
  showABSetup();
};
$("#abNew").onclick = () => showABSetup();      // 결과는 그대로 두고 설정 화면으로
$("#abQueue").onclick = async () => {
  const ids = AB.items.filter((i) => i.status === "done" && AB.pick.has(i.id)).map((i) => i.id);
  if (!ids.length) return;
  $("#abQueue").disabled = true;
  const r = await call("batch_to_queue", ids);
  if (!r) return;
  S.queue = r.queue; renderQueue();
  toast(`${r.count}명을 대기열에 넣었어요. 오른쪽 '한 번에 적용'을 누르면 게임에 들어가요.`, "ok", 3500);
  doSearch(true);
  if (!r.items.length) { stopABPoll(); $("#abModal").classList.remove("on"); }   // 다 넣었으면 첫 화면으로
  else renderABRun(r);
};

/* ---------------- 글씨 복사 (오른쪽 클릭) */
(() => {
  let menu = null;
  const close = () => { if (menu) { menu.remove(); menu = null; } };
  document.addEventListener("contextmenu", (e) => {
    const inp = e.target.closest("input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea");
    const cp = e.target.closest(".cp, .kv .v, .pvname, .pvtags");
    if (!inp && !cp) return;
    e.preventDefault(); close();
    const selTxt = inp ? inp.value.substring(inp.selectionStart, inp.selectionEnd) : String(window.getSelection());
    const items = [["복사", async () => {
      const t = selTxt || (inp ? inp.value : cp.innerText);
      const ok = await copyText(t);
      toast(ok ? "복사했어요" : "복사하지 못했어요", ok ? "ok" : "warn", 1500);
    }]];
    if (inp) {
      items.push(["붙여넣기", async () => {
        let t = "";
        try { const r = await window.pywebview.api.paste_text(); t = (r && r.text) || ""; } catch (_) { /* 아래 방식으로 */ }
        if (!t) { try { t = await navigator.clipboard.readText(); } catch (_) { /* 무시 */ } }
        if (!t) { toast("붙여넣을 글자가 없어요.", "warn", 1500); return; }
        inp.focus(); inp.setRangeText(t, inp.selectionStart, inp.selectionEnd, "end"); inp.dispatchEvent(new Event("input", { bubbles: true }));
      }]);
      items.push(["모두 선택", () => { inp.focus(); inp.select(); }]);
    } else {
      items.push(["모두 선택", () => { const r = document.createRange(); r.selectNodeContents(cp); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }]);
    }
    menu = document.createElement("div"); menu.className = "ctxm";
    items.forEach(([t, f]) => { const b = document.createElement("button"); b.textContent = t; b.onclick = () => { close(); f(); }; menu.appendChild(b); });
    document.body.appendChild(menu);
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.min(e.clientX, innerWidth - w - 6) + "px";
    menu.style.top = Math.min(e.clientY, innerHeight - h - 6) + "px";
  });
  document.addEventListener("mousedown", (e) => { if (menu && !menu.contains(e.target)) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  window.addEventListener("blur", close);
})();


// ------------------------------------------------------------------ 외모 고치기 (AI로 그리기 사람 카드)
const LK = { who: null, opts: null, now: {}, touched: {} };
const LK_SKIN = ["#f6dcc8", "#ecc4a4", "#d9a77f", "#c08a5f", "#9a6640", "#6e4528", "#43281a"];
async function openLook(p) {
  const r = await call("look_get", p.uid);
  if (!r || r.error) { toast((r && r.error) || "외모를 못 불러왔어요"); return; }
  LK.who = p; LK.opts = r.opts; LK.now = r.now || {}; LK.touched = {};
  $("#lookName").textContent = p.name || p.uid;
  $("#lookKnown").textContent = r.known ? "게임 외모 기록을 바탕으로 보여 줘요. 틀린 것만 고치면 돼요." : "게임 외모 기록이 없어요. 고르지 않은 칸은 사진에서 추정하거나 비워 둬요.";
  renderLook();
  $("#lookPop").classList.add("on");
}
function renderLook() {
  const o = LK.opts, v = { ...LK.now, ...LK.touched };
  const chips = (key, list) => list.map(([k, t]) => `<button class="chip${v[key] === k ? " on" : ""}" data-k="${key}" data-v="${esc(String(k))}">${esc(t)}</button>`).join("");
  const skinIdx = v.skin == null ? -1 : o.skin.reduce((b, s, i) => Math.abs(s - v.skin) < Math.abs(o.skin[b] - v.skin) ? i : b, 0);
  $("#lookBody").innerHTML = `
    <div class="lkrow"><span>인종</span><div class="chips">${chips("ethnic", o.ethnic)}</div></div>
    <div class="lkrow"><span>피부색</span><div class="chips">${o.skin.map((s, i) => `<button class="sw${i === skinIdx ? " on" : ""}" data-k="skin" data-v="${s}" style="background:${LK_SKIN[i]}" title="${i + 1}/7"></button>`).join("")}</div></div>
    <div class="lkrow"><span>머리 길이</span><div class="chips">${chips("hair_len", o.hair_len)}</div></div>
    <div class="lkrow"><span>머리색</span><div class="chips">${chips("hair_col", o.hair_col)}</div></div>
    <div class="lkrow"><span>머리 모양</span><div class="chips">${chips("hair_style", o.hair_style)}</div></div>
    <div class="lkrow"><span>수염</span><div class="chips">${chips("beard", o.beard)}</div></div>`;
  $$("#lookBody [data-k]").forEach((b) => b.onclick = () => {
    const k = b.dataset.k; let val = b.dataset.v;
    if (k === "ethnic" || k === "skin") val = +val;
    LK.touched[k] = val; renderLook();
  });
}
function lookTargets() { return [LK.who.uid]; }
function lookApply(items) {
  for (const p of AB.people) { const x = items[p.uid]; if (x) { p.look = x.look; p.look_ed = x.look_ed; } }
  renderABPeople();
}
$("#lookOk").onclick = async () => {
  if (!Object.keys(LK.touched).length) { $("#lookPop").classList.remove("on"); return; }
  const r = await call("look_set", lookTargets(), LK.touched);
  if (r && r.items) { lookApply(r.items); toast("외모를 고쳤어요. 다음 그림부터 이대로 그려요"); }
  $("#lookPop").classList.remove("on");
};
$("#lookReset").onclick = async () => {
  const r = await call("look_set", lookTargets(), null);
  if (r && r.items) { lookApply(r.items); toast("원래 외모로 돌렸어요"); }
  $("#lookPop").classList.remove("on");
};
$("#lookX").onclick = () => $("#lookPop").classList.remove("on");


/* ---------------- AI로 그리기 단계: 1 도구 → 2 결과물·사람 → 3 프롬프트·사람 */
function abStepBtnsOff() { $("#abPrevStep").hidden = true; $("#abNextStep").hidden = true; }
function setABStep(n) {
  if (n > 1 && !abEngId()) n = 1;
  AB.step = n;
  $("#abSetup").dataset.step = n;
  $$("#abSteps button").forEach((b) => { const s = +b.dataset.s; b.classList.toggle("on", s === n); b.classList.toggle("done", s < n); });
  $("#abPrevStep").hidden = n === 1;
  $("#abNextStep").hidden = n === 3;
  $("#abGo").hidden = n !== 3;
  updABStepBtns();
  if (n === 3) loadABTpl();
  tourMaybe(n === 1 ? "ab" : n === 2 ? "ab2" : "ab3", 450);
}
function updABStepBtns() {
  if ($("#abSetup").hidden) return;
  const nx = $("#abNextStep"), eng = abEngId();
  if (AB.step === 1) { nx.disabled = !eng; nx.textContent = eng ? "다음 · 결과물 고르기 ›" : "그리기 도구를 골라 주세요"; }
  else if (AB.step === 2) { const n = abTargets().length; nx.disabled = !n; nx.textContent = n ? `다음 · 프롬프트 확인 (${n}명) ›` : "그릴 사람을 골라 주세요"; }
  $$("#abSteps button").forEach((b) => b.disabled = +b.dataset.s > 1 && !eng);
}
$("#abNextStep").onclick = () => setABStep((AB.step || 1) + 1);
$("#abPrevStep").onclick = () => setABStep((AB.step || 1) - 1);
$$("#abSteps button").forEach((b) => b.onclick = () => setABStep(+b.dataset.s));


/* ================================================================== 화면 설명 (튜토리얼) */
// 화면마다 처음 한 번 보여 주고, ? 버튼으로 다시 본다. el: 비출 곳(없거나 안 보이면 가운데에 말풍선만)
const TOURS = {
  main: [
    { el: ".btool", t: "사람 찾기", d: "선수·스태프·감독을 고르고 이름이나 팀으로 찾아요.<br><b>내 팀</b>을 누르면 내가 맡은 팀만 보여요." },
    { el: "#bgrid .pcard2", t: "카드", d: "카드 아래에 지금 상태가 보여요: <b>내 사진</b> · <b>사진 없음</b> · <b>다른 페이스팩</b>.<br>카드를 누르면 편집 화면으로 가요. <b>Ctrl·Shift 클릭</b>이나 <b>끌어서</b> 여러 명을 고를 수 있고, 사진 파일을 카드에 끌어다 놓으면 바로 대기열에 들어가요." },
    { el: ".uidf", t: "UID로 바로 가기", d: "게임 프로필의 UID를 알면 여기에 넣고 Enter. 바로 그 사람 편집으로 가요." },
    { el: "#btnAB", t: "AI로 그리기", d: "사진이 없는 선수도 <b>AI가 얼굴을 그려</b> 줘요.<br>카드를 여러 명 골라 놓고 누르면 그 사람들만 그려요." },
    { el: "#btnBulk", t: "대량 변경", d: "사진 파일이 이미 있으면 <b>파일 이름을 선수 이름으로</b> 맞춰서 폴더째 한 번에 넣어요." },
    { el: "#btnApply", t: "대기열 → 한 번에 적용", d: "바꾼 사진은 먼저 오른쪽 <b>대기열</b>에 모여요.<br><b>한 번에 적용</b>을 누르면 게임에 들어가요. FM27을 껐다 켜면 보여요. (플러그인이 있으면 바로)" },
    { el: ".badges", t: "상태 점", d: "세이브 · FM27 · 플러그인 상태예요. <b>초록</b>이면 준비 끝. 누르면 자세히 보고 고칠 수 있어요." },
    { el: '.tourq[data-tour="main"]', t: "다시 보기", d: "이 설명은 화면마다 있는 <b>?</b> 버튼으로 언제든 다시 볼 수 있어요." },
  ],
  ab: [
    { el: "#abSteps", t: "세 단계", d: "<b>① 그리기 도구</b> → <b>② 결과물 · 그릴 사람</b> → <b>③ 프롬프트</b> 순서로 가요. 위 단계 이름을 눌러 옮겨 갈 수도 있어요." },
    { el: "#abEngCards", t: "그리기 도구", d: "무료·유료와 <b>품질</b>이 적혀 있어요.<br>· <b>내 PC</b>: 내 그래픽카드로 무제한 (설치 필요)<br>· <b>웹사이트</b>: 제미나이 웹에 한 명씩 붙여넣기 (무료)<br>· <b>API</b>: 키를 넣으면 알아서 쭉 (유료, 품질 최고)" },
    { el: "#abEngCards .enghelp", t: "? 설명", d: "카드의 <b>?</b>를 누르면 그 도구의 장단점과 설치 방법이 나와요." },
    { el: "#abNextStep", t: "다음으로", d: "도구를 고르면 <b>다음</b>을 눌러 주세요." },
  ],
  ab2: [
    { el: "#abTask", t: "결과물", d: "<b>증명사진</b>: 새 얼굴 · <b>유니폼만</b>: 지금 사진의 옷만 바꾸기 · <b>건조</b>: 경기 중 모습" },
    { el: ".abkitgrid", t: "유니폼", d: "각자 구단 유니폼을 입혀요. 오른쪽에 입힐 유니폼이 보여요.<br>다른 걸 입히려면 <b>다른 유니폼 고르기</b>. 그림이 없는 구단은 게임에서 그 구단 화면을 한 번 열면 모여요." },
    { el: "#abPeople", t: "그릴 사람", d: "눌러서 고르고 빼요. 이름 밑의 <b>외모 줄</b>을 누르면 인종·피부·머리를 고칠 수 있어요. 틀린 사람만 고치면 돼요." },
  ],
  ab3: [
    { el: "#abTplSec", t: "프롬프트", d: "AI에게 보낼 글이에요. 바로 고칠 수 있어요.<br><b>{name}</b> 같은 칸에는 사람마다 이름·외모·유니폼이 들어가요. 아래 칸 버튼을 누르면 넣어져요. <b>처음대로</b>로 되돌려요." },
    { el: "#abGo", t: "시작", d: "누르면 그리기 시작. 다 그리면 마음에 드는 걸 골라 <b>대기열에 넣기</b>. 창을 닫으면 멈춰요." },
  ],
  bulk: [
    { el: "#bulkHelp", t: "파일 이름 = 선수 이름", d: "사진 파일 이름을 <b>목록에 보이는 이름 그대로</b> 지어 주세요. 폴더를 고르거나 사진을 끌어다 놓으면 알아서 짝지어요." },
    { el: ".bulkopts", t: "자르기 · 꾸미기", d: "<b>얼굴 맞춤</b>: 얼굴을 찾아 가운데로 · <b>그대로</b>: 위쪽 기준으로만 자르기.<br>꾸미기를 <b>넣기</b>로 하면 이름 띠 같은 걸 다 같이 넣어요." },
    { el: "#bulkGo", t: "대기열에 넣기", d: "짝지어진 걸 확인하고 누르면 대기열로 가요. 애매한 건 한 번 물어봐요." },
  ],
  edit: [
    { el: "#stage", t: "사진", d: "사진을 <b>끌어다 놓거나</b> <b>Ctrl+V</b>로 붙여넣어요.<br>마우스 휠로 확대, 끌어서 위치를 맞춰요." },
    { el: ".ptools", t: "사진 도구", d: "<b>얼굴 맞춤</b>: 얼굴을 찾아 알아서 자르기 · <b>배경 제거</b>: 배경을 지워요." },
    { el: ".pvdeco", t: "꾸미기", d: "<b>이름 넣기</b>와 <b>둥근 모서리</b>. 왼쪽이 게임에 들어갈 모습이에요." },
    { el: ".aicard", t: "이 사람 AI로 그리기", d: "사진이 없으면 여기서 바로 AI로 그릴 수 있어요." },
    { el: "#btnAdd", t: "대기열에 추가", d: "다 됐으면 추가. <b>이전·다음</b> 버튼(Alt+←/→)으로 옆 선수로 넘어가요." },
  ],
  applied: [
    { el: "#agrid", t: "적용된 얼굴", d: "게임에 들어간 내 사진들이에요. 다음에 FM27을 켜면 보여요." },
    { el: "#btnConflict", t: "충돌 검사", d: "다른 페이스팩과 <b>같은 선수가 겹치는지</b> 봐요. 겹치면 어느 쪽이 보일지 알려 줘요." },
    { el: ".atool", t: "게임에서 빼기", d: "카드를 골라 <b>선택한 것 게임에서 빼기</b>를 누르면 원래 얼굴로 돌아가요." },
  ],
};
const TOUR = { name: "", i: 0, steps: [] };
function tourSeen(n) { return (S.settings.tours_seen || []).includes(n); }
function tourMark(n) {
  const l = S.settings.tours_seen || [];
  if (!l.includes(n)) { l.push(n); S.settings.tours_seen = l; call("set_option", "tours_seen", l); }
}
function tourMaybe(n, delay = 400) {
  if (!S.settings || tourSeen(n) || TOUR.name) return;
  setTimeout(() => { if (!tourSeen(n) && !TOUR.name) startTour(n); }, delay);
}
function startTour(n) {
  if (!TOURS[n]) return;
  TOUR.name = n; TOUR.i = 0; TOUR.steps = TOURS[n];
  let ov = $("#tour");
  if (!ov) {
    ov = document.createElement("div"); ov.id = "tour";
    ov.innerHTML = `<div class="tspot" id="tSpot"></div><div class="tbub" id="tBub"><div class="tcnt" id="tCnt"></div><b id="tT"></b><div id="tD"></div>
      <div class="tbtns"><button class="btn sm ghost" id="tSkip">건너뛰기</button><span class="grow"></span><button class="btn sm" id="tPrev">‹ 이전</button><button class="btn sm primary" id="tNext">다음 ›</button></div></div>`;
    document.body.appendChild(ov);
    $("#tSkip").onclick = endTour;
    $("#tPrev").onclick = () => { if (TOUR.i > 0) { TOUR.i--; showTourStep(); } };
    $("#tNext").onclick = () => { if (TOUR.i < TOUR.steps.length - 1) { TOUR.i++; showTourStep(); } else endTour(); };
    window.addEventListener("resize", () => { if (TOUR.name) showTourStep(); });
  }
  ov.classList.add("on");
  showTourStep();
}
function endTour() {
  if (TOUR.name) tourMark(TOUR.name);
  TOUR.name = "";
  const ov = $("#tour"); if (ov) ov.classList.remove("on");
}
function showTourStep() {
  const st = TOUR.steps[TOUR.i]; if (!st) return endTour();
  $("#tT").textContent = st.t; $("#tD").innerHTML = st.d;
  $("#tCnt").textContent = `${TOUR.i + 1} / ${TOUR.steps.length}`;
  $("#tPrev").disabled = TOUR.i === 0;
  $("#tNext").textContent = TOUR.i === TOUR.steps.length - 1 ? "끝" : "다음 ›";
  const el = st.el ? document.querySelector(st.el) : null;
  const spot = $("#tSpot"), bub = $("#tBub");
  let r = el ? el.getBoundingClientRect() : null;
  if (r && (r.width < 2 || r.height < 2)) r = null;
  if (el && r) { el.scrollIntoView({ block: "nearest", inline: "nearest" }); r = el.getBoundingClientRect(); }
  const W = innerWidth, H = innerHeight, pad = 6;
  if (!r) {
    spot.style.cssText = `left:${W / 2}px;top:${H / 2}px;width:0;height:0`;
    bub.style.left = `${(W - 380) / 2}px`; bub.style.top = `${H / 2 - 90}px`;
    return;
  }
  const x = Math.max(4, r.left - pad), y = Math.max(4, r.top - pad);
  const w = Math.min(W - x - 4, r.width + pad * 2), h = Math.min(H - y - 4, r.height + pad * 2);
  spot.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
  const bw = 380, bh = bub.offsetHeight || 180;
  let bx, by;
  if (y + h + 12 + bh < H) { by = y + h + 12; bx = x; }                 // 아래
  else if (y - 12 - bh > 0) { by = y - 12 - bh; bx = x; }              // 위
  else if (x + w + 12 + bw < W) { bx = x + w + 12; by = y; }            // 오른쪽
  else { bx = x - 12 - bw; by = y; }                                   // 왼쪽
  bub.style.left = `${Math.max(10, Math.min(W - bw - 10, bx))}px`;
  bub.style.top = `${Math.max(10, Math.min(H - bh - 10, by))}px`;
}
document.addEventListener("keydown", (e) => {
  if (!TOUR.name) return;
  if (e.key === "Escape") { e.stopImmediatePropagation(); endTour(); }
  else if (e.key === "ArrowRight" || e.key === "Enter") { e.preventDefault(); $("#tNext").click(); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); $("#tPrev").click(); }
}, true);
document.addEventListener("click", (e) => {
  const b = e.target.closest(".tourq"); if (!b) return;
  e.stopPropagation();
  const n = b.dataset.tour === "ab" ? (AB.step === 3 ? "ab3" : AB.step === 2 ? "ab2" : "ab") : b.dataset.tour;
  startTour(n);
}, true);


/* ---------------- 내 컴퓨터의 유니폼 사진 (불러오기·붙여넣기·끌어다 놓기) */
function setKitMine(r) {
  if (!r) return;
  if (r.error) { toast(r.error, "err", 3500); return; }
  AB.kitFile = r.path; AB.kitFileImg = r.thumb; AB.kitNum = "";
  $("#abKit").checked = true; renderABOpts();
  toast("이 유니폼 사진을 모두에게 입혀요", "ok", 2000);
}
$("#abKitMine").onclick = async () => setKitMine(await call("kit_mine_pick"));
$("#abKitPaste").onclick = async () => setKitMine(await call("kit_mine_paste"));
(() => {
  const box = $("#abKitThumbs"); if (!box) return;
  box.title = "유니폼 사진을 여기에 끌어다 놓아도 돼요";
  box.addEventListener("dragover", (e) => { e.preventDefault(); box.classList.add("drop"); });
  box.addEventListener("dragleave", () => box.classList.remove("drop"));
  box.addEventListener("drop", (e) => {
    e.preventDefault(); e.stopPropagation(); box.classList.remove("drop");
    const f = [...(e.dataTransfer.files || [])].find((x) => /^image\//.test(x.type));
    if (!f) { toast("사진 파일만 넣을 수 있어요", "err"); return; }
    const rd = new FileReader();
    rd.onload = async () => setKitMine(await call("kit_mine_data", rd.result));
    rd.readAsDataURL(f);
  });
})();


/* ================================================================== 생성 구단 등록
   이름·UID·유니폼으로 구단을 등록하고, 구단 모르는 선수 묶음이나 선수를 잇는다. 기존 구단 이름 바꾸기도 */
const CL = { data: null, edit: null };
async function checkClubGroups() {
  const r = await call("club_info");
  if (!r || r.error) return;
  CL.data = r;
  if ($("#mClubs").classList.contains("on")) renderClubs();
}
function clubKitHtml(src, big) { return src ? `<img src="${src}">` : `<i>👕</i>`; }
function renderClubs() {
  const r = CL.data || { reg: [], groups: [], cands: [], renames: [] };
  const opts = (sel) => `<option value="">구단 고르기…</option>` + r.reg.map((x) => `<option value="${esc(x.id)}"${x.id === sel ? " selected" : ""}>${esc(x.name)}</option>`).join("");
  let h = "";
  // 1) 등록한 구단
  h += `<div class="clsec"><div class="clhead"><span class="lbl3">저장한 구단 유니폼</span><span class="grow"></span><button class="btn sm primary" id="clNew">＋ 구단 추가</button></div>`;
  if (!r.reg.length) h += `<div class="hint">아직 없어요. 에디터로 만든 구단을 등록하면 AI로 그리기의 '다른 유니폼 고르기'에 나오고, 선수를 이으면 그 선수들의 구단이 돼요.</div>`;
  h += `<div class="clregs">` + r.reg.map((x) => `<div class="clreg">${clubKitHtml(x.kit_thumb)}
      <div class="grow"><b>${esc(x.name)}</b><small>${x.uid ? "UID " + esc(x.uid) : "UID 없음"} · ${x.kit_src === "file" ? "내 사진 유니폼" : x.kit_src === "game" ? "게임 유니폼" : "유니폼 없음"} · 선수 ${x.players}명</small>
      ${x.people.length ? `<div class="clppl">${x.people.map((pp) => `<span>${esc(pp.name)}<a data-unlink="${esc(pp.key)}" title="빼기">✕</a></span>`).join("")}</div>` : ""}</div>
      <button class="btn sm ghost" data-edit="${esc(x.id)}">고치기</button><button class="btn sm ghost dangerl" data-del="${esc(x.id)}">지우기</button></div>`).join("") + `</div>`;
  // 등록 · 고치기 폼
  if (CL.edit) {
    const e = CL.edit;
    h += `<div class="clform2"><span class="lbl3">${e.id ? "구단 고치기" : "새 생성 구단"}</span>
      <div class="clrowf"><span>구단 이름</span><label class="field"><input id="clName" value="${esc(e.name || "")}" placeholder="예: 제네시스"></label></div>
      <div class="clrowf"><span>UID</span><label class="field"><input id="clUid" value="${esc(e.uid || "")}" placeholder="몰라도 돼요" inputmode="numeric"></label></div>
      <div class="hint">UID는 몰라도 돼요. 게임에서 이 구단 화면을 한 번 열면 아래 후보에 유니폼과 UID가 떠요. 누르면 채워져요.</div>
      ${r.cands.length ? `<div class="clcands">${r.cands.map((c) => `<button class="clcand" data-cuid="${esc(c.uid)}" data-cname="${esc(c.name)}" title="${esc(c.why)}">${clubKitHtml(c.kit)}<span><b>${esc(c.name || "이름 모름")}</b><small>UID ${esc(c.uid)} · ${esc(c.why)}</small></span></button>`).join("")}</div>` : ""}
      <div class="clrowf"><span>유니폼</span><div class="clkit">${clubKitHtml(e.kitThumb)}<div class="kitmine"><button class="btn sm ghost" id="clKitPick">📁 내 사진 불러오기</button><button class="btn sm ghost" id="clKitPaste">📋 붙여넣기</button>${e.kit ? `<button class="btn sm ghost" id="clKitClear">게임 유니폼 쓰기</button>` : ""}</div>
        <span class="hint">${e.kit ? "내 사진 유니폼을 써요." : "UID가 있으면 게임에서 모은 이 구단 유니폼을 써요."}</span></div></div>
      <div class="clbtns"><span class="grow"></span><button class="btn sm" id="clCancel">취소</button><button class="btn sm primary" id="clSave">${e.id ? "저장" : "등록"}</button></div></div>`;
  }
  h += `</div>`;
  // 2) 구단 모르는 선수 묶음
  if (r.groups.length) {
    h += `<div class="clsec"><span class="lbl3">구단 모르는 선수 묶음</span>
      <p class="hint">세이브에서 구단을 못 찾은 선수들을 팀별로 묶었어요 (에디터로 만든 생성 구단 선수가 보통 여기 모여요). 묶음마다 구단을 이어 주세요.</p>` +
      r.groups.map((g) => `<div class="clgroup${g.reg ? " done" : ""}"><div class="grow"><b>선수 ${g.count}명</b> <small class="hint">${esc(g.names.join(", "))}${g.count > g.names.length ? " …" : ""}</small></div>
        <select class="sel" data-group="${g.tid}">${opts(g.reg)}</select>
        <button class="btn sm ghost" data-newfor="${g.tid}" title="이 묶음으로 새 구단 등록">＋ 새 구단</button></div>`).join("") + `</div>`;
  }
  // 3) 선수 직접 잇기
  if (r.reg.length) {
    h += `<div class="clsec"><span class="lbl3">선수 직접 잇기</span>
      <div class="clform"><label class="field"><input id="clPFind" placeholder="선수 이름" autocomplete="off"></label><select class="sel" id="clPReg">${opts(r.reg[0].id)}</select></div><div id="clPFound"></div></div>`;
  }
  // 4) 이름 바꾸기
  h += `<div class="clsec"><span class="lbl3">기존 구단 이름 바꾸기</span>
    <p class="hint">기존 팀을 에디터로 고쳐 만든 구단은 원래 이름으로 나와요. 여기서 이름을 바꿔 주세요.</p>
    <div class="clform"><label class="field"><input id="clFind" placeholder="지금 보이는 구단 이름" autocomplete="off"></label></div><div id="clFound"></div>
    ${r.renames.length ? `<div class="clren">${r.renames.map((x) => `<div><span>UID ${esc(x.uid)} → <b>${esc(x.name)}</b></span><button class="btn sm ghost" data-unlink="${esc(x.key)}">되돌리기</button></div>`).join("")}</div>` : ""}</div>`;
  const body = $("#clubBody");
  body.innerHTML = h;
  const on = (sel, fn) => { const el = body.querySelector(sel); if (el) el.onclick = fn; };
  on("#clNew", () => { CL.edit = { id: "", name: "", uid: "", kit: "", kitThumb: "" }; renderClubs(); setTimeout(() => $("#clName").focus(), 30); });
  $$("[data-edit]", body).forEach((b) => b.onclick = () => { const x = r.reg.find((y) => y.id === b.dataset.edit); CL.edit = { id: x.id, name: x.name, uid: x.uid, kit: x.kit || "", kitThumb: x.kit_thumb }; renderClubs(); });
  $$("[data-del]", body).forEach((b) => b.onclick = async () => {
    if (!(await confirmBox("이 생성 구단을 지울까요?", "이어 둔 선수들은 원래대로 돌아가요.", "지우기", true))) return;
    await call("club_reg_del", b.dataset.del); afterClubChange();
  });
  $$("[data-unlink]", body).forEach((b) => b.onclick = async () => { await call("club_unlink", b.dataset.unlink); afterClubChange(); });
  $$(".clcand", body).forEach((b) => b.onclick = () => {
    CL.edit.uid = b.dataset.cuid; if (b.dataset.cname && !$("#clName").value.trim()) CL.edit.name = b.dataset.cname; else CL.edit.name = $("#clName").value;
    if (!CL.edit.kit) { const im = b.querySelector("img"); CL.edit.kitThumb = im ? im.src : ""; }
    renderClubs();
  });
  const keep = () => { CL.edit.name = $("#clName").value; CL.edit.uid = $("#clUid").value; };
  const kitSet = (k) => { if (!k) return; if (k.error) { toast(k.error, "err"); return; } keep(); CL.edit.kit = k.path; CL.edit.kitThumb = k.thumb; renderClubs(); };
  on("#clKitPick", async () => kitSet(await call("kit_mine_pick")));
  on("#clKitPaste", async () => kitSet(await call("kit_mine_paste")));
  on("#clKitClear", () => { keep(); CL.edit.kit = ""; CL.edit.kitThumb = ""; renderClubs(); });
  on("#clCancel", () => { CL.edit = null; renderClubs(); });
  on("#clSave", async () => {
    keep();
    const e = CL.edit;
    const res = await call("club_reg_save", e.id, e.name, e.uid, e.kit);
    if (!res || res.error) { toast((res && res.error) || "저장하지 못했어요", "err"); return; }
    if (e.forGroup != null) await call("club_link", "t:" + e.forGroup, res.id);
    CL.edit = null; toast(e.id ? "고쳤어요" : "등록했어요", "ok", 1500); afterClubChange();
  });
  $$("[data-group]", body).forEach((sel) => sel.onchange = async () => {
    const k = "t:" + sel.dataset.group;
    if (sel.value) await call("club_link", k, sel.value); else await call("club_unlink", k);
    afterClubChange();
  });
  $$("[data-newfor]", body).forEach((b) => b.onclick = () => { CL.edit = { id: "", name: "", uid: "", kit: "", kitThumb: "", forGroup: b.dataset.newfor }; renderClubs(); setTimeout(() => $("#clName").focus(), 30); });
  let pt = 0;
  const pf = body.querySelector("#clPFind");
  if (pf) pf.oninput = () => {
    clearTimeout(pt);
    pt = setTimeout(async () => {
      const l = await call("club_find_people", pf.value.trim()) || [];
      $("#clPFound").innerHTML = l.map((x) => `<div class="clrow"><span><b>${esc(x.name)}</b> <small class="hint">${esc(x.club || "무소속")}${x.age ? " · " + esc(x.age) : ""}</small></span><button class="btn sm" data-plink="${esc(x.uid)}">잇기</button></div>`).join("");
      $$("[data-plink]", $("#clPFound")).forEach((b) => b.onclick = async () => {
        const rid = $("#clPReg").value; if (!rid) { toast("구단을 골라 주세요", "err"); return; }
        await call("club_link", "p:" + b.dataset.plink, rid); toast("이었어요", "ok", 1200); afterClubChange();
      });
    }, 250);
  };
  let ft = 0;
  $("#clFind").oninput = () => {
    clearTimeout(ft);
    ft = setTimeout(async () => {
      const q = $("#clFind").value.trim();
      if (!q) { $("#clFound").innerHTML = ""; return; }
      const l = await call("clubs", q);
      $("#clFound").innerHTML = (l || []).slice(0, 8).map((c) => `<div class="clrow"><span><b>${esc(c.name)}</b> <small class="hint">UID ${esc(c.cuid)} · 선수 ${c.players}명</small></span>
        <label class="field"><input data-ren="${esc(c.cuid)}" placeholder="바꿀 이름"></label><button class="btn sm" data-renb="${esc(c.cuid)}">바꾸기</button></div>`).join("") || `<div class="hint">그런 구단이 없어요.</div>`;
      $$("[data-renb]", $("#clFound")).forEach((b) => b.onclick = async () => {
        const u = b.dataset.renb, res = await call("club_rename", u, $("#clFound").querySelector(`[data-ren="${u}"]`).value);
        if (!res || res.error) { toast((res && res.error) || "못 바꿨어요", "err"); return; }
        toast("이름을 바꿨어요", "ok", 1200); afterClubChange();
      });
    }, 250);
  };
}
async function afterClubChange() {
  await checkClubGroups();
  renderClubs();
  const st = await call("get_state"); if (st) S.people = st.people;
  if ($("#viewBrowse").classList.contains("on")) doSearch(true);
}
async function openClubs(newName) {
  await checkClubGroups();
  CL.edit = newName != null ? { id: "", name: newName, uid: "", kit: "", kitThumb: "" } : null;
  renderClubs(); $("#mClubs").classList.add("on");
}
$("#btnClubs2").onclick = () => openClubs();
$("#clubX").onclick = () => $("#mClubs").classList.remove("on");
$("#clubOk").onclick = () => $("#mClubs").classList.remove("on");
