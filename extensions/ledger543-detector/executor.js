"use strict";

(function (root) {
  // This is deliberately self-contained: Chrome serializes only this function,
  // never this IIFE or the service worker's lexical environment/authentication.
  async function schoolOperation(op, payload) {
    const ORIGIN = "https://me.swpu.edu.cn";
    const ROOT = "/studentwork/InstructorWorkApply/";
    const fail = code => { const error = new Error(code); error.code = code; throw error; };
    const allowed = new Set(["connect", "session", "preflight_student", "prepare", "commit"]);
    const errorResult = code => ({ ok: false, kind: "error", data: { code } });
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const visible = node => Boolean(node && node.getClientRects().length);
    const string = value => String(value === undefined || value === null ? "" : value);
    let controlDiagnostic = null;
    let navDiagnostic = null;
    let initializationThrew = false;
    function themeState() {
      const value = {};
      try { value.renderer = Boolean(window.xmSelect && typeof window.xmSelect.render === "function"); } catch { /* unknown is omitted */ }
      try { value.init_fn = typeof window.GetHeartTopicXmSelect === "function"; } catch { /* unknown is omitted */ }
      value.init_threw = initializationThrew;
      return value;
    }
    function emptyForm() {
      return ["ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent"].every(id => {
        const node = document.getElementById(id); return node && !string(node.value).trim();
      }) && split(window.GetStudentAllArrayTwo()).length === 0 && window.ApartmentXmSel.getValue("name").length === 0 && Array.isArray(window.imgFile) && window.imgFile.length === 0 &&
        !document.getElementById("upload").files.length;
    }
    function currentActivityId() {
      const url = urlCheck();
      const candidates = [window.activityID, window.activityId, window.dftActivityID,
        window.pageGlobal && window.pageGlobal.activityID].filter(value => value !== undefined && value !== null && value !== "").map(string);
      if (/\/(?:HeartAdd|HeartList)$/i.test(url.pathname)) {
        for (const key of ["activityID", "activityId", "id", "acid"]) {
          const values = url.searchParams.getAll(key);
          if (values.length === 1) candidates.push(values[0]);
        }
      }
      return candidates.find(value => /^[A-Za-z0-9]{1,12}$/.test(value)) || "";
    }
    function openNewForm(activity) {
      const url = urlCheck();
      if (!/\/(?:HeartList|ApplyNext)$/i.test(url.pathname) || !same(url.searchParams.getAll("id"), [string(activity)]) ||
          (url.searchParams.has("type") && !same(url.searchParams.getAll("type"), ["1"]))) fail("ACTIVITY_CHANGED");
      const texts = ["添加", "新增", "添加记录", "新增记录", "添加谈心谈话", "新增谈心谈话"];
      const nodes = [...document.querySelectorAll("button,a,input[type=button],input[type=submit],[role=button]")];
      const candidates = nodes.filter(node => {
        const text = string(node.innerText || node.textContent || node.value).trim();
        if (!(node.offsetWidth > 0 && node.offsetHeight > 0) || node.disabled || node.getAttribute("aria-disabled") === "true" || /删除|编辑|导出|移除/.test(text)) return false;
        return texts.includes(text) || /add/i.test([node.getAttribute("onclick"), node.id, node.className].join(" "));
      });
      // Attribute text is untrusted: redact rather than retain personal/URL
      // strings. Only generic add labels and identifier-shaped metadata survive.
      const identifier = value => /^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(string(value)) && !/\d{4}/.test(string(value)) ? string(value) : "";
      navDiagnostic = { phase: "list.enter", markers: [candidates.length === 1 ? "ADD_ENTRY" : "ADD_ENTRY_AMBIGUOUS"],
        candidates: candidates.slice(0, 6).map(node => ({ tag: identifier(node.tagName), id: identifier(node.id),
          cls: identifier(node.className), text: texts.includes(string(node.innerText || node.textContent || node.value).trim()) ? string(node.innerText || node.textContent || node.value).replace(/\s/g, "").slice(0, 30) : "" })) };
      if (candidates.length !== 1) fail("NAVIGATION_NOT_CONFIRMED");
      try { candidates[0].click(); } catch { navDiagnostic.markers = ["ADD_CLICK_FAILED"]; fail("NAVIGATION_NOT_CONFIRMED"); }
      return { navigating: true, diagnostic: navDiagnostic };
    }
    function controlsFailed(phase, missing) {
      const ready = document.readyState;
      controlDiagnostic = { phase, ready_state: ["loading", "interactive", "complete"].includes(ready) ? ready : "unknown", missing };
      fail("CONTROLS_CHANGED");
    }
    function same(a, b) {
      if (Object.is(a, b)) return true;
      if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
      const array = Array.isArray(a);
      if (array !== Array.isArray(b) || (array && a.length !== b.length)) return false;
      if (!array && (Object.prototype.toString.call(a) !== "[object Object]" ||
          Object.prototype.toString.call(b) !== "[object Object]")) return false;
      // Chrome's JSON scripting boundary may reorder object keys. Compare the
      // entire own-key set and values, not enumeration order or a field subset.
      // Array indexes/length, primitive types and present-undefined keys remain
      // significant; no stringify coercion/dropping is used for equality.
      const keys = Object.keys(a).sort();
      const otherKeys = Object.keys(b).sort();
      return keys.length === otherKeys.length && keys.every((key, index) =>
        key === otherKeys[index] && same(a[key], b[key]));
    }
    const sorted = value => value.map(string).sort();
    function urlCheck() {
      const url = new URL(location.href);
      if (url.origin !== ORIGIN ||
          !/^\/studentwork\/InstructorWorkApply\/(Index|ApplyNext|HeartList|HeartAdd)$/i.test(url.pathname)) fail("TARGET_CHANGED");
      return url;
    }
    function account() {
      const found = [...document.body.innerText.matchAll(/(?:辅导员工号|教工号|工号)\s*[:：]?\s*([A-Za-z0-9_-]+)/g)];
      const accounts = [...new Set(found.map(match => match[1]))];
      if (accounts.length !== 1) fail("ACCOUNT_UNREADABLE");
      return accounts[0];
    }
    function identity(expected, onList = false) {
      const url = urlCheck();
      if (expected && account() !== expected.account) fail("ACCOUNT_CHANGED");
      if (expected && (url.pathname.toLowerCase() !== (ROOT + (onList ? "HeartList" : "HeartAdd")).toLowerCase() ||
          (onList ? !same(url.searchParams.getAll("id"), [string(expected.activity.id)]) : currentActivityId() !== string(expected.activity.id)))) fail("ACTIVITY_CHANGED");
      return { account: account(), activity_id: currentActivityId(), customguid: string(window.customguid) };
    }
    async function controls() {
      let missing = [];
      const fresh = op === "connect" && payload.phase === "inspect" || op === "prepare" && !payload.phase;
      const budget = fresh && Number.isFinite(payload.controls_wait_ms) ? Math.min(12000, Math.max(0, payload.controls_wait_ms)) : 10000;
      const started = Date.now();
      const deadline = started + budget;
      let initializationAt = null;
      let directFallbackAt = null;
      let structureReadyAt = null;
      let originalInitializer = null;
      let guardedInitializer = null;
      function restoreInitializer() {
        if (originalInitializer && window.GetHeartTopicXmSelect === guardedInitializer) {
          try { window.GetHeartTopicXmSelect = originalInitializer; } catch { /* no DOM/instance cleanup */ }
        }
      }
      function emptyFreshForm() {
        if (!fresh || payload.controls_new_document !== true ||
            !/\/HeartAdd$/i.test(new URL(location.href).pathname) ||
            window.ApartmentXmSel !== undefined || window.__ledger543TopicInit === true || window.__ledger543TopicInitAttempted === true ||
            typeof window.GetHeartTopicXmSelect !== "function" || !window.xmSelect || typeof window.xmSelect.render !== "function" ||
            !document.querySelector("#selectX_HeartTopic") || document.querySelector("#selectX_HeartTopic .xm-select") ||
            document.querySelector("#selectX_HeartTopic xm-select")) return false;
        if (["ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent"].some(id => string(document.getElementById(id).value).trim())) return false;
        const selected = window.GetStudentAllArrayTwo();
        if (!(Array.isArray(selected) ? selected.length === 0 : typeof selected === "string" && !selected.trim())) return false;
        const files = document.getElementById("upload").files;
        return (!files || files.length === 0) && Array.isArray(window.imgFile) && window.imgFile.length === 0;
      }
      for (let i = 0; i <= Math.ceil(budget / 100); i++) {
        urlCheck();
        missing = ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo"]
          .filter(id => !document.getElementById(id));
        for (const name of ["AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "btnSubmit"]) {
          if (typeof window[name] !== "function") missing.push(name);
        }
        const topic = window.ApartmentXmSel;
        if (!topic || ["getData", "getValue", "setValue"].some(name => typeof topic[name] !== "function")) missing.push("ApartmentXmSel");
        if (!window.pageGlobal) missing.push("pageGlobal");
        if (!window.pageGlobal || typeof window.pageGlobal.confirm !== "function") missing.push("pageGlobal.confirm");
        if (!string(window.customguid)) missing.push("customguid");
        if (!missing.length) return;
        const now = Date.now();
        if (missing.length === 1 && missing[0] === "ApartmentXmSel" && structureReadyAt === null) structureReadyAt = now;
        // Only a clicked-new empty form may assist its native initializer.
        // The guard consumes BEFORE calling native code, including late onload,
        // preserving this/arguments and guaranteeing at most one native render.
        if (fresh && missing.length === 1 && missing[0] === "ApartmentXmSel" && initializationAt === null && now - structureReadyAt >= 3000 &&
            deadline - now >= 8000 && emptyFreshForm()) {
          initializationAt = now;
          try {
            originalInitializer = window.GetHeartTopicXmSelect;
            let consumed = false;
            guardedInitializer = function (...args) {
              if (consumed || window.__ledger543TopicInit === true) return;
              consumed = true;
              Object.defineProperty(window, "__ledger543TopicInit", { value: true, enumerable: false, configurable: false });
              try { return originalInitializer.apply(this, args); }
              catch (error) { initializationThrew = true; throw error; }
            };
            Object.defineProperty(guardedInitializer, "__ledger543TopicGuard", { value: true, enumerable: false });
            if (originalInitializer.__ledger543TopicGuard === true) throw new Error("CONTROLS_CHANGED");
            window.GetHeartTopicXmSelect = guardedInitializer;
            if (window.GetHeartTopicXmSelect !== guardedInitializer) throw new Error("CONTROLS_CHANGED");
            Object.defineProperty(window, "__ledger543TopicInitAttempted", { value: true, enumerable: false });
            window.dispatchEvent(new Event("load"));
            if (initializationThrew) throw new Error("CONTROLS_CHANGED");
          } catch { initializationThrew = true; restoreInitializer(); break; }
          continue;
        }
        if (initializationAt !== null && directFallbackAt === null && now - initializationAt >= 5000) {
          if (deadline - now < 3000) break;
          directFallbackAt = now;
          try { window.GetHeartTopicXmSelect(); }
          catch { initializationThrew = true; restoreInitializer(); break; }
          continue;
        }
        if (fresh && missing.length === 1 && missing[0] === "ApartmentXmSel" &&
            (initializationAt === null ? now - started >= 10000 : directFallbackAt !== null && now - directFallbackAt >= 3000)) break;
        if (now >= deadline || (now - started >= 10000 && missing.some(name => name !== "ApartmentXmSel"))) break;
        await pause(Math.min(100, deadline - now));
      }
      restoreInitializer();
      controlsFailed(({ connect: "heart.inspect", prepare: "heart.prepare", session: "heart.session", commit: "heart.commit" })[op], missing);
    }
    function split(value) {
      return Array.isArray(value) ? value.map(string) : string(value).split(/[,，、;；|]/).map(x => x.trim()).filter(Boolean);
    }
    function topicsOf(row) {
      const topics = [...new Set(split(row.topic))];
      if (!topics.length || topics.some(t => !["思想引领", "校园安全", "学业指导", "生涯规划", "心理健康", "资助帮扶"].includes(t))) fail("ROW_INVALID");
      return topics;
    }
    function talkOf(row) {
      const labels = { "一对一": "1", "一对一谈话": "1", "个别谈话": "1", "一对多": "2", "一对多谈话": "2", "集体谈话": "2" };
      const talk = labels[row.talk_type] || string(row.talk_type);
      if (!Array.isArray(row.student_ids) || !Array.isArray(row.student_names) ||
          row.student_ids.length !== row.student_names.length || !row.student_ids.length ||
          new Set(row.student_ids).size !== row.student_ids.length ||
          !["1", "2"].includes(talk) || (talk === "1" ? row.student_ids.length !== 1 : row.student_ids.length < 2)) fail("ROW_INVALID");
      return talk;
    }
    function rowCheck(row, binding) {
      const talk = talkOf(row);
      const day = new Date(row.date + "T00:00:00Z");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !Number.isFinite(day.getTime()) ||
          day.toISOString().slice(0, 10) !== row.date || row.date < binding.activity.start_date ||
          row.date > binding.activity.end_date ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.start_time) ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.end_time) || row.end_time <= row.start_time ||
          typeof row.location !== "string" || !row.location.trim() ||
          typeof row.content !== "string" || !row.content.trim()) fail("ROW_INVALID");
      topicsOf(row);
      return talk;
    }
    const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map(b => b.toString(16).padStart(2, "0")).join("");
    async function fileProof(expected) {
      if (!Array.isArray(window.imgFile) || window.imgFile.length !== 1 ||
          !(window.imgFile[0] instanceof File)) fail("IMAGE_CHANGED");
      const file = window.imgFile[0];
      if (file.size !== expected.size || file.type !== expected.mime ||
          await digest(await file.arrayBuffer()) !== expected.sha256) fail("IMAGE_CHANGED");
    }
    function verifySerialized(data, row, students, binding) {
      if (!data || typeof data !== "object" || Array.isArray(data)) fail("SERIALIZATION_CHANGED");
      const talk = rowCheck(row, binding);
      const start = row.date + " " + row.start_time + ":00";
      const end = row.date + " " + row.end_time + ":00";
      const minutes = Number(row.end_time.slice(0, 2)) * 60 + Number(row.end_time.slice(3)) -
        Number(row.start_time.slice(0, 2)) * 60 - Number(row.start_time.slice(3));
      if (data.StratTime !== start || data.EndTime !== end || string(data.HeartType) !== talk ||
          !same(sorted(split(data.stuUserId)), sorted(students.map(s => s.userid))) ||
          !same(split(data.HeartTopicStr).sort(), topicsOf(row).sort()) || data.TimeStr !== minutes + "分钟" ||
          (data.typefalge !== undefined && string(data.typefalge) !== "1") ||
          data.Address !== row.location || data.HeartContent !== row.content ||
          string(data.activityID) !== string(binding.activity.id) ||
          string(data.customguid) !== string(window.customguid)) fail("SERIALIZATION_CHANGED");
      return data;
    }
    function setValue(id, value) {
      const node = document.getElementById(id);
      node.value = value;
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
      if (node.value !== value) fail("CONTROLS_CHANGED");
    }
    async function commit(p) {
      const prepared = p.prepared;
      await controls();
      identity(prepared.binding);
      if (string(window.customguid) !== prepared.customguid) fail("FORM_CHANGED");
      const serialized = verifySerialized(window.ProgessFromData(), prepared.row,
        prepared.students, prepared.binding);
      if (!same(serialized, prepared.serialized)) fail("SERIALIZATION_CHANGED");
      await fileProof(prepared.asset);
      identity(prepared.binding);
      if (string(window.customguid) !== prepared.customguid ||
          !same(window.ProgessFromData(), serialized)) fail("FORM_CHANGED");
      const buttons = [...document.querySelectorAll('input[onclick][value="提交"]')].filter(node =>
        /^\s*btnSubmit\(\s*['"]1['"]\s*\)\s*;?\s*$/.test(node.getAttribute("onclick") || "") && visible(node));
      if (buttons.length !== 1) fail("CONTROLS_CHANGED");
      // Hooks exist only for this commit. Observe the school's own fetch/XHR,
      // including jQuery.ajax; never issue a final POST ourselves.
      return new Promise(resolve => {
        const originalFetch = window.fetch;
        const originalOpen = XMLHttpRequest.prototype.open;
        const originalSend = XMLHttpRequest.prototype.send;
        const originalHeader = XMLHttpRequest.prototype.setRequestHeader;
        const originalConfirm = window.pageGlobal.confirm;
        const requests = new WeakMap();
        let settled = false;
        let confirmed = false;
        let upload;
        let final;
        const unknown = () => ({ ok: false, kind: "uncertain", data: { code: "WRITE_OUTCOME_UNKNOWN" } });
        const timer = setTimeout(() => finish(unknown()), 30000);
        function restore() {
          clearTimeout(timer);
          if (window.fetch === wrappedFetch) window.fetch = originalFetch;
          if (XMLHttpRequest.prototype.open === wrappedOpen) XMLHttpRequest.prototype.open = originalOpen;
          if (XMLHttpRequest.prototype.send === wrappedSend) XMLHttpRequest.prototype.send = originalSend;
          if (XMLHttpRequest.prototype.setRequestHeader === wrappedHeader) XMLHttpRequest.prototype.setRequestHeader = originalHeader;
          if (window.pageGlobal.confirm === wrappedConfirm) window.pageGlobal.confirm = originalConfirm;
        }
        function finish(result) {
          if (settled) return;
          settled = true;
          try { restore(); } catch { /* cleanup must not replace the outcome */ }
          resolve(result);
        }
        function fieldsFor(url, body, contentType) {
          const entries = [...url.searchParams.entries()];
          if (body instanceof FormData || body instanceof URLSearchParams) entries.push(...body.entries());
          else if (typeof body === "string") {
            if ((contentType || "").split(";")[0].trim().toLowerCase() === "application/json") {
              const parsed = JSON.parse(body);
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
              entries.push(...Object.entries(parsed));
            } else entries.push(...new URLSearchParams(body).entries());
          } else if (body !== undefined && body !== null) return null;
          const fields = {};
          for (const [key, value] of entries) {
            if (value instanceof File) continue;
            if (Object.prototype.hasOwnProperty.call(fields, key) || !["string", "number"].includes(typeof value)) return null;
            fields[key] = string(value);
          }
          return fields;
        }
        function request(method, rawUrl, body, contentType) {
          let url;
          try { url = new URL(rawUrl, location.href); } catch { return null; }
          const stage = { addcheckpost: "add_check", imgpost: "upload", heartaddpost: "final" }[url.pathname.split("/").pop().toLowerCase()];
          if (!stage || url.origin !== ORIGIN || string(method).toUpperCase() !== "POST" ||
              url.pathname.toLowerCase() !== (ROOT + { add_check: "AddCheckPost", upload: "ImgPost", final: "HeartAddPost" }[stage]).toLowerCase()) return null;
          let fields;
          try { fields = fieldsFor(url, body, contentType); } catch { fields = null; }
          const required = stage === "upload" ? ["activityID", "customguid"] : ["activityID", "StratTime", "EndTime"];
          if (stage === "final") required.push("customguid", "typefalge");
          const expected = { ...prepared.serialized, customguid: prepared.customguid, typefalge: "1" };
          if (!fields || required.some(key => fields[key] !== string(expected[key]))) {
            finish(unknown());
            return null;
          }
          // Only minimal bound fields can leave MAIN, not content or students.
          return { stage, url: url.href, fields: Object.fromEntries(required.map(key => [key, fields[key]])) };
        }
        function observed(req, status, payload, responseUrl) {
          if (!req || settled) return;
          try {
            const actual = new URL(responseUrl || req.url, location.href);
            if (actual.origin !== ORIGIN || actual.pathname.toLowerCase() !== new URL(req.url).pathname.toLowerCase()) return finish(unknown());
            if (status !== 200 || !payload || typeof payload !== "object" || typeof payload.isok !== "boolean") return finish(unknown());
            const proof = { status, isok: payload.isok, fields: req.fields };
            if (payload.isok === false) return finish({ ok: false, kind: "rejected", data: { stage: req.stage, proof } });
            if (req.stage === "upload") upload = proof;
            if (req.stage === "final") final = proof;
            if (upload && final && confirmed) finish({ ok: true, kind: "committed", data: {
              row_key: p.row_key, isok: true, upload, final,
            } });
          } catch { finish(unknown()); }
        }
        async function wrappedFetch(input, init) {
          let req;
          try {
            const isRequest = typeof Request !== "undefined" && input instanceof Request;
            const method = init && init.method || (isRequest ? input.method : "GET");
            const headers = new Headers(init && init.headers || (isRequest ? input.headers : undefined));
            const body = init && Object.prototype.hasOwnProperty.call(init, "body") ? init.body :
              (isRequest && !["GET", "HEAD"].includes(method.toUpperCase()) ? await input.clone().text() : undefined);
            req = request(method, isRequest ? input.url : input, body, headers.get("content-type"));
            if (settled) throw new Error("WRITE_OUTCOME_UNKNOWN");
            const response = await originalFetch.apply(this, arguments);
            if (req) {
              try { observed(req, response.status, await response.clone().json(), response.url); }
              catch { finish(unknown()); }
            }
            return response;
          } catch (error) { if (req) finish(unknown()); throw error; }
        }
        function wrappedOpen(method, url) {
          requests.set(this, { method, url, contentType: "" });
          return originalOpen.apply(this, arguments);
        }
        function wrappedHeader(name, value) {
          const meta = requests.get(this);
          if (meta && string(name).toLowerCase() === "content-type") meta.contentType = value;
          return originalHeader.apply(this, arguments);
        }
        function wrappedSend(body) {
          const meta = requests.get(this);
          const req = meta && request(meta.method, meta.url, body, meta.contentType);
          if (settled) return;
          if (req) {
            this.addEventListener("loadend", () => {
              try { observed(req, this.status, this.responseType === "json" ? this.response : JSON.parse(this.responseText), this.responseURL); }
              catch { finish(unknown()); }
            }, { once: true });
          }
          try { return originalSend.apply(this, arguments); }
          catch (error) { if (req) finish(unknown()); throw error; }
        }
        function wrappedConfirm(message, callback) {
          if (message === "提交之后不可编辑，是否提交？" && typeof callback === "function") {
            confirmed = true;
            return callback();
          }
          return originalConfirm.apply(this, arguments);
        }
        window.fetch = wrappedFetch;
        XMLHttpRequest.prototype.open = wrappedOpen;
        XMLHttpRequest.prototype.send = wrappedSend;
        XMLHttpRequest.prototype.setRequestHeader = wrappedHeader;
        window.pageGlobal.confirm = wrappedConfirm;
        try {
          const result = window.btnSubmit("1");
          if (result && typeof result.catch === "function") result.catch(() => finish(unknown()));
        } catch { finish(unknown()); }
      });
    }
    try {
      if (!allowed.has(op) || !payload || typeof payload !== "object") return errorResult("OP_NOT_ALLOWED");
      const url = urlCheck();
      switch (op) {
        case "connect": {
          switch (payload.phase) {
            case "themeState": return themeState();
            case "bindingState": {
              const ids = ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo"];
              let missing = ids.filter(id => !document.getElementById(id)).length;
              missing += ["AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "btnSubmit"].filter(name => typeof window[name] !== "function").length;
              if (!window.ApartmentXmSel || ["getData", "getValue", "setValue"].some(name => typeof window.ApartmentXmSel[name] !== "function")) missing++;
              if (!window.pageGlobal) missing++;
              if (!window.pageGlobal || typeof window.pageGlobal.confirm !== "function") missing++;
              if (!string(window.customguid)) missing++;
              const page = url.pathname.split("/").pop().toLowerCase();
              const page_type = ({ heartadd: "HeartAdd", heartlist: "HeartList", applynext: "ApplyNext", index: "Index" })[page] || "other";
              return { page_type, usable: page_type === "HeartAdd" && missing === 0 && emptyForm(), ...themeState(),
                visible: document.visibilityState === "visible" && window.innerWidth > 0 && window.innerHeight > 0,
                missing_count: missing };
            }
            case "index": location.assign(ROOT + "Index"); return { navigating: true };
            case "cards": {
              let cards = [];
              for (let attempt = 0; attempt < 100; attempt++) {
                cards = [...document.querySelectorAll("a[onclick]")].flatMap(a => {
                  const match = (a.getAttribute("onclick") || "").match(/\binfo\(['"](\d+)['"]\)/);
                  if (!match || !visible(a) || a.closest("#grid_card_template")) return [];
                  let el = a;
                  while (el.parentElement && !/\d{1,2}月\d{1,2}|20\d{2}[-/.]\d/.test(el.innerText)) {
                    if ([...el.parentElement.querySelectorAll("a[onclick]")].filter(x => /\binfo\(/.test(x.getAttribute("onclick") || "")).length > 1) break;
                    el = el.parentElement;
                  }
                  return [{ id: match[1], text: el.innerText }];
                });
                if (cards.length) break;
                await pause(100);
              }
              if (!cards.length || cards.length > 100) fail("ACTIVITY_UNREADABLE");
              return { cards };
            }
            case "metadata": {
              const cards = [...document.querySelectorAll("a[onclick]")].flatMap(a => {
                const match = (a.getAttribute("onclick") || "").match(/\binfo\(['"](\d+)['"]\)/);
                if (!match || !visible(a) || a.closest("#grid_card_template")) return [];
                let el = a;
                while (el.parentElement && !/\d{1,2}月\d{1,2}|20\d{2}[-/.]\d/.test(el.innerText || el.textContent || "")) {
                  if ([...el.parentElement.querySelectorAll("a[onclick]")].filter(x => /\binfo\(/.test(x.getAttribute("onclick") || "")).length > 1) break;
                  el = el.parentElement;
                }
                return [{ id: match[1], text: el.innerText || el.textContent || "" }];
              });
              if (cards.length > 100) fail("ACTIVITY_UNREADABLE");
              const topic = window.ApartmentXmSel;
              const complete = /\/HeartAdd$/i.test(url.pathname) &&
                ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo"].every(id => document.getElementById(id)) &&
                ["AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "btnSubmit"].every(name => typeof window[name] === "function") &&
                window.pageGlobal && typeof window.pageGlobal.confirm === "function" && string(window.customguid) &&
                topic && ["getData", "getValue", "setValue"].every(name => typeof topic[name] === "function");
              const reusable = complete && emptyForm();
              let activity = null;
              if (complete) {
                const id = currentActivityId();
                navDiagnostic = { phase: "heart.inspect", markers: [id ? "ACT_GLOBAL_READ" : "ACT_GLOBAL_MISSING"], candidates: [] };
                if (id) {
                  const names = [...document.querySelectorAll("h1,h2,h3,h4,label,.activity-name,.activity-title,#activityName")]
                    .map(node => string(node.innerText || node.textContent).trim()).filter(text => text.length <= 40 && /20\d{2}年(?:上|下)半年/.test(text));
                  const unique = [...new Set(names)];
                  if (unique.length > 1) fail("ACTIVITY_AMBIGUOUS");
                  const now = new Date();
                  const half = now.getMonth() + 1 >= 2 && now.getMonth() + 1 <= 7 ? "上半年" : "下半年";
                  const name = unique[0] || now.getFullYear() + "年" + half;
                  if (!unique.length) navDiagnostic.markers = ["ACT_NAME_DERIVED"];
                  const term = name.match(/(20\d{2})年(上|下)半年/);
                  const range = name.match(/(20\d{2})[年/.-](\d{1,2})[月/.-](\d{1,2})日?\s*[~～至—–-]\s*(20\d{2})[年/.-](\d{1,2})[月/.-](\d{1,2})日?/);
                  const date = (y, m, d) => {
                    const text = y + "-" + string(m).padStart(2, "0") + "-" + string(d).padStart(2, "0");
                    if (!Number.isFinite(Date.parse(text + "T00:00:00Z")) || new Date(text + "T00:00:00Z").toISOString().slice(0, 10) !== text) fail("ACTIVITY_UNREADABLE");
                    return text;
                  };
                  activity = { id, name, start_date: range ? date(range[1], range[2], range[3]) : term[1] + (term[2] === "上" ? "-02-01" : "-08-01"),
                    end_date: range ? date(range[4], range[5], range[6]) : term[2] === "上" ? term[1] + "-07-31" : Number(term[1]) + 1 + "-01-31" };
                  if (activity.end_date < activity.start_date) fail("ACTIVITY_UNREADABLE");
                }
              }
              return { cards, complete: Boolean(complete), reusable: Boolean(reusable), activity, nav_diagnostic: navDiagnostic };
            }
            case "openNewForm": return openNewForm(payload.activity_id);
            case "enter": {
              if (typeof window.info !== "function") controlsFailed("index.enter", ["info"]);
              if (!/^\d+$/.test(string(payload.activity_id))) fail("CONTROLS_CHANGED");
              const result = window.info(string(payload.activity_id));
              if (result && typeof result.catch === "function") result.catch(() => {});
              return { navigating: true };
            }
            case "heart": {
              if (!/^\d+$/.test(string(payload.activity_id))) fail("ACTIVITY_CHANGED");
              const path = url.pathname.toLowerCase();
              const heartList = path.endsWith("/heartlist");
              const types = url.searchParams.getAll("type");
              if ((!path.endsWith("/applynext") && !heartList) ||
                  !same(url.searchParams.getAll("id"), [string(payload.activity_id)]) ||
                  (heartList && types.length && !same(types, ["1"]))) fail("ACTIVITY_CHANGED");
              return openNewForm(payload.activity_id);
            }
            case "inspect": await controls(); if (!emptyForm()) fail("FORM_NOT_EMPTY"); return { ...identity(payload.binding), controls_ok: true };
            default: fail("OP_NOT_ALLOWED");
          }
          break;
        }
        case "session":
          if (payload.phase === "list") {
            if (!/\/HeartList$/i.test(url.pathname) || !same(url.searchParams.getAll("id"), [string(payload.binding.activity.id)]) ||
                (url.searchParams.has("type") && !same(url.searchParams.getAll("type"), ["1"]))) fail("ACTIVITY_CHANGED");
            if (account() !== payload.binding.account) fail("ACCOUNT_CHANGED");
            return { controls_ok: true };
          }
          await controls(); return { ...identity(payload.binding), controls_ok: true };
        case "preflight_student": {
          identity(payload.binding, payload.on_list === true);
          if (!Number.isInteger(payload.index) || payload.index < 0) fail("STUDENT_MISMATCH");
          const students = [];
          for (let i = 0; i < 1; i++) {
            const key = payload.student_id;
            if (typeof key !== "string" || !/^[A-Za-z0-9_-]+$/.test(key) ||
                typeof payload.student_name !== "string" || !payload.student_name.trim()) fail("STUDENT_MISMATCH");
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 7000);
            let data;
            try {
              const response = await fetch("/studentwork/instructorworkapply/selectstudentlist", {
                method: "POST", credentials: "same-origin", redirect: "error", signal: controller.signal,
                headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
                body: new URLSearchParams({ key, page: "1", rows: "100", _search: "false" }),
              });
              if (response.status !== 200) fail("SESSION_EXPIRED");
              data = await response.json();
            } finally { clearTimeout(timer); }
            if (!data || !Array.isArray(data.data)) fail("SESSION_EXPIRED");
            const count = data.records === undefined ? data.data.length : Number(data.records);
            if (!Number.isInteger(count) || count < data.data.length || count > data.data.length || data.data.length >= 100 ||
                (data.total !== undefined && (!Number.isInteger(Number(data.total)) || Number(data.total) > 1))) fail("STUDENT_RESULTS_INCOMPLETE");
            const exact = data.data.filter(s => string(s.studentid) === key);
            if (exact.length !== 1 || string(exact[0].name).trim() !== payload.student_name.trim() || !exact[0].userid ||
                new TextEncoder().encode(JSON.stringify(exact[0])).length > 16384) fail("STUDENT_MISMATCH");
            students.push(exact[0]);
          }
          identity(payload.binding, payload.on_list === true);
          return { row_key: payload.row_key, index: payload.index, student: students[0] };
        }
        case "prepare": {
          if (payload.phase === "navigate") {
            if (!/^\d+$/.test(string(payload.binding.activity.id))) fail("ACTIVITY_CHANGED");
            identity(payload.binding);
            location.assign(ROOT + "HeartList?type=1&id=" + encodeURIComponent(payload.binding.activity.id));
            return { navigating: true };
          }
          if (payload.phase === "openNewForm") return openNewForm(payload.binding.activity.id);
          await controls();
          const current = identity(payload.binding);
          const row = payload.row;
          const talk = rowCheck(row, payload.binding);
          const students = payload.students;
          if (!Array.isArray(students) || students.length !== row.student_ids.length || students.some((s, i) =>
            string(s.studentid) !== row.student_ids[i] || string(s.name).trim() !== row.student_names[i].trim() || !s.userid)) fail("STUDENT_MISMATCH");
          if (split(window.GetStudentAllArrayTwo()).length) fail("FORM_NOT_EMPTY");
          setValue("HeartType", talk);
          for (const student of students) window.AddTableStudentTwoParent(student);
          if (!same(sorted(split(window.GetStudentAllArrayTwo())), sorted(students.map(s => s.userid))) ||
              !visible(document.getElementById("studeltidListtwo"))) fail("STUDENT_MISMATCH");
          setValue("ID-laydate-demo", row.date);
          setValue("timeRange", row.start_time + " - " + row.end_time);
          setValue("Address", row.location);
          setValue("HeartContent", row.content);
          const topics = topicsOf(row);
          const options = window.ApartmentXmSel.getData();
          window.ApartmentXmSel.setValue(topics.map(name => {
            const matches = options.filter(x => x.name === name);
            if (matches.length !== 1) fail("CONTROLS_CHANGED");
            return { name, value: matches[0].value === undefined ? name : matches[0].value };
          }));
          if (!same(window.ApartmentXmSel.getValue("name").slice().sort(), topics.slice().sort())) fail("CONTROLS_CHANGED");
          if (!("startTime" in window) || !("endTime" in window)) fail("CONTROLS_CHANGED");
          window.startTime = row.date + " " + row.start_time + ":00";
          window.endTime = row.date + " " + row.end_time + ":00";
          const minutes = (Number(row.end_time.slice(0, 2)) * 60 + Number(row.end_time.slice(3))) -
            (Number(row.start_time.slice(0, 2)) * 60 + Number(row.start_time.slice(3)));
          setValue("TimeStr", minutes + "分钟");
          const bytes = Uint8Array.from(atob(payload.asset.base64), x => x.charCodeAt(0));
          const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b);
          const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
          const gif = ["GIF87a", "GIF89a"].includes(String.fromCharCode(...bytes.slice(0, 6)));
          if (bytes.length !== payload.asset.size || bytes.length < 1 || bytes.length > 10 * 1024 * 1024 ||
              !({ "image/png": png && /\.png$/i.test(payload.asset.filename), "image/jpeg": jpeg && /\.jpe?g$/i.test(payload.asset.filename),
                "image/gif": gif && /\.gif$/i.test(payload.asset.filename) }[payload.asset.mime]) ||
              await digest(bytes) !== payload.asset.sha256) fail("IMAGE_CHANGED");
          const file = new File([bytes], payload.asset.filename, { type: payload.asset.mime });
          const transfer = new DataTransfer();
          transfer.items.add(file);
          document.getElementById("upload").files = transfer.files;
          document.getElementById("upload").dispatchEvent(new Event("change", { bubbles: true }));
          for (let attempt = 0; attempt < 50 && !(Array.isArray(window.imgFile) && window.imgFile.length === 1 &&
              window.imgFile[0] instanceof File); attempt++) await pause(100);
          await fileProof(payload.asset);
          identity(payload.binding);
          const serialized = verifySerialized(window.ProgessFromData(), row, students, payload.binding);
          return { customguid: current.customguid, serialized };
        }
        case "commit": return await commit(payload);
        default: return errorResult("OP_NOT_ALLOWED");
      }
    } catch (error) {
      const codes = new Set(["TARGET_CHANGED", "ACCOUNT_UNREADABLE", "ACCOUNT_CHANGED", "ACTIVITY_CHANGED", "CONTROLS_CHANGED",
        "ROW_INVALID", "IMAGE_CHANGED", "SERIALIZATION_CHANGED", "FORM_CHANGED", "ACTIVITY_UNREADABLE", "OP_NOT_ALLOWED",
        "SESSION_EXPIRED", "STUDENT_MISMATCH", "STUDENT_RESULTS_INCOMPLETE", "FORM_NOT_EMPTY", "NAVIGATION_NOT_CONFIRMED"]);
      const code = codes.has(error.code) ? error.code : "SCHOOL_OPERATION_FAILED";
      const result = errorResult(code);
      result.theme_state = themeState();
      if (code === "CONTROLS_CHANGED" && controlDiagnostic) result.diagnostic = controlDiagnostic;
      if (navDiagnostic) result.nav_diagnostic = navDiagnostic;
      return result;
    }
  }

  const ORIGIN = "https://me.swpu.edu.cn";
  function operationError(code) { const error = new Error(code); error.code = code; return error; }
  const PATH = /^\/studentwork\/InstructorWorkApply\/(Index|ApplyNext|HeartList|HeartAdd)$/i;
  const uuid = () => crypto.randomUUID();
  const error = code => ({ ok: false, kind: "error", data: { code } });
  function validateControlDiagnostic(value) {
    const phases = ["index.enter", "heart.inspect", "heart.prepare", "heart.session", "heart.commit"];
    const names = ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo",
      "AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "ApartmentXmSel", "btnSubmit", "pageGlobal", "pageGlobal.confirm", "customguid", "info"];
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).length !== 3 || !Object.keys(value).every(key => ["phase", "ready_state", "missing"].includes(key)) ||
        !phases.includes(value.phase) || !["loading", "interactive", "complete", "unknown"].includes(value.ready_state) ||
        !Array.isArray(value.missing) || !value.missing.length || value.missing.length > names.length ||
        value.missing.some(name => typeof name !== "string" || !names.includes(name)) ||
        new Set(value.missing).size !== value.missing.length) return null;
    return { phase: value.phase, ready_state: value.ready_state, missing: value.missing.slice() };
  }
  function pageType(url) {
    try { const value = new URL(url); return value.origin === ORIGIN && (value.pathname.match(PATH) || [])[1] || ""; }
    catch { return ""; }
  }
  function selectActivity(cards, today) {
    // Date injection is only a local test seam; no RPC payload can choose it.
    const now = new Date();
    const current = today === undefined ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}` : today;
    if (typeof current !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(current) ||
        !Number.isFinite(Date.parse(current + "T00:00:00Z")) ||
        new Date(current + "T00:00:00Z").toISOString().slice(0, 10) !== current) throw operationError("ACTIVITY_UNREADABLE");
    const semester = Number(current.slice(5, 7)) >= 2 && Number(current.slice(5, 7)) <= 7 ? "上半年" : "下半年";
    const activities = [];
    function day(y, m, d) {
      const text = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      if (new Date(text + "T00:00:00Z").toISOString().slice(0, 10) !== text) throw operationError("ACTIVITY_UNREADABLE");
      return text;
    }
    for (const card of cards) {
      const text = card.text;
      if (!/启用/.test(text) || /未启用|停用|禁用/.test(text)) continue;
      const name = text.match(/20\d{2}年[^\n]*?辅导员?工作记录/);
      const termName = text.match(/(20\d{2})年\s*(上半年|下半年)/);
      if (!name && !termName) continue;
      const clock = "(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?)?";
      const full = text.match(new RegExp("(20\\d{2})[年/.-](\\d{1,2})[月/.-](\\d{1,2})日?" + clock + "\\s*[~～至—–-]\\s*(20\\d{2})[年/.-](\\d{1,2})[月/.-](\\d{1,2})日?"));
      const short = text.match(new RegExp("(\\d{1,2})月(\\d{1,2})日?" + clock + "\\s*[~～至—–-]\\s*(\\d{1,2})月(\\d{1,2})日?"));
      const years = [...new Set([...text.matchAll(/(20\d{2})\s*(?:年|年度)/g)].map(x => x[1]))];
      let start, end;
      if (full) { start = day(full[1], full[2], full[3]); end = day(full[4], full[5], full[6]); }
      else if (short && years.length === 1) { start = day(years[0], short[1], short[2]); end = day(years[0], short[3], short[4]); }
      if (start && end < start || !/^\d+$/.test(String(card.id))) throw operationError("ACTIVITY_UNREADABLE");
      activities.push({ activity: { id: String(card.id), name: text.trim().slice(0, 240), start_date: start, end_date: end }, text, termName });
    }
    const covering = activities.filter(item => item.activity.start_date <= current && item.activity.end_date >= current);
    if (covering.length === 1) return covering[0].activity;
    const term = new RegExp(current.slice(0, 4) + "年\\s*" + semester);
    const matching = activities.filter(item => term.test(item.text));
    if (matching.length === 1) {
      const selected = matching[0];
      if (!selected.activity.start_date) {
        const year = selected.termName[1];
        selected.activity.start_date = year + (selected.termName[2] === "上半年" ? "-02-01" : "-08-01");
        selected.activity.end_date = selected.termName[2] === "上半年" ? year + "-07-31" : (Number(year) + 1) + "-01-31";
      }
      return selected.activity;
    }
    throw operationError(matching.length > 1 || covering.length > 1 ? "ACTIVITY_AMBIGUOUS" : "ACTIVITY_UNREADABLE");
  }

  function createDriver() {
    let binding = null;
    let cards = [];
    let prepared = null;
    let lastControlDiagnostic = null;
    let pendingFresh = false;
    let afterCommitList = null;
    let bindDiagnostic = null;
    let connectDeadline = null;
    let diagnosticTarget = null;
    function updateThemeState(value) {
      if (!bindDiagnostic || !value || typeof value !== "object" || Array.isArray(value)) return;
      for (const key of ["renderer", "init_fn", "init_threw"]) {
        if (typeof value[key] === "boolean") bindDiagnostic.chosen[key] = value[key];
        else delete bindDiagnostic.chosen[key];
      }
    }
    async function refreshThemeState(target) {
      if (!bindDiagnostic) return;
      try {
        const result = await invoke(target, "connect", { phase: "themeState" });
        updateThemeState(result);
      } catch { /* snapshot unknown: do not invent booleans */ }
    }
    async function bindStep(step) {
      if (!bindDiagnostic) return;
      if (!["THEME_MISSING", "CONTROLS_MISSING"].includes(step) && diagnosticTarget) await refreshThemeState(diagnosticTarget);
      if (!bindDiagnostic.steps.includes(step)) bindDiagnostic.steps.push(step);
      bindDiagnostic.last_step = step;
      try { await chrome.storage.local.set({ bind_diag: bindDiagnostic }); } catch { /* diagnostics never authorize or change execution */ }
    }
    async function saveNav(value) {
      if (value && ["list.enter", "heart.inspect"].includes(value.phase) && Array.isArray(value.markers) && value.markers.length === 1 &&
          ["ADD_ENTRY", "ADD_ENTRY_AMBIGUOUS", "ADD_CLICK_FAILED", "ADD_NAV_FAILED", "ACT_GLOBAL_READ", "ACT_GLOBAL_MISSING", "ACT_NAME_DERIVED"].includes(value.markers[0]) &&
          Array.isArray(value.candidates) && value.candidates.length <= 6 && value.candidates.every(item =>
            Object.keys(item).length === 4 && ["tag", "id", "cls", "text"].every(key => typeof item[key] === "string" && item[key].length <= 30) &&
            ["BUTTON", "A", "INPUT", "DIV", "SPAN", ""].includes(item.tag) &&
            ["添加", "新增", "添加记录", "新增记录", "添加谈心谈话", "新增谈心谈话", ""].includes(item.text) &&
            [item.id, item.cls].every(text => text === "" || /^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(text) && !/\d{4}/.test(text)))) {
        await chrome.storage.local.set({ nav_diagnostic: { phase: value.phase, markers: value.markers.slice(),
          candidates: value.candidates.map(item => ({ tag: item.tag, id: item.id, cls: item.cls, text: item.text })) } });
      }
    }
    const verified = new Map();
    const usedGuids = new Set();
    async function frame(target) {
      const tabs = await chrome.tabs.query({ url: ORIGIN + "/*" });
      const tab = tabs.find(t => t.id === target.tab_id);
      if (!tab || tab.discarded) throw operationError("TARGET_CHANGED");
      const frames = await chrome.webNavigation.getAllFrames({ tabId: target.tab_id });
      const current = frames && frames.find(f => f.frameId === target.frame_id && f.documentId === target.document_id);
      if (!current || !pageType(current.url) || current.errorOccurred ||
          (current.documentLifecycle && current.documentLifecycle !== "active")) throw operationError("TARGET_CHANGED");
      return current;
    }
    async function invoke(target, op, payload) {
      const invokedAt = Date.now();
      await frame(target);
      diagnosticTarget = target;
      if ((op === "connect" && payload.phase === "inspect" || op === "prepare" && !payload.phase) &&
          Number.isFinite(payload.controls_wait_ms)) {
        payload = { ...payload, controls_wait_ms: Math.max(0, payload.controls_wait_ms - (Date.now() - invokedAt)) };
        if (payload.controls_wait_ms < 100) throw operationError("COMMAND_EXPIRED");
      }
      const results = await chrome.scripting.executeScript({
        world: "MAIN", target: { tabId: target.tab_id, documentIds: [target.document_id] },
        func: schoolOperation, args: [op, payload],
      });
      if (results.length !== 1 || results[0].documentId !== target.document_id ||
          results[0].frameId !== target.frame_id) throw operationError("TARGET_CHANGED");
      const result = results[0].result;
      if (result && result.theme_state) updateThemeState(result.theme_state);
      if (result && result.nav_diagnostic) await saveNav(result.nav_diagnostic);
      if (result && result.diagnostic && result.diagnostic.phase === "list.enter") await saveNav(result.diagnostic);
      if (result && result.ok === false && result.kind === "error") {
        if (result.data.code === "CONTROLS_CHANGED") lastControlDiagnostic = validateControlDiagnostic(result.diagnostic);
        if (result.data.code === "NAVIGATION_NOT_CONFIRMED" && result.nav_diagnostic) {
          const count = result.nav_diagnostic.candidates.length;
          if (result.nav_diagnostic.markers[0] === "ADD_ENTRY_AMBIGUOUS") await bindStep(count ? "ADD_AMBIGUOUS" : "ADD_NOT_FOUND");
        }
        throw operationError(result.data.code);
      }
      const navigating = op === "connect" && ["index", "enter", "heart", "openNewForm"].includes(payload.phase) ||
        op === "prepare" && ["navigate", "openNewForm"].includes(payload.phase);
      if (!navigating) {
        try { await frame(target); }
        catch (failure) {
          if (op === "commit") {
            if (!(result && result.ok && result.kind === "committed" && afterCommitList)) throw operationError("WRITE_OUTCOME_UNKNOWN");
            await frame(afterCommitList);
            await invoke(afterCommitList, "session", { phase: "list", binding });
          } else throw failure;
        }
      }
      return result;
    }
    async function navigate(target, op, payload, expectedType, expectedActivity) {
      const oldDocument = target.document_id;
      // Arm the observer before injection. A destroyed execution context is
      // accepted only after seeing the one intended document replacement.
      let done = false;
      let committed = null;
      let commits = 0;
      const listener = details => {
        if (details.tabId === target.tab_id && details.frameId === target.frame_id) { committed = details; commits += 1; }
      };
      chrome.webNavigation.onCommitted.addListener(listener);
      try {
        try { await invoke(target, op, payload); } catch (failure) {
          if (failure.code) throw failure;
        }
        for (let i = 0; i < 150; i++) {
          if (op === "connect" && connectDeadline && Date.now() >= connectDeadline) throw operationError("COMMAND_EXPIRED");
          const frames = await chrome.webNavigation.getAllFrames({ tabId: target.tab_id });
          const next = frames && frames.find(f => f.frameId === target.frame_id && f.documentId && f.documentId !== oldDocument);
          if (next) {
            const url = new URL(next.url);
            const page = pageType(next.url).toLowerCase();
            // info() may server-redirect straight to the talk-record list.
            // This two-path exception belongs only to that fixed connect step;
            // still accept exactly one committed replacement in this frame.
            const entering = op === "connect" && payload.phase === "enter" && expectedType === "ApplyNext";
            const allowedPage = entering ? ["applynext", "heartlist"].includes(page) : page === expectedType.toLowerCase();
            const types = url.searchParams.getAll("type");
            if (!allowedPage || next.errorOccurred ||
                (next.documentLifecycle && next.documentLifecycle !== "active") ||
                commits > 1 || (committed && committed.documentId !== next.documentId) ||
                (entering && page === "heartlist" && types.length && JSON.stringify(types) !== JSON.stringify(["1"])) ||
                (expectedActivity && JSON.stringify(url.searchParams.getAll(entering || ["ApplyNext", "HeartList"].includes(expectedType) ? "id" : "acid")) !== JSON.stringify([expectedActivity]))) throw operationError("TARGET_CHANGED");
            target.document_id = next.documentId;
            done = true;
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw operationError("NAVIGATION_NOT_CONFIRMED");
      } finally {
        chrome.webNavigation.onCommitted.removeListener(listener);
        if (!done) {
          prepared = null;
          if (payload.phase === "openNewForm") {
            const saved = await chrome.storage.local.get("nav_diagnostic");
            if (saved.nav_diagnostic && saved.nav_diagnostic.markers[0] === "ADD_ENTRY") {
              await saveNav({ ...saved.nav_diagnostic, markers: ["ADD_NAV_FAILED"] });
              await bindStep("NEW_DOC_WAIT_FAILED");
            }
          }
        }
      }
    }
    async function listTargets(activeOnly = true) {
      const tabs = await chrome.tabs.query(activeOnly ? { active: true, currentWindow: true, url: ORIGIN + "/*" } : { url: ORIGIN + "/*" });
      const targets = [];
      for (const tab of tabs) {
        if (tab.discarded) continue;
        const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
        for (const f of frames || []) {
          const type = pageType(f.url);
          if (type && f.documentId && !f.errorOccurred && (!f.documentLifecycle || f.documentLifecycle === "active")) {
            targets.push({ tab_id: tab.id, frame_id: f.frameId, document_id: f.documentId, page_type: type });
          }
        }
      }
      return targets;
    }
    function checkBinding(command) {
      const expected = command.binding;
      if (!binding || !expected || ["connection_id", "tab_id", "frame_id", "document_id", "origin", "account"].some(key => binding[key] !== expected[key]) ||
          ["id", "name", "start_date", "end_date"].some(key => binding.activity[key] !== expected.activity[key])) throw operationError("BINDING_CHANGED");
    }
    return {
      listTargets,
      getDiagnostics() { return validateControlDiagnostic(lastControlDiagnostic); },
      reset() { binding = null; cards = []; prepared = null; pendingFresh = false; afterCommitList = null; bindDiagnostic = null; diagnosticTarget = null; lastControlDiagnostic = null; verified.clear(); usedGuids.clear(); },
      async execute(command, assetLoader) {
        lastControlDiagnostic = null;
        const p = command.payload || {};
        try {
          const expires = typeof command.expires_at === "number" ? command.expires_at *
            (command.expires_at < 1e12 ? 1000 : 1) : Date.parse(command.expires_at);
          connectDeadline = command.op === "connect" ? Math.min(expires - 3000, Date.now() + 60000) : null;
          function waitBudget() {
            const remaining = Math.min(expires - 3000, connectDeadline || Infinity) - Date.now();
            if (!Number.isFinite(expires) || remaining < 100 || expires > Date.now() + 121000) throw operationError("COMMAND_EXPIRED");
            return Math.min(12000, remaining);
          }
          waitBudget(); // refuse expired leases before any school action
          switch (command.op) {
            case "connect": {
              this.reset();
              bindDiagnostic = { chosen: { page_type: "other", usable: false, visible: false, missing_count: 0 }, flow: "index", steps: [], last_step: "ACT_GLOBAL_MISSING" };
              const targets = await listTargets(true);
              const requested = p.target;
              const found = requested ? targets.filter(t => t.tab_id === requested.tab_id && t.frame_id === requested.frame_id && t.document_id === requested.document_id) : targets;
              if (found.length !== 1) throw operationError("TARGET_AMBIGUOUS");
              const target = { tab_id: found[0].tab_id, frame_id: found[0].frame_id, document_id: found[0].document_id };
              const initial = await frame(target);
              const chosen = await invoke(target, "connect", { phase: "bindingState" });
              if (chosen && ["HeartAdd", "HeartList", "ApplyNext", "Index", "other"].includes(chosen.page_type) &&
                  typeof chosen.usable === "boolean" && typeof chosen.visible === "boolean" && Number.isInteger(chosen.missing_count) && chosen.missing_count >= 0 && chosen.missing_count <= 17) {
                bindDiagnostic.chosen = { page_type: chosen.page_type, usable: chosen.usable, visible: chosen.visible, missing_count: chosen.missing_count };
                updateThemeState(chosen);
              }
              let type = pageType(initial.url).toLowerCase();
              const initialUrl = new URL(initial.url);
              const ids = initialUrl.searchParams.getAll(type === "heartadd" && initialUrl.searchParams.has("acid") ? "acid" : "id");
              let activity;
              if (type === "heartadd") {
                const metadata = await invoke(target, "connect", { phase: "metadata" });
                if (metadata.complete) {
                  bindDiagnostic.flow = "direct";
                  if (!metadata.activity) { await bindStep("ACT_GLOBAL_MISSING"); throw operationError("ACTIVITY_UNREADABLE"); }
                  if (!metadata.reusable) throw operationError("FORM_NOT_EMPTY");
                  activity = metadata.activity;
                  cards = [{ id: activity.id, text: activity.name + "辅导员工作记录\n启用\n" + activity.start_date + " 至 " + activity.end_date }];
                }
              }
              if (!activity) {
                if (ids.length > 1) throw operationError("ACTIVITY_CHANGED");
                await bindStep("ACT_GLOBAL_MISSING");
                bindDiagnostic.flow = "index";
                await bindStep("INDEX_NAV");
                if (type !== "index") await navigate(target, "connect", { phase: "index" }, "Index");
                cards = (await invoke(target, "connect", { phase: "cards" })).cards;
                activity = selectActivity(cards);
                if (ids.length === 1 && /^\d+$/.test(ids[0]) && ids[0] !== activity.id) throw operationError("ACTIVITY_CHANGED");
                await bindStep("INFO_CLICK");
                await navigate(target, "connect", { phase: "enter", activity_id: activity.id }, "ApplyNext", activity.id);
                type = pageType((await frame(target)).url).toLowerCase();
              }
              if (["heartlist", "applynext"].includes(type)) {
                await bindStep("ADD_CLICK");
                await navigate(target, "connect", { phase: "openNewForm", activity_id: activity.id }, "HeartAdd", activity.id);
              }
              else if (type !== "heartadd") throw operationError("NAVIGATION_NOT_CONFIRMED");
              const snapshot = await invoke(target, "connect", { phase: "inspect", controls_wait_ms: waitBudget(), controls_new_document: type !== "heartadd" });
              waitBudget();
              if (snapshot.activity_id !== activity.id || !snapshot.account || !snapshot.customguid) throw operationError("ACTIVITY_CHANGED");
              binding = { connection_id: uuid(), ...target, origin: ORIGIN, account: snapshot.account, activity };
              pendingFresh = true;
              try { await chrome.storage.local.remove("bind_diag"); } catch { /* local cleanup only */ }
              return { ok: true, kind: "connected", data: { binding, cards, controls_ok: true } };
            }
            case "session": {
              checkBinding(command);
              await invoke(afterCommitList || binding, "session", { binding, phase: afterCommitList ? "list" : undefined });
              return { ok: true, kind: "session", data: { binding, cards, controls_ok: true } };
            }
            case "preflight_student": {
              checkBinding(command);
              const result = await invoke(afterCommitList || binding, "preflight_student", { row_key: p.row_key, index: p.index,
                student_id: p.student_id, student_name: p.student_name, binding, on_list: Boolean(afterCommitList) });
              if (!verified.has(p.row_key)) verified.set(p.row_key, new Map());
              verified.get(p.row_key).set(p.index, JSON.stringify(result.student));
              return { ok: true, kind: "student", data: result };
            }
            case "prepare": {
              checkBinding(command);
              if (!Array.isArray(p.students) || !verified.has(p.row_key) || p.students.some((student, index) =>
                verified.get(p.row_key).get(index) !== JSON.stringify(student)) || verified.get(p.row_key).size !== p.students.length) throw operationError("PREFLIGHT_REQUIRED");
              const asset = await assetLoader(p.asset);
              await invoke(afterCommitList || binding, "session", { binding, phase: afterCommitList ? "list" : undefined });
              const next = afterCommitList ? { ...binding, document_id: afterCommitList.document_id } : { ...binding };
              prepared = null;
              let newDocument = false;
              if (!pendingFresh) {
                if (!afterCommitList) await navigate(next, "prepare", { phase: "navigate", binding }, "HeartList", binding.activity.id);
                await navigate(next, "prepare", { phase: "openNewForm", binding }, "HeartAdd", binding.activity.id);
                newDocument = true;
              }
              afterCommitList = null;
              pendingFresh = false;
              binding = next;
              const cleanRow = Object.fromEntries(["student_ids", "student_names", "talk_type", "date", "start_time", "end_time", "location", "topic", "content"].map(key => [key, p.row[key]]));
              const result = await invoke(binding, "prepare", { row: cleanRow, students: p.students,
                asset: { filename: asset.filename, mime: asset.mime, size: asset.size, sha256: asset.sha256, base64: asset.base64 }, binding,
                controls_wait_ms: waitBudget(), controls_new_document: newDocument });
              waitBudget();
              if (!result.customguid || usedGuids.has(result.customguid)) throw operationError("GUID_REUSED");
              usedGuids.add(result.customguid);
              prepared = { binding, row_key: p.row_key, prepared_id: uuid(), customguid: result.customguid,
                serialized: result.serialized, row: cleanRow, students: p.students,
                asset: { sha256: asset.sha256, mime: asset.mime, size: asset.size } };
              return { ok: true, kind: "prepared", data: { binding, row_key: p.row_key,
                prepared_id: prepared.prepared_id, customguid: result.customguid, serialized: result.serialized } };
            }
            case "commit": {
              checkBinding(command);
              if (!prepared || p.row_key !== prepared.row_key || p.prepared_id !== prepared.prepared_id ||
                  p.customguid !== prepared.customguid || !p.commit_grant) throw operationError("PREPARED_REQUIRED");
              const current = prepared;
              prepared = null; // consume before invoking the one and only final action
              afterCommitList = null;
              let changes = 0;
              const listener = details => {
                if (details.tabId !== binding.tab_id || details.frameId !== binding.frame_id) return;
                changes++;
                try {
                  const url = new URL(details.url);
                  if (changes === 1 && url.origin === ORIGIN && pageType(details.url).toLowerCase() === "heartlist" &&
                      JSON.stringify(url.searchParams.getAll("id")) === JSON.stringify([binding.activity.id]) &&
                      (!url.searchParams.has("type") || JSON.stringify(url.searchParams.getAll("type")) === '["1"]') &&
                      details.documentId && details.documentId !== binding.document_id) {
                    afterCommitList = { tab_id: binding.tab_id, frame_id: binding.frame_id, document_id: details.documentId };
                  } else afterCommitList = null;
                } catch { afterCommitList = null; }
              };
              chrome.webNavigation.onCommitted.addListener(listener);
              try { return await invoke(binding, "commit", { row_key: p.row_key, prepared: current }); }
              finally { chrome.webNavigation.onCommitted.removeListener(listener); }
            }
            default: return error("OP_NOT_ALLOWED");
          }
        } catch (failure) {
          if (command.op === "connect" && bindDiagnostic) {
            if (failure.code === "CONTROLS_CHANGED") {
              await bindStep(lastControlDiagnostic && lastControlDiagnostic.missing.length === 1 &&
                lastControlDiagnostic.missing[0] === "ApartmentXmSel" ? "THEME_MISSING" : "CONTROLS_MISSING");
            } else await bindStep(bindDiagnostic.steps.length ? bindDiagnostic.last_step : "ACT_GLOBAL_MISSING");
          }
          // A missing MAIN reply after starting commit cannot prove no writes.
          if (command.op === "commit" && !["BINDING_CHANGED", "PREPARED_REQUIRED", "TARGET_CHANGED", "ACCOUNT_CHANGED", "ACCOUNT_UNREADABLE", "ACTIVITY_CHANGED", "FORM_CHANGED", "SERIALIZATION_CHANGED", "IMAGE_CHANGED", "CONTROLS_CHANGED", "COMMAND_EXPIRED"].includes(failure.code)) {
            return { ok: false, kind: "uncertain", data: { code: "WRITE_OUTCOME_UNKNOWN" } };
          }
          const codes = ["TARGET_AMBIGUOUS", "TARGET_CHANGED", "ACTIVITY_CHANGED", "BINDING_CHANGED", "PREFLIGHT_REQUIRED",
            "PREPARED_REQUIRED", "GUID_REUSED", "NAVIGATION_NOT_CONFIRMED", "ACCOUNT_CHANGED", "ACCOUNT_UNREADABLE",
            "ACTIVITY_UNREADABLE", "ACTIVITY_AMBIGUOUS", "CONTROLS_CHANGED", "FORM_CHANGED", "SERIALIZATION_CHANGED",
            "IMAGE_CHANGED", "ROW_INVALID", "SESSION_EXPIRED", "STUDENT_MISMATCH", "STUDENT_RESULTS_INCOMPLETE", "FORM_NOT_EMPTY", "COMMAND_EXPIRED"];
          return error(codes.includes(failure.code) ? failure.code : "SCHOOL_OPERATION_FAILED");
        }
      },
    };
  }
  root.Ledger543Executor = Object.freeze({ schoolOperation, createDriver, selectActivity, pageType, validateControlDiagnostic });
})(globalThis);
