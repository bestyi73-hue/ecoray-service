/* ECORAY Service - Supabase 로그인/권한 레이어
 * - 로그인 전에는 전체 화면 게이트로 사이트 내용을 가립니다.
 * - 실제 자료 접근 제어는 Supabase RLS + private Storage 정책이 담당합니다.
 * - service_role 키는 절대 브라우저 코드에 넣지 마세요.
 */
(function () {
  "use strict";

  var cfg = window.ECORAY_SUPABASE_CONFIG || {};
  var configured =
    cfg.url &&
    cfg.anonKey &&
    cfg.url.indexOf("YOUR_PROJECT_REF") === -1 &&
    cfg.anonKey.indexOf("YOUR_SUPABASE") === -1;
  var bucket = cfg.storageBucket || "materials";
  var supabase = null;
  var currentUser = null;
  var currentProfile = null;

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function isAdmin() { return currentProfile && currentProfile.role === "admin"; }

  function gate(html) {
    var old = document.getElementById("ecoray-auth-gate");
    if (old) old.remove();
    var el = document.createElement("div");
    el.id = "ecoray-auth-gate";
    el.innerHTML = '<div class="card">' + html + "</div>";
    (document.body || document.documentElement).appendChild(el);
    return el;
  }
  function removeGate() {
    var el = document.getElementById("ecoray-auth-gate");
    if (el) el.remove();
  }

  function showSetupNeeded() {
    gate(
      "<h1>ECORAY Service</h1>" +
      '<div class="setup"><strong>로그인 설정이 필요합니다.</strong><br>' +
      "관리자가 Supabase 프로젝트를 만들고 <code>auth-config.js</code>에 프로젝트 URL과 anon key를 입력해야 로그인이 활성화됩니다. " +
      "설정 방법은 <code>docs/auth-setup.md</code>를 참고하세요.</div>"
    );
  }

  function showLogin(message) {
    var el = gate(
      "<h1>ECORAY Service</h1>" +
      "<p>회사에서 제공한 아이디와 비밀번호로 로그인하세요. 계정이 없으면 담당자에게 문의해 주세요.</p>" +
      '<form id="ecoray-login-form">' +
      '<label for="ecoray-email">아이디</label>' +
      '<input id="ecoray-email" type="text" autocomplete="username" placeholder="예: user" required>' +
      '<label for="ecoray-password">비밀번호</label>' +
      '<input id="ecoray-password" type="password" autocomplete="current-password" required>' +
      '<button type="submit" id="ecoray-login-btn">로그인</button>' +
      '<div class="msg" id="ecoray-login-msg">' + esc(message || "") + "</div>" +
      "</form>"
    );
    el.querySelector("#ecoray-login-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var btn = el.querySelector("#ecoray-login-btn");
      var msg = el.querySelector("#ecoray-login-msg");
      btn.disabled = true;
      msg.textContent = "";
      var loginId = el.querySelector("#ecoray-email").value.trim().toLowerCase();
      // 회사 발급 아이디(user, tech1 등)는 내부적으로 @ecoray.kr 계정으로 연결합니다.
      var loginEmail = loginId.indexOf("@") === -1 ? loginId + "@ecoray.kr" : loginId;
      supabase.auth.signInWithPassword({
        email: loginEmail,
        password: el.querySelector("#ecoray-password").value
      }).then(function (res) {
        if (res.error) {
          btn.disabled = false;
          msg.textContent = "로그인에 실패했습니다. 아이디와 비밀번호를 확인해 주세요.";
          return;
        }
        return enterSite(res.data.user);
      }).catch(function () {
        btn.disabled = false;
        msg.textContent = "로그인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.";
      });
    });
  }

  function loadSupabase() {
    return new Promise(function (resolve, reject) {
      if (window.supabase && window.supabase.createClient) return resolve();
      var s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function hideResourceMenusForUser() {
    if (isAdmin()) return;
    var labels = ["Manuals", "Service Documents", "Software Downloads"];
    document.querySelectorAll("a,button,li,[role='button']").forEach(function (el) {
      var text = (el.textContent || "").trim();
      // 메뉴 항목 자체만 숨기고, 큰 컨테이너가 통째로 사라지지 않게 길이를 제한합니다.
      if (text.length <= 80 && labels.some(function (l) { return text.indexOf(l) !== -1; })) {
        el.classList.add("ecoray-hidden-resource");
      }
    });
  }

  function panel(title, sub, bodyHtml) {
    var p = document.getElementById("ecoray-panel");
    if (!p) {
      p = document.createElement("div");
      p.id = "ecoray-panel";
      document.body.appendChild(p);
      p.addEventListener("click", function (ev) { if (ev.target === p) p.classList.remove("open"); });
    }
    p.innerHTML =
      '<div class="sheet"><button class="close" aria-label="닫기">&times;</button>' +
      "<h2>" + esc(title) + '</h2><p class="sub">' + esc(sub) + "</p>" + bodyHtml + "</div>";
    p.classList.add("open");
    p.querySelector(".close").addEventListener("click", function () { p.classList.remove("open"); });
    return p;
  }

  function categoryLabel(c) {
    return { manual: "매뉴얼", service: "서비스 문서", software: "소프트웨어", troubleshooting: "트러블슈팅" }[c] || c;
  }
  function statusLabel(s) {
    return { pending: "승인 대기", approved: "승인됨", rejected: "거절됨", revoked: "회수됨" }[s] || s;
  }

  function downloadMaterial(path) {
    supabase.storage.from(bucket).createSignedUrl(path, 120).then(function (res) {
      if (res.error || !res.data) { alert("다운로드 링크를 만들 수 없습니다. 권한을 확인해 주세요."); return; }
      window.open(res.data.signedUrl, "_blank", "noopener");
    });
  }

  function openMaterials() {
    var p = panel("자료", isAdmin()
      ? "어드민은 모든 자료에 접근할 수 있습니다."
      : "트러블슈팅 매뉴얼과, 신청 후 승인된 자료만 표시됩니다.",
      '<div class="empty">불러오는 중…</div>');
    Promise.all([
      supabase.from("materials").select("*").eq("is_active", true).order("category").order("title"),
      supabase.from("access_requests").select("*").eq("user_id", currentUser.id).order("created_at", { ascending: false })
    ]).then(function (results) {
      var materials = results[0].data || [];
      var requests = results[1].data || [];
      var rows = materials.map(function (m) {
        return "<tr><td>" + esc(m.title) + (m.revision ? ' <span class="badge">' + esc(m.revision) + "</span>" : "") +
          "</td><td>" + esc(categoryLabel(m.category)) + "</td>" +
          '<td><button class="btn" data-download="' + esc(m.storage_path) + '">다운로드</button></td></tr>';
      }).join("");
      var reqRows = requests.map(function (r) {
        return "<tr><td>" + esc(r.requested_title) + "</td><td>" + esc(categoryLabel(r.requested_category)) +
          '</td><td><span class="badge">' + esc(statusLabel(r.status)) + "</span></td></tr>";
      }).join("");
      var requestForm = isAdmin() ? "" :
        "<h3>자료 사용 신청</h3>" +
        '<form id="ecoray-request-form">' +
        '<p><label>자료 종류<br><select name="category" required>' +
        '<option value="manual">매뉴얼</option><option value="service">서비스 문서</option>' +
        '<option value="software">소프트웨어</option></select></label></p>' +
        '<p><label>자료명<br><input name="title" required style="width:100%;box-sizing:border-box;padding:10px" ' +
        'placeholder="예: HF525 Plus User Manual"></label></p>' +
        '<p><label>신청 사유<br><textarea name="reason" rows="3" style="width:100%;box-sizing:border-box;padding:10px"></textarea></label></p>' +
        '<button class="btn" type="submit">신청하기</button></form>' +
        (reqRows ? "<h3>내 신청 내역</h3><table><tr><th>자료명</th><th>종류</th><th>상태</th></tr>" + reqRows + "</table>" : "");
      p.querySelector(".sheet").innerHTML =
        '<button class="close" aria-label="닫기">&times;</button><h2>자료</h2>' +
        '<p class="sub">' + esc(isAdmin() ? "어드민은 모든 자료에 접근할 수 있습니다."
          : "트러블슈팅 매뉴얼과, 신청 후 승인된 자료만 표시됩니다.") + "</p>" +
        (rows ? "<table><tr><th>자료</th><th>종류</th><th></th></tr>" + rows + "</table>"
              : '<div class="empty">접근 가능한 자료가 없습니다.</div>') +
        requestForm;
      p.querySelector(".close").addEventListener("click", function () { p.classList.remove("open"); });
      p.querySelectorAll("[data-download]").forEach(function (b) {
        b.addEventListener("click", function () { downloadMaterial(b.getAttribute("data-download")); });
      });
      var form = p.querySelector("#ecoray-request-form");
      if (form) form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var fd = new FormData(form);
        supabase.from("access_requests").insert({
          user_id: currentUser.id,
          requested_category: fd.get("category"),
          requested_title: String(fd.get("title") || "").trim(),
          reason: String(fd.get("reason") || "").trim()
        }).then(function (res) {
          if (res.error) { alert("신청에 실패했습니다. 이미 대기 중인 같은 자료 신청이 있는지 확인해 주세요."); return; }
          alert("신청이 접수됐습니다. 어드민 승인 후 자료 목록에 표시됩니다.");
          openMaterials();
        });
      });
    });
  }

  function openAdmin() {
    var p = panel("어드민", "사용 신청을 승인/거절/회수하고, 사용자 권한과 자료를 관리합니다.",
      '<div class="empty">불러오는 중…</div>');
    Promise.all([
      supabase.from("access_requests").select("*").order("created_at", { ascending: false }),
      supabase.from("materials").select("*").order("category").order("title"),
      supabase.from("profiles").select("*").order("created_at")
    ]).then(function (results) {
      var requests = results[0].data || [];
      var materials = results[1].data || [];
      var profiles = results[2].data || [];
      var emailOf = {};
      profiles.forEach(function (pr) { emailOf[pr.id] = pr.email || pr.id; });
      var materialOptions = materials.map(function (m) {
        return '<option value="' + esc(m.id) + '">' + esc(categoryLabel(m.category)) + " · " + esc(m.title) + "</option>";
      }).join("");
      var reqRows = requests.map(function (r) {
        var actions = "";
        if (r.status === "pending") {
          actions = '<select id="mat-' + esc(r.id) + '">' + materialOptions + "</select> " +
            '<button class="btn" data-approve="' + esc(r.id) + '">승인</button>' +
            '<button class="btn danger" data-reject="' + esc(r.id) + '">거절</button>';
        } else if (r.status === "approved") {
          actions = '<button class="btn danger" data-revoke="' + esc(r.id) + '">권한 회수</button>';
        }
        return "<tr><td>" + esc(emailOf[r.user_id] || r.user_id) + "</td><td>" + esc(r.requested_title) +
          "<br><small>" + esc(r.reason || "") + '</small></td><td><span class="badge">' +
          esc(statusLabel(r.status)) + "</span></td><td>" + actions + "</td></tr>";
      }).join("");
      var userRows = profiles.map(function (pr) {
        return "<tr><td>" + esc(pr.email || pr.id) + "</td>" +
          '<td><select id="role-' + esc(pr.id) + '">' +
          '<option value="user"' + (pr.role === "user" ? " selected" : "") + ">일반 사용자</option>" +
          '<option value="admin"' + (pr.role === "admin" ? " selected" : "") + ">어드민</option></select></td>" +
          '<td><label><input type="checkbox" id="active-' + esc(pr.id) + '"' + (pr.is_active ? " checked" : "") + "> 활성</label></td>" +
          '<td><button class="btn secondary" data-save-user="' + esc(pr.id) + '">저장</button></td></tr>';
      }).join("");
      p.querySelector(".sheet").innerHTML =
        '<button class="close" aria-label="닫기">&times;</button><h2>어드민</h2>' +
        '<p class="sub">계정 생성/삭제는 Supabase 대시보드(Auth → Users)에서 하고, 여기서는 권한과 신청을 관리합니다.</p>' +
        "<h3>자료 사용 신청</h3>" +
        (reqRows ? "<table><tr><th>신청자</th><th>자료</th><th>상태</th><th>처리</th></tr>" + reqRows + "</table>"
                 : '<div class="empty">신청 내역이 없습니다.</div>') +
        "<h3>사용자 권한</h3>" +
        (userRows ? "<table><tr><th>계정</th><th>역할</th><th>상태</th><th></th></tr>" + userRows + "</table>"
                  : '<div class="empty">사용자가 없습니다.</div>') +
        "<h3>자료 등록</h3>" +
        '<form id="ecoray-material-form">' +
        '<p><label>자료명<br><input name="title" required style="width:100%;box-sizing:border-box;padding:10px"></label></p>' +
        '<p><label>종류<br><select name="category">' +
        '<option value="manual">매뉴얼</option><option value="service">서비스 문서</option>' +
        '<option value="software">소프트웨어</option><option value="troubleshooting">트러블슈팅</option></select></label> ' +
        '<label>리비전 <input name="revision" placeholder="Rev. 1.0"></label></p>' +
        '<p><input type="file" name="file" required></p>' +
        '<button class="btn" type="submit">업로드하고 등록</button></form>';
      p.querySelector(".close").addEventListener("click", function () { p.classList.remove("open"); });

      function review(id, patch) {
        patch.reviewed_by = currentUser.id;
        patch.reviewed_at = new Date().toISOString();
        supabase.from("access_requests").update(patch).eq("id", id).then(function (res) {
          if (res.error) { alert("처리에 실패했습니다."); return; }
          openAdmin();
        });
      }
      p.querySelectorAll("[data-approve]").forEach(function (b) {
        b.addEventListener("click", function () {
          var id = b.getAttribute("data-approve");
          var sel = document.getElementById("mat-" + id);
          if (!sel || !sel.value) { alert("먼저 자료를 등록해 주세요."); return; }
          review(id, { status: "approved", material_id: sel.value });
        });
      });
      p.querySelectorAll("[data-reject]").forEach(function (b) {
        b.addEventListener("click", function () { review(b.getAttribute("data-reject"), { status: "rejected" }); });
      });
      p.querySelectorAll("[data-revoke]").forEach(function (b) {
        b.addEventListener("click", function () { review(b.getAttribute("data-revoke"), { status: "revoked" }); });
      });
      p.querySelectorAll("[data-save-user]").forEach(function (b) {
        b.addEventListener("click", function () {
          var id = b.getAttribute("data-save-user");
          supabase.from("profiles").update({
            role: document.getElementById("role-" + id).value,
            is_active: document.getElementById("active-" + id).checked
          }).eq("id", id).then(function (res) {
            alert(res.error ? "저장에 실패했습니다." : "저장했습니다.");
          });
        });
      });
      p.querySelector("#ecoray-material-form").addEventListener("submit", function (ev) {
        ev.preventDefault();
        var fd = new FormData(ev.target);
        var file = fd.get("file");
        var category = fd.get("category");
        var safeName = file.name.replace(/[^\w.\-]+/g, "_");
        var path = category + "/" + Date.now() + "_" + safeName;
        supabase.storage.from(bucket).upload(path, file).then(function (up) {
          if (up.error) { alert("파일 업로드에 실패했습니다: " + up.error.message); return; }
          return supabase.from("materials").insert({
            title: String(fd.get("title") || "").trim(),
            category: category,
            revision: String(fd.get("revision") || "").trim() || null,
            storage_path: path,
            file_name: file.name
          }).then(function (res) {
            if (res.error) { alert("자료 등록에 실패했습니다."); return; }
            alert("자료를 등록했습니다.");
            openAdmin();
          });
        });
      });
    });
  }

  function renderUserBar() {
    var old = document.getElementById("ecoray-userbar");
    if (old) old.remove();
    var bar = document.createElement("div");
    bar.id = "ecoray-userbar";
    bar.innerHTML =
      '<span class="who">' + esc(currentProfile.email || currentUser.email) +
      " · " + (isAdmin() ? "어드민" : "일반 사용자") + "</span>" +
      '<button id="ecoray-materials-btn">자료</button>' +
      (isAdmin() ? '<button id="ecoray-admin-btn">어드민 승인</button>' : "") +
      '<button id="ecoray-logout-btn">로그아웃</button>';
    document.body.appendChild(bar);
    bar.querySelector("#ecoray-materials-btn").addEventListener("click", openMaterials);
    var adminBtn = bar.querySelector("#ecoray-admin-btn");
    if (adminBtn) adminBtn.addEventListener("click", openAdmin);
    bar.querySelector("#ecoray-logout-btn").addEventListener("click", function () {
      supabase.auth.signOut().then(function () { location.reload(); });
    });
  }

  function enterSite(user) {
    currentUser = user;
    return supabase.from("profiles").select("*").eq("id", user.id).single().then(function (res) {
      if (res.error || !res.data || !res.data.is_active) {
        return supabase.auth.signOut().then(function () {
          showLogin("사용할 수 없는 계정입니다. 관리자에게 문의해 주세요.");
        });
      }
      currentProfile = res.data;
      removeGate();
      hideResourceMenusForUser();
      renderUserBar();
    });
  }

  function init() {
    if (!configured) { showSetupNeeded(); return; }
    gate("<h1>ECORAY Service</h1><p>로그인 상태를 확인하는 중입니다…</p>");
    loadSupabase().then(function () {
      supabase = window.supabase.createClient(cfg.url, cfg.anonKey);
      return supabase.auth.getSession();
    }).then(function (res) {
      var session = res && res.data && res.data.session;
      if (session && session.user) return enterSite(session.user);
      showLogin("");
    }).catch(function () {
      showLogin("인증 서버에 연결할 수 없습니다. 관리자에게 문의해 주세요.");
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
