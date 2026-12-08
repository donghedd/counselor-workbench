/* 全部方法返回 {func, args}，不是直接执行页面操作。
 * 用法：const o = LedgerOps.fill(data);
 * await chrome.scripting.executeScript({target:{tabId, allFrames:false},
 *   world:'MAIN', func:o.func, args:o.args});
 * pageOperation 的所有依赖均在函数体内；序列化注入后无需任何外部闭包。
 * 本文件不导航、不打开标签、不向外部服务发送数据。
 */
(() => {
  "use strict";

  async function pageOperation(operation, payload) {
    "use strict";
    const ids = ["from1", "HeartType", "studeltidListtwo", "ID-laydate-demo", "timeRange",
      "TimeStr", "Address", "selectX_HeartTopic", "HeartContent", "upload"];
    const text = value => value == null ? "" : String(value);
    const compact = value => text(value).replace(/\s/g, "");
    // 学校静态脚本把 Array.prototype.find 改写为 find(prop, val) 语义（返回数组），
    // 注入主世界后原生 .find 不可用，统一改用本地 first()。
    const first = (list, predicate) => {
      for (let index = 0; index < list.length; index += 1) {
        if (predicate(list[index], index)) return list[index];
      }
      return undefined;
    };
    const element = id => document.getElementById(id);
    const pageName = () => location.pathname.split("/").filter(Boolean).pop() || "";
    const pageType = () => ({ HeartAdd: "form", DormitoryAdd: "form", FamilyAdd: "form", ContactAdd: "form",
      HeartList: "list", DormitoryList: "list", FamilyList: "list", ContactList: "list", ApplyNext: "applynext" }
      [pageName()] || "other");
    // Guard the executing frame too: Hall can retain old, hidden form documents.
    // This is read-only layout/route validation, not a second business detection.
    function renderedLedger() {
      try {
        const url = new URL(window.location.href);
        if (url.origin !== "https://me.swpu.edu.cn" || !/^\/studentwork\/InstructorWorkApply\/(?:Heart|Dormitory|Family)(?:List|Add)$/i.test(url.pathname)) return false;
        let current = window;
        while (true) {
          if (current.document.visibilityState === "hidden" || current.innerWidth <= 0 || current.innerHeight <= 0) return false;
          if (current === current.top) return true;
          const frame = current.frameElement;
          if (!frame?.isConnected) return false;
          const parent = current.parent;
          for (let node = frame; node; node = node.parentElement) {
            const style = parent.getComputedStyle(node);
            if (node.hidden || style.display === "none" || ["hidden", "collapse"].includes(style.visibility) || style.opacity === "0" || style.contentVisibility === "hidden") return false;
          }
          const rect = frame.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= parent.innerWidth || rect.top >= parent.innerHeight) return false;
          current = parent;
        }
      } catch (_) { return false; }
    }
    function talkMissingControls() {
      const missing = ids.filter(id => !element(id));
      for (const name of ["AddTableStudentTwoParent", "GetStudentAllArrayTwo", "btnSubmit"]) {
        if (typeof window[name] !== "function") missing.push(name);
      }
      // Serialization metadata is optional and must not block successful control writes.
      const topics = window.ApartmentXmSel;
      if (!topics || (typeof topics.getValue !== "function" && typeof topics.getData !== "function")) missing.push("ApartmentXmSel");
      if (pageType() === "form") {
        for (const name of ["customguid", "activityID"]) if (typeof window[name] === "undefined") missing.push(name);
      }
      return missing;
    }
    function missingControls() {
      const ledgerIds = {
        DormitoryAdd: ["selectX_Apartment", "selectX_UnitName", "selectX_Bedroom", "DormitoryContent", "upload"],
        FamilyAdd: ["SendType", "SendTime", "SendContent", "FamilyContent", "upload"]
      };
      if (Object.hasOwn(ledgerIds, pageName())) {
        const missing = ledgerIds[pageName()].filter(id => !element(id));
        for (const name of ["btnSubmit", "ProgessFromData"]) if (typeof window[name] !== "function") missing.push(name);
        return { missing, complete: missing.length === 0 };
      }
      if (pageName() === "ContactAdd") {
        const missing = [];
        if (typeof window.btnSubmit !== "function") missing.push("btnSubmit");
        if (typeof window.ProgessFromData === "undefined") missing.push("ProgessFromData");
        return { missing, complete: missing.length ? false : null };
      }
      const missing = talkMissingControls();
      return { missing, complete: missing.length === 0 };
    }
    function selectedStudents() {
      const value = window.GetStudentAllArrayTwo();
      if (Array.isArray(value)) return value.map(item => text(item && typeof item === "object" ? item.userid ?? item.userId ?? item.id : item));
      if (typeof value === "string") return value.split(/[,;]/).map(item => item.trim()).filter(Boolean);
      throw new Error("STUDENT_FAILED");
    }
    function flattenTopics(source) {
      const result = [];
      const seen = new Set();
      function visit(value) {
        if (!value || typeof value !== "object" || seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) { value.forEach(visit); return; }
        if (typeof value.name === "string" && value.value !== undefined) result.push(value);
        for (const key of ["children", "data", "options", "list"]) visit(value[key]);
      }
      visit(source);
      return result;
    }
    function topicOptions() {
      const control = window.ApartmentXmSel;
      if (!control) return [];
      const sources = [() => control.getOptions?.(), () => control.options, () => control.getData?.()];
      for (const source of sources) {
        try {
          const options = flattenTopics(source());
          if (options.length) return options;
        } catch { /* A different xm-select version may expose the next API. */ }
      }
      return [];
    }
    function selectedTopics() {
      const control = window.ApartmentXmSel;
      const options = [...topicOptions(), ...renderedTopicOptions().map(node => ({ name: topicLabel(node), value: topicValue(node) }))];
      const names = value => {
        const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,，;；]/).filter(Boolean) : null;
        if (!items) return null;
        const selected = items.map(item => {
          if (item && typeof item === "object" && typeof item.name === "string") return compact(item.name);
          const id = item && typeof item === "object" ? item.value : item;
          const option = first(options, candidate => text(candidate.value) === text(id));
          return option ? compact(option.name) : /[\u3400-\u9fff]/.test(text(id)) ? compact(id) : null;
        });
        return selected.includes(null) ? null : selected;
      };
      if (typeof control?.getValue === "function") {
        for (const read of [() => control.getValue(), () => control.getValue("name")]) {
          try {
            const selected = names(read());
            if (selected) return selected;
          } catch { /* Try the version's default selected-value API. */ }
        }
      }
      if (typeof control?.getData === "function") {
        const data = flattenTopics(control.getData());
        return data.filter(item => item.selected === true || item.checked === true).map(item => compact(item.name));
      }
      throw new Error("TOPIC_FAILED");
    }
    const visible = node => Boolean(node && (node.getClientRects().length || node.offsetWidth || node.offsetHeight) && window.getComputedStyle(node).visibility !== "hidden");
    function topicLabel(node) {
      return text(node.querySelector(".xm-option-content,.xm-option-label")?.textContent || node.textContent).trim();
    }
    function topicValue(node) {
      return node.getAttribute("data-value") ?? node.getAttribute("value") ?? node.querySelector("[data-value]")?.getAttribute("data-value") ?? "";
    }
    function renderedTopicOptions() {
      const container = element("selectX_HeartTopic");
      if (!container) return [];
      const instanceSelector = ".xm-select-parent,[class*='xm-select'],xm-select";
      const instance = container.closest(instanceSelector);
      const owners = [container, instance, ...container.querySelectorAll(instanceSelector)].filter(Boolean);
      const controls = new Set(owners.flatMap(node => `${node.getAttribute("aria-controls") || ""} ${node.getAttribute("aria-owns") || ""}`.split(/\s+/).filter(Boolean)));
      const markerNames = ["xm-id", "data-xm-id", "data-xm-select"];
      const markers = new Set(owners.flatMap(node => markerNames.map(name => node.getAttribute(name))).filter(Boolean));
      const expanded = Array.from(document.querySelectorAll(instanceSelector)).filter(node => visible(node) &&
        Array.from(node.querySelectorAll(".xm-option,[data-value]")).some(visible));
      const related = expanded.filter(node => node === instance || container.contains(node) || controls.has(node.id) ||
        markerNames.some(name => markers.has(node.getAttribute(name))) ||
        Array.from(node.querySelectorAll("[id]")).some(child => controls.has(child.id)));
      const scopes = [container, ...related];
      if (!related.length && expanded.length === 1) scopes.push(expanded[0]);
      const collect = (roots, selector) => [...new Set(roots.flatMap(root => Array.from(root.querySelectorAll(selector))))].filter(visible);
      let nodes = collect(scopes, ".xm-option");
      if (!nodes.length) nodes = collect([document], ".xm-option");
      if (!nodes.length) nodes = collect(scopes, "[data-value]");
      if (!nodes.length) nodes = collect([document], "[data-value]");
      nodes = nodes.filter(node => !["全选", "清空"].includes(topicLabel(node)));
      return nodes.filter(node => !nodes.some(other => other !== node && other.contains(node) && topicLabel(other) === topicLabel(node)));
    }
    function topicDropdownOpened() {
      const container = element("selectX_HeartTopic");
      return Boolean(container && (renderedTopicOptions().length || container.getAttribute("aria-expanded") === "true" ||
        Array.from(container.querySelectorAll(".xm-body,.xm-select-dropdown,.xm-options,[role='listbox'],[aria-expanded='true']")).some(visible)));
    }
    function rememberTopicDropdown() {
      const options = renderedTopicOptions();
      let previous = { dropdownOpened: false, optionCount: 0, sample: [] };
      try {
        const cached = JSON.parse(document.documentElement.dataset.ledger543TopicUi || "null");
        if (cached && Array.isArray(cached.sample)) previous = cached;
      } catch { /* Preserve only this attempt's structural observations. */ }
      const diagnostic = {
        dropdownOpened: topicDropdownOpened() || previous.dropdownOpened === true, optionCount: options.length || previous.optionCount,
        sample: options.length ? options.slice(0, 5).map(node => ({ value: text(topicValue(node)).slice(0, 40), name: topicLabel(node).slice(0, 40) })) : previous.sample
      };
      document.documentElement.dataset.ledger543TopicUi = JSON.stringify(diagnostic);
      return options;
    }
    async function chooseTopics(requested) {
      const control = window.ApartmentXmSel;
      const container = element("selectX_HeartTopic");
      const names = requested.map(name => text(name).trim());
      if (!container || names.some(name => !name || ["全选", "清空"].includes(name))) throw new Error("TOPIC_FAILED");
      document.documentElement.dataset.ledger543TopicUi = JSON.stringify({ dropdownOpened: false, optionCount: 0, sample: [] });
      const clickOpen = () => {
        const widget = first(Array.from(container.querySelectorAll(".xm-select,xm-select")), visible);
        (widget || container).click();
      };
      try {
        let openedByApi = false;
        try {
          if (typeof control?.opened === "function") {
            control.opened();
            openedByApi = true;
          }
        } catch { /* Older widgets may require an actual click. */ }
        if (!openedByApi) clickOpen();
        const renderDeadline = Date.now() + 3000;
        let options = rememberTopicDropdown();
        while (!options.length && Date.now() < renderDeadline) {
          await new Promise(resolve => setTimeout(resolve, 100));
          options = rememberTopicDropdown();
        }
        if (options.length) {
          for (const name of names) {
            const matches = renderedTopicOptions().filter(node => topicLabel(node) === name);
            if (matches.length !== 1 || matches[0].getAttribute("aria-disabled") === "true" || matches[0].matches(":disabled")) throw new Error("TOPIC_FAILED");
            const option = matches[0];
            const selected = option.classList.contains("xm-option-selected") || Boolean(option.querySelector("input[type='checkbox']:checked"));
            if (!selected) option.click();
          }
        } else {
          // Remote/lazy widgets get the UI's full render window before API fallback.
          const candidates = topicOptions();
          if (!candidates.length || typeof control?.setValue !== "function") throw new Error("TOPIC_FAILED");
          const values = names.map(name => {
            const matches = candidates.filter(option => text(option.name).trim() === name && option.disabled !== true);
            const unique = [...new Map(matches.map(option => [text(option.value), option.value])).values()];
            if (unique.length !== 1 || !["string", "number", "boolean"].includes(typeof unique[0])) throw new Error("TOPIC_FAILED");
            return unique[0];
          });
          control.setValue(values);
        }
        rememberTopicDropdown();
        notify(container);
        const expected = JSON.stringify(names.map(compact).sort());
        const deadline = Date.now() + 1000;
        do {
          if (JSON.stringify(selectedTopics().slice().sort()) === expected) return;
          await new Promise(resolve => setTimeout(resolve, 100));
        } while (Date.now() < deadline);
        throw new Error("TOPIC_FAILED");
      } finally {
        rememberTopicDropdown();
        let closedByApi = false;
        try {
          if (typeof control?.closed === "function") { control.closed(); closedByApi = true; }
        } catch { /* Close via a blank-page click if the widget's API is unavailable. */ }
        if (!closedByApi) document.body?.click();
      }
    }
    function notify(node) {
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function setValue(id, value) {
      const node = element(id);
      node.value = value;
      notify(node);
      if (node.value !== value) throw new Error("CONTROL_FAILED");
    }
    function activityId() {
      const query = new URL(window.location.href).searchParams;
      for (const value of [window.activityID, window.activityId, window.dftActivityID, ...["activityID", "activityId", "id", "acid"].map(key => query.get(key))]) {
        if (/^[A-Za-z0-9]{1,12}$/.test(text(value))) return text(value);
      }
      return "";
    }
    function activityName() {
      // 只检查含“年/半年”的候选文本节点；仅返回正则命中的学期，绝不回传整页文本。
      const nodes = document.evaluate("//text()[contains(., '半年') and contains(., '年') and not(ancestor::script) and not(ancestor::style) and not(ancestor::textarea)]",
        document, null, XPathResult.ORDERED_NODE_ITERATOR_TYPE, null);
      let node;
      while ((node = nodes.iterateNext())) {
        const match = /20\d{2}年\s*(上|下)半年/.exec(node.nodeValue || "");
        if (match && match[0].length <= 40) return match[0];
      }
      return "";
    }
    function studentResponse(body) {
      let data;
      try { data = JSON.parse(body); }
      catch {
        const html = new DOMParser().parseFromString(body, "text/html");
        const students = [];
        for (const table of html.querySelectorAll("table")) {
          const rows = Array.from(table.rows);
          const header = table.querySelector("thead tr:last-child") || rows[0];
          if (!header) continue;
          const columns = Array.from(header.cells).map((cell, index) => cell.getAttribute("data-field") || cell.getAttribute("field") || text(cell.textContent).trim() || `column${index + 1}`);
          for (const row of rows) {
            if (row === header || row.closest("thead") || !row.cells.length) continue;
            let values = { ...row.dataset };
            for (const attribute of ["data-row", "data-student"]) {
              try {
                const original = JSON.parse(row.getAttribute(attribute) || "null");
                if (original && typeof original === "object" && !Array.isArray(original)) values = { ...values, ...original };
              } catch { /* Ordinary HTML rows use the complete column mapping. */ }
            }
            Array.from(row.cells).forEach((cell, index) => {
              const key = cell.getAttribute("data-field") || cell.getAttribute("field") || columns[index] || `column${index + 1}`;
              if (!Object.hasOwn(values, key)) values[key] = text(cell.textContent).trim();
            });
            for (const field of row.querySelectorAll("input[name]")) values[field.name] = field.value;
            students.push(values);
          }
        }
        if (!students.length) throw new Error("BAD_RESPONSE");
        return { isJson: false, data: { data: students } };
      }
      if (Array.isArray(data)) data = { data };
      if (data && !Array.isArray(data.data) && Array.isArray(data.rows)) data = { ...data, data: data.rows };
      if (!data || !Array.isArray(data.data) || data.data.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("BAD_RESPONSE");
      return { isJson: true, data };
    }
    function studentField(row, keys) {
      for (const key of keys) {
        if (Object.hasOwn(row, key) && ["string", "number"].includes(typeof row[key]) && text(row[key]).trim()) return text(row[key]).trim();
      }
      return "";
    }
    async function findStudent(input) {
      const id = text(input && input.studentId);
      const name = compact(input && input.studentName);
      const fail = reason => ({ ok: false, student: null, reason });
      if (!id || !name || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return fail("NOT_FOUND");
      const controller = new AbortController();
      let timer;
      try {
        // 超时覆盖请求和读取正文；即使底层未响应 abort，也会按时返回。
        const parsed = await Promise.race([
          (async () => {
            const response = await window.fetch("/studentwork/instructorworkapply/selectstudentlist", {
              method: "POST", credentials: "same-origin", redirect: "error", signal: controller.signal,
              headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
              body: new URLSearchParams({ key: id, page: "1", rows: "100", _search: "false" })
            });
            if (!response.ok) throw new Error("NETWORK");
            return studentResponse(await response.text());
          })(),
          new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("NETWORK")); }, 5000); })
        ]);
        const { data, isJson } = parsed;
        // Cache structure only; never persist or relay the raw students for diagnostics.
        document.documentElement.dataset.ledger543StudentApi = JSON.stringify({ isJson, keys: [...new Set(data.data.flatMap(row => Object.keys(row)))].slice(0, 100).map(key => key.slice(0, 40)) });
        const records = data.records === undefined ? data.data.length : Number(data.records);
        const pages = data.total === undefined ? 1 : Number(data.total);
        if (!Number.isInteger(records) || records < data.data.length || !Number.isInteger(pages) || pages < 0) return fail("BAD_RESPONSE");
        if (records > data.data.length || pages > 1 || data.data.length >= 100) return fail("AMBIGUOUS");
        const studentId = row => studentField(row, ["studentid", "studentId", "studentNo", "studentno", "学号", "username"]);
        const studentName = row => studentField(row, ["name", "studentName", "studentname", "realName", "realname", "姓名", "学生姓名", "username"]);
        const matches = data.data.filter(row => studentId(row) === id && compact(studentName(row)) === name);
        if (matches.length > 1) return fail("AMBIGUOUS");
        if (!matches.length) return fail("NOT_FOUND");
        const original = matches[0];
        const userId = studentField(original, ["userid", "userId", "userID", "id", "用户ID"]);
        if (!userId) return fail("BAD_RESPONSE");
        const raw = { ...original };
        if (raw.userid == null || raw.userid === "") raw.userid = userId;
        if (raw.studentid == null || raw.studentid === "") raw.studentid = id;
        if (raw.name == null || raw.name === "") raw.name = studentName(original);
        if (raw.username == null || raw.username === "") raw.username = raw.name;
        return { ok: true, student: { id, name: studentName(original), userId, raw }, reason: "OK" };
      } catch (error) {
        return fail(error && error.message === "BAD_RESPONSE" ? "BAD_RESPONSE" : "NETWORK");
      } finally { clearTimeout(timer); }
    }
    function formData() {
      const source = window.ProgessFromData;
      let data = typeof source === "function" ? source.call(window) : source;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch { throw new Error("SERIALIZE_FAILED"); }
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("SERIALIZE_FAILED");
      return data;
    }
    function canonical(data) {
      // 仅序列化业务字段，禁止学校将来新增的账号、令牌等字段流出页面。
      const allowed = ["activityID", "customguid", "sortID", "oldApplyId", "againapply", "HeartType", "CycleExt",
        "stuUserId", "StratTime", "EndTime", "TimeStr", "Address", "HeartTopicStr", "HeartContent", "typefalge"];
      const result = {};
      for (const key of allowed.sort()) {
        if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
        const value = data[key];
        if (["string", "number", "boolean"].includes(typeof value)) result[key] = value;
        else if (Array.isArray(value) && value.every(item => ["string", "number", "boolean"].includes(typeof item))) result[key] = value.join("|");
        // Nested objects, object arrays and other unsupported values are omitted.
      }
      if (!Object.keys(result).length) return "";
      return JSON.stringify(result);
    }
    function uploadStructure() {
      const upload = element("upload");
      const images = Array.isArray(window.imgFile) ? window.imgFile : [];
      const source = text(upload?.getAttribute("onchange") || upload?.onchange);
      const handler = /(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?=\s*\()/.exec(source);
      return {
        id: text(upload?.id).slice(0, 40), name: text(upload?.name).slice(0, 40),
        onchange: handler ? `${handler[0]}(…)`.slice(0, 40) : "",
        accept: text(upload?.accept).slice(0, 40), multiple: Boolean(upload?.multiple),
        filesLen: upload?.files?.length || 0, imgFileLen: images.length,
        imgFileSize: images[0]?.size || 0, inputSize: upload?.files?.[0]?.size || 0
      };
    }
    async function attachPhoto(image, bytes, root) {
      if (!renderedLedger()) throw new Error("DOCUMENT_CHANGED");
      const upload = element("upload");
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], image.name, { type: image.mime }));
      upload.files = transfer.files;
      const inline = upload.onchange;
      const imagechange = window.imagechange;
      let inlineCalled = false;
      let imageCalled = false;
      const track = result => {
        // Completion is established from real file state, not a handler's promise.
        if (result && typeof result.then === "function") void Promise.resolve(result).catch(() => {});
        return result;
      };
      const wrappedInline = function (...args) { inlineCalled = true; return track(inline.apply(this, args)); };
      const wrappedImage = function (...args) { imageCalled = true; return track(imagechange.apply(this, args)); };
      try {
        if (typeof inline === "function") upload.onchange = wrappedInline;
        if (typeof imagechange === "function") {
          try { window.imagechange = wrappedImage; } catch { /* Read-only globals still work through the inline handler. */ }
        }
        notify(upload);
        // Dispatch normally invokes inline change handlers. Only call missed hooks.
        if (typeof inline === "function" && !inlineCalled) {
          inlineCalled = true;
          track(inline.call(upload, upload));
        }
        const alreadyHasPhoto = Array.isArray(window.imgFile) && window.imgFile.some(file => file?.size === bytes.length);
        const inlineHandledImage = inlineCalled && /\bimagechange\s*\(/.test(String(inline));
        if (typeof imagechange === "function" && !imageCalled && !alreadyHasPhoto && !inlineHandledImage) {
          imageCalled = true;
          track(imagechange.call(window, upload));
        }
      } catch { /* A throwing school hook is not proof that both file channels failed. */
      } finally {
        if (upload.onchange === wrappedInline) upload.onchange = inline;
        if (window.imagechange === wrappedImage) window.imagechange = imagechange;
      }
      const deadline = Date.now() + 3000;
      for (;;) {
        if (!renderedLedger() || document.documentElement !== root) throw new Error("DOCUMENT_CHANGED");
        const current = element("upload");
        const imageReady = Array.isArray(window.imgFile) && window.imgFile.some(file => file?.size === bytes.length);
        const inputReady = current?.files?.length >= 1 && current.files[0].size === bytes.length;
        if (imageReady || inputReady) return;
        // Keep only structural evidence if neither channel receives the photo.
        document.documentElement.dataset.ledger543UploadState = JSON.stringify(uploadStructure());
        if (Date.now() >= deadline) throw new Error("IMAGE_FAILED");
        await new Promise(resolve => setTimeout(resolve, Math.min(100, deadline - Date.now())));
      }
    }
    // 只认这一条固定拒绝文案（标题「操作失败」和正文可能分处两个节点，
    // 所以不要求同时出现），避免把表单正文里的普通文字当成弹层。
    const conflictPrompt = value => /时间冲突/.test(value) && /无法提交|已存在与本次谈话/.test(value);
    function dialogPrompts() {
      const kind = node => {
        const value = text(node.textContent).trim();
        if (/^提交之后不可编辑，是否提交[？?]$/.test(value)) return "confirm";
        // 点掉第一种确认后，学校会再问一次是否确认保存；不点掉就不会继续上传图片和提交数据。
        if (/^提示：如果需要上传文件，请记得点击["“”]开始上传["“”]按钮。是否确认保存[？?]$/.test(value)) return "save";
        if (/^操作成功[！!]?$/.test(value)) return "success";
        // 时间冲突：先点「确定」关掉这条提示，再由面板点「取消」回列表继续下一条。
        if (conflictPrompt(value)) return "conflict";
        return "";
      };
      const candidates = Array.from(document.querySelectorAll("body *")).filter(node => visible(node) && kind(node));
      return candidates.filter(node => !candidates.some(child => child !== node && node.contains(child)))
        .map(node => ({ node, kind: kind(node) }));
    }
    function promptButton(prompt) {
      const matches = node => visible(node) && (node.offsetWidth > 0 || node.offsetHeight > 0) &&
        !node.disabled && !node.matches(":disabled") && node.getAttribute("aria-disabled") !== "true" &&
        ["确定", "确认", "OK"].includes(text(node.textContent).trim());
      const targets = scope => {
        const nodes = Array.from(scope.querySelectorAll("*")).filter(matches);
        const actionable = nodes.filter(node => node.matches("button,a,input,[onclick],[role='button']"));
        const pool = actionable.length ? actionable : nodes;
        return pool.filter(node => !pool.some(child => child !== node && node.contains(child)));
      };
      const inside = targets(prompt);
      // 整层弹窗被当成提示节点时，「确定」就在它内部，优先用这一颗。
      if (inside.length === 1) return { button: inside[0], depth: 0 };
      let ancestor = prompt.parentElement;
      for (let depth = 1; ancestor && depth <= 8; depth += 1, ancestor = ancestor.parentElement) {
        const button = targets(ancestor)[0];
        if (button) return { button, depth };
      }
      const following = targets(document).filter(node => text(node.textContent).trim() === "确定" &&
        Boolean(prompt.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
      following.sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      return following.length ? { button: following[0], depth: null } : null;
    }
    async function clickPrompt(prompt, button) {
      const gone = () => !prompt.isConnected || !visible(prompt);
      if (gone()) return true;
      if (!renderedLedger()) return false;
      const deadline = Date.now() + 2000;
      const nativeClick = button instanceof HTMLElement;
      if (nativeClick) button.click();
      await new Promise(resolve => setTimeout(resolve, 300));
      if (gone()) return true;
      if (!renderedLedger()) return false;
      if (!nativeClick || !gone()) {
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
          const EventType = type.startsWith("pointer") && typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
          button.dispatchEvent(new EventType(type, { bubbles: true, cancelable: true, composed: true, view: window, button: 0 }));
        }
      }
      while (!gone() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
      return gone();
    }
    async function switchLedger(input) {
      const labels = { talk: "谈心谈话", dorm: "走访寝室", family: "家校联系" };
      if (!input || !Object.prototype.hasOwnProperty.call(labels, input.type)) return { ok: false, reason: "INVALID_INPUT" };
      const wanted = labels[input.type];
      const selector = "button,a,[role='tab'],[onclick]";
      const usable = node => node && visible(node) && !node.disabled && !node.matches(":disabled") && node.getAttribute("aria-disabled") !== "true";
      const starts = node => compact(node.textContent).startsWith(wanted);
      const mixed = node => Object.values(labels).some(label => label !== wanted && compact(node.textContent).includes(label));
      // Inspect only fixed-label tab candidates, never return page text or attributes.
      const matches = Array.from(document.querySelectorAll("body *")).filter(node => visible(node) && starts(node));
      const candidates = [...new Set(matches.map(node => node.matches(selector) ? node : node.closest(selector)))].filter(usable);
      if (!candidates.length) return { ok: false, reason: "NOT_FOUND" };
      if (candidates.some(mixed)) return { ok: false, reason: "AMBIGUOUS" };
      const unique = candidates.filter(node => !candidates.some(other => other !== node && other.contains(node)));
      if (unique.length !== 1 || !starts(unique[0])) return { ok: false, reason: "AMBIGUOUS" };
      const initialPath = document.location.pathname;
      unique[0].click();
      const deadline = Date.now() + 8000;
      const addLabels = new Set(["添加", "新增", "添加记录", "新增记录", `添加${wanted}`, `新增${wanted}`]);
      do {
        await new Promise(resolve => setTimeout(resolve, Math.min(200, Math.max(0, deadline - Date.now()))));
        if (document.location.pathname !== initialPath) return { ok: true, ledger: input.type };
        const add = Array.from(document.querySelectorAll("button,a,input[type='button'],input[type='submit'],[role='button'],[onclick]")).some(node => usable(node) &&
          addLabels.has(compact(node.tagName === "INPUT" ? node.value : node.textContent).replace(/[＋+]/g, "")));
        if (add) return { ok: true, ledger: input.type };
      } while (Date.now() < deadline);
      return { ok: false, reason: "NO_CHANGE" };
    }
    async function structure() {
      const attr = (node, name, limit = 80) => text(node.getAttribute(name)).slice(0, limit);
      const cls = node => attr(node, "class", 40);
      // Never read control values or live textareas. Option/button labels may also
      // contain people, so only fixed UI vocabulary is allowed out of the page.
      const safeLabel = (value, limit) => {
        const label = text(value).trim();
        const fixed = /^(?:请选择|请选择一项|全部|不限|是|否|男|女|未知|其他|其它|思想引领|校园安全|学业指导|生涯规划|心理健康|资助帮扶|一对一谈话|一对多谈话|电话|微信|短信|面谈|视频|线上|线下|家访|走访寝室|家校联系|寝室走访|未提交|已提交|待审核|已审核|待院系审核|通过|不通过|确定|确认|取消|保存|提交|添加|新增|删除|编辑|修改|查询|搜索|重置|返回|关闭|选择|清空|全选|导入|导出|上传|下载|上一页|下一页|首页|末页|帮助|选择学生|添加学生|选择寝室|添加寝室|选择照片|上传照片|选择文件|浏览|OK)$/i;
        return fixed.test(label) ? label.slice(0, limit) : label ? "[已脱敏]" : "";
      };
      const placeholder = node => {
        const value = attr(node, "placeholder", 100);
        return /^(?:请输入|请选择)(?:内容|日期|时间|姓名|学号|地点|地址|主题|寝室|宿舍|楼栋|手机号|电话号码|学生|家长|联系方式|活动名称|开始时间|结束时间)?[.。…]*$/.test(value) ? value.slice(0, 20) : value ? "[已脱敏]" : "";
      };
      const optionSample = node => {
        const label = safeLabel(node.textContent, 20);
        const value = attr(node, "value", 100);
        return { value: label !== "[已脱敏]" && /^(?:[A-Za-z_-]{0,20}|\d{1,4})$/.test(value) ? value.slice(0, 20) : "[已脱敏]", text: label };
      };
      const nodes = selector => Array.from(document.querySelectorAll(selector));
      let laydatePanel = { present: false };
      try {
        const sendTime = element("SendTime");
        if (sendTime) {
          const key = sendTime.getAttribute("lay-key");
          const findPanel = () => {
            const candidates = new Set();
            for (const content of nodes(".laydate-main-list,.laydate-content")) {
              if (!visible(content)) continue;
              const panel = content.closest(".layui-laydate") || content.closest(".laydate-main") || content.parentElement;
              if (panel && visible(panel)) candidates.add(panel);
            }
            const panels = Array.from(candidates);
            return (key ? first(panels, panel => panel.id === `layui-laydate${key}`) : null) || (panels.length === 1 ? panels[0] : null);
          };
          if (!findPanel() && typeof sendTime.click === "function") sendTime.click();
          await new Promise(resolve => setTimeout(resolve, 300));
          const panel = findPanel();
          if (panel) {
            const within = selector => Array.from(panel.querySelectorAll(selector));
            const calendarText = node => {
              const value = text(node.textContent).replace(/\s+/g, " ").trim();
              return /^(?:[0-9\s年月日时分秒:：/\-.]+|确定|清空|今天|现在|取消|返回日期|选择时间|时间|日期|一|二|三|四|五|六|日|年|月|时|分|秒)$/.test(value) ? value.slice(0, 12) : "";
            };
            const describe = node => ({ tag: node.tagName, cls: attr(node, "class", 80), text: calendarText(node) });
            const headers = within(".laydate-header em,.laydate-header select,.laydate-set-ym em").filter(visible).slice(0, 6).map(node => {
              const selected = node.tagName === "SELECT" ? node.selectedOptions?.[0] : null;
              return { tag: node.tagName, cls: attr(node, "class", 80), text: calendarText(selected || node) };
            });
            const dayNodes = within(".laydate-day li,.laydate-content td").filter(node => visible(node) && /^\d{1,2}$/.test(text(node.textContent).trim()));
            const timeNodes = within(".laydate-time-list ul,.laydate-time-list ol").filter(visible);
            const timeLists = (timeNodes.length ? timeNodes : within(".laydate-time-list").filter(visible)).slice(0, 4).map(node => {
              const items = Array.from(node.querySelectorAll("li"));
              return { tag: node.tagName, cls: attr(node, "class", 80), liCount: items.length,
                textSample: items.map(calendarText).filter(Boolean).slice(0, 4) };
            });
            const buttons = within(".laydate-footer button,.laydate-footer span,.laydate-btns span,.laydate-btns a,button,[role='button']")
              .filter(node => visible(node) && /^(?:确定|清空|今天|现在|取消|返回日期|选择时间|时间|日期)$/.test(text(node.textContent).trim()));
            laydatePanel = { present: true, cls: attr(panel, "class", 80), headers,
              dayCells: { selectorTag: dayNodes[0]?.tagName || "", count: dayNodes.length, sample: dayNodes.slice(0, 5).map(node => ({ cls: attr(node, "class", 80), text: calendarText(node) })) },
              timeLists, buttons: buttons.filter(node => !buttons.some(child => child !== node && node.contains(child))).slice(0, 6).map(describe) };
          }
        }
      } catch { /* A missing or changing date picker must not prevent the snapshot. */ }
      const xmStructure = node => {
        let host = node.closest(".xm-select") || node.querySelector(".xm-select") || node;
        let outer = host.parentElement?.closest(".xm-select");
        while (outer) { host = outer; outer = host.parentElement?.closest(".xm-select"); }
        const input = host.querySelector("input.xm-select-default");
        const labelWord = value => /公寓|单元|寝室|主题|方式|类型/.exec(text(value))?.[0] || "";
        let nearLabel = "";
        let scope = host;
        for (let depth = 0; scope && depth <= 3 && !nearLabel; depth += 1, scope = scope.parentElement) {
          const labels = Array.from(scope.querySelectorAll("label"));
          for (const label of labels) {
            nearLabel = labelWord(label.textContent);
            if (nearLabel) break;
          }
          if (!nearLabel) {
            // Examine structural captions only, never selected values/options or
            // whole ancestor text (which can include student records).
            for (const caption of scope.childNodes) {
              if (caption.nodeType === Node.TEXT_NODE) nearLabel = labelWord(caption.nodeValue);
              else if (caption.nodeType === Node.ELEMENT_NODE && !host.contains(caption) &&
                !caption.contains(host) && !caption.matches("input,textarea,select,.xm-option,[data-value]")) {
                nearLabel = labelWord(caption.textContent);
              }
              if (nearLabel) break;
            }
          }
        }
        let options = Array.from(host.querySelectorAll(".xm-option"));
        if (!options.length) options = Array.from(host.querySelectorAll("[data-value]"));
        options = options.filter(option => !options.some(other => other !== option && other.contains(option) && topicLabel(other) === topicLabel(option)));
        const optionsSample = options.slice(0, 5).map(option => {
          const label = topicLabel(option);
          const fixed = safeLabel(label, 12);
          // Numeric room/building labels are structural; arbitrary names and
          // long numeric identifiers remain redacted under the existing policy.
          const name = fixed !== "[已脱敏]" ? fixed : /^(?:第)?\d{1,4}(?:号)?(?:公寓|栋|幢|单元|寝室|室|楼)?$/.test(label) ? label.slice(0, 12) : "[已脱敏]";
          const value = topicValue(option);
          return { value: name !== "[已脱敏]" && /^[A-Za-z0-9_-]{0,20}$/.test(value) ? value : "[已脱敏]", name };
        });
        return {
          id: attr(node, "id"), cls: cls(node), hostId: attr(host, "id"), hostCls: attr(host, "class", 60),
          wrapperId: host.parentElement ? attr(host.parentElement, "id", 40) : "",
          inputId: input ? attr(input, "id") : "", inputCls: input ? cls(input) : "",
          nearLabel: nearLabel.slice(0, 20), optionCount: options.length,
          ...(options.length || host.getAttribute("aria-expanded") === "true" ? { optionsSample } : {})
        };
      };
      const globals = ["activityID", "customguid", "HeartType", "ApartmentXmSel", "startTime", "endTime", "btnSubmit", "ProgessFromData"];
      return {
        url_path: location.pathname,
        laydatePanel,
        studentApi: Object.keys(window).filter(name => /^(Add|Get|Set|Select|Choose|Pick|Search).*(Student|Stu|XmSelect)/i.test(name) || /^(AddTable|GetStudent|selectstudent)/i.test(name)).slice(0, 40),
        inputs: nodes("input").slice(0, 80).map(node => ({ tag: node.tagName, id: attr(node, "id"), name: attr(node, "name"), type: node.type, cls: cls(node), placeholder: placeholder(node), readonly: Boolean(node.readOnly), disabled: Boolean(node.disabled) })),
        selects: nodes("select").slice(0, 80).map(node => ({ id: attr(node, "id"), name: attr(node, "name"), cls: cls(node), optionCount: node.options.length, sample: Array.from(node.options).slice(0, 5).map(optionSample) })),
        textareas: nodes("textarea").slice(0, 80).map(node => ({ id: attr(node, "id"), name: attr(node, "name"), cls: cls(node), placeholder: placeholder(node) })),
        buttons: nodes("button,a,[role='button'],input[type='button'],input[type='submit'],input[type='reset']").filter(visible).slice(0, 40).map(node => ({ text: safeLabel(node.textContent, 12), id: attr(node, "id"), cls: cls(node) })),
        components: {
          xmSelect: nodes("xm-select,.xm-select,.xm-select-parent").slice(0, 80).map(xmStructure),
          laydate: nodes("[lay-key],[laydate],[lay-date],.laydate,.layui-laydate,[id*='laydate']").slice(0, 80).map(node => ({ id: attr(node, "id"), cls: cls(node) }))
        },
        containers: nodes('[id^="selectX_"]').slice(0, 10).map(node => ({ id: attr(node, "id"), optionCount: node.querySelectorAll(".xm-option").length, visible: visible(node) })),
        globals: { names: globals.filter(name => typeof window[name] !== "undefined"), ProgessFromData: typeof window.ProgessFromData },
        scripts: nodes("script").slice(0, 80).map(node => ({ src_host_only: node.hasAttribute("src") }))
      };
    }
    function diagnose() {
      const short = value => text(value).slice(0, 40);
      const handler = value => {
        // Keep only the function identifier, never inline arguments/student data.
        const match = /(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?=\s*\()/.exec(text(value));
        return match ? short(`${match[0]}(…)`) : "";
      };
      const add = first(Array.from(document.querySelectorAll("a,button,input,[onclick]")), node => {
        if (node.closest("#studeltidListtwo")) return false;
        const label = compact(node.tagName === "INPUT" ? node.value : node.textContent);
        return /^(添加学生|新增学生|选择学生|添加谈话学生)$/.test(label) || /(?:add|select).*student/i.test(node.getAttribute("onclick") || "");
      });
      const addLabel = add ? compact(add.tagName === "INPUT" ? add.value : add.textContent) : "";
      const options = topicOptions();
      const rendered = renderedTopicOptions();
      let topicUi = { dropdownOpened: false, optionCount: 0, sample: [] };
      try {
        const cached = JSON.parse(document.documentElement.dataset.ledger543TopicUi || "null");
        if (cached && typeof cached.dropdownOpened === "boolean" && Array.isArray(cached.sample)) {
          topicUi = { dropdownOpened: cached.dropdownOpened, optionCount: Number.isInteger(cached.optionCount) ? cached.optionCount : 0, sample: cached.sample.slice(0, 5).map(option => ({ value: short(option.value), name: short(option.name) })) };
        }
      } catch { /* No previous topic selection attempt in this document. */ }
      const topicSample = rendered.length ? rendered.slice(0, 5).map(node => ({ value: short(topicValue(node)), name: short(topicLabel(node)) })) : topicUi.sample.length ? topicUi.sample : options.slice(0, 5).map(option => ({ value: short(option.value), name: short(option.name) }));
      const prompt = dialogPrompts()[0];
      const confirm = prompt ? promptButton(prompt.node) : null;
      const dialog = prompt ? { found: true, tag: short(prompt.node.tagName), cls: short(prompt.node.getAttribute("class")), depthOfConfirmButton: confirm?.depth ?? null, confirmTag: short(confirm?.button.tagName), confirmCls: short(confirm?.button.getAttribute("class")) } : { found: false };
      let studentApi = { isJson: null, keys: [] };
      try {
        const cached = JSON.parse(document.documentElement.dataset.ledger543StudentApi || "null");
        if (cached && typeof cached.isJson === "boolean" && Array.isArray(cached.keys)) studentApi = { isJson: cached.isJson, keys: cached.keys.slice(0, 100).map(short) };
      } catch { /* No successful student request in this document yet. */ }
      let net = { addCheck: 0, img: 0, heart: 0, lastStatus: null, lastContentType: "" };
      try {
        const cached = JSON.parse(document.documentElement.dataset.ledger543Net || "null");
        if (cached) net = {
          addCheck: cached.addCheck === 1 ? 1 : 0, img: cached.img === 1 ? 1 : 0, heart: cached.heart === 1 ? 1 : 0,
          lastStatus: Number.isInteger(cached.lastStatus) ? cached.lastStatus : null,
          lastContentType: ["json", "html", "other"].includes(cached.lastContentType) ? cached.lastContentType : ""
        };
      } catch { /* No submission has been observed in this document yet. */ }
      return {
        studentAdd: { tag: short(add?.tagName), id: short(add?.id), cls: short(add?.className), onclick: handler(add?.getAttribute("onclick")), text: /^(添加学生|新增学生|选择学生|添加谈话学生)$/.test(addLabel) ? short(addLabel) : "" },
        upload: uploadStructure(),
        topic: { hasGetOptions: typeof window.ApartmentXmSel?.getOptions === "function", dropdownOpened: topicDropdownOpened() || topicUi.dropdownOpened, optionCount: rendered.length || topicUi.optionCount || options.length, sample: topicSample },
        studentApi, dialog, net
      };
    }
    async function fill(input) {
      const fail = reason => ({ ok: false, reason, serialized: "" });
      if (pageType() !== "form") return fail("NOT_FORM");
      if (talkMissingControls().length) return fail("INCOMPLETE");
      const empty = () => !compact(element("HeartContent").value) && !selectedStudents().length && !selectedTopics().length;
      if (!empty()) return fail("FORM_NOT_EMPTY");
      if (!input || !Array.isArray(input.students) || !input.students.length) return fail("INVALID_INPUT");
      const type = { "一对一谈话": "1", "一对多谈话": "2" }[input.talkType];
      if (!type || (type === "1" ? input.students.length !== 1 : input.students.length < 2)) return fail("TYPE_MISMATCH");
      if (new Set(input.students.map(student => text(student && student.id))).size !== input.students.length) return fail("STUDENT_FAILED");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text(input.date)) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(text(input.startTime)) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(text(input.endTime)) || input.startTime >= input.endTime ||
          !compact(input.location) || !compact(input.content) || !Array.isArray(input.topics) || !input.topics.length ||
          input.topics.some(topic => typeof topic !== "string" || !topic.trim()) || new Set(input.topics).size !== input.topics.length) return fail("INVALID_INPUT");
      const date = new Date(input.date + "T00:00:00Z");
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input.date) return fail("INVALID_INPUT");
      let bytes;
      try {
        if (!input.image || typeof input.image.name !== "string" || !input.image.name ||
            !/^image\/(png|jpeg|gif|webp)$/.test(input.image.mime) || typeof input.image.base64 !== "string") return fail("IMAGE_FAILED");
        bytes = Uint8Array.from(atob(input.image.base64), char => char.charCodeAt(0));
        if (!bytes.length) return fail("IMAGE_FAILED");
      } catch { return fail("IMAGE_FAILED"); }
      // 填写前再次同源预检，避免依赖扩展页可修改的 userId 或跨文档缓存。
      const root = document.documentElement;
      const students = [];
      for (const student of input.students) {
        const result = await findStudent({ studentId: student && student.id, studentName: student && student.name });
        if (!result.ok) return fail(result.reason);
        students.push(result.student);
      }
      if (!renderedLedger() || document.documentElement !== root || pageType() !== "form" || talkMissingControls().length) return fail("DOCUMENT_CHANGED");
      if (!empty()) return fail("FORM_NOT_EMPTY");
      setValue("HeartType", type);
      for (const student of students) window.AddTableStudentTwoParent(student.raw);
      notify(element("studeltidListtwo"));
      if (JSON.stringify(selectedStudents()) !== JSON.stringify(students.map(student => student.userId))) return fail("STUDENT_FAILED");
      setValue("ID-laydate-demo", input.date);
      setValue("timeRange", input.startTime + " - " + input.endTime);
      // 学校 laydate 的 done 回调依赖全局完整时间；仅写输入框不会同步。
      window.startTime = input.date + " " + input.startTime + ":00";
      window.endTime = input.date + " " + input.endTime + ":00";
      const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
      setValue("TimeStr", (minutes(input.endTime) - minutes(input.startTime)) + "分钟");
      setValue("Address", text(input.location));
      setValue("HeartContent", text(input.content));
      try { await chooseTopics(input.topics); }
      catch { return fail("TOPIC_FAILED"); }
      try {
        await attachPhoto(input.image, bytes, root);
      } catch (error) { return fail(error?.message === "DOCUMENT_CHANGED" ? "DOCUMENT_CHANGED" : "IMAGE_FAILED"); }
      let serialized = "";
      try { serialized = canonical(formData()); } catch { /* Optional metadata never reverses a successful fill. */ }
      return { ok: true, reason: "OK", serialized, ...(serialized ? {} : { warnings: ["SERIALIZE_SKIPPED"] }) };
    }
    function dormState() {
      if (pageName() !== "DormitoryAdd") return { ok: false, reason: "NOT_FORM" };
      const states = ["selectX_Apartment", "selectX_UnitName", "selectX_Bedroom"].map(id => {
        const container = element(id);
        let instance = null;
        try {
          if (typeof window.xmSelect?.get === "function") {
            const found = window.xmSelect.get(`#${id}`);
            instance = Array.isArray(found) ? (found.length === 1 ? found[0] : null) : found;
          }
        } catch { /* Fall back only to this container's structural option DOM. */ }
        if (instance && typeof instance.getValue === "function" && (typeof instance.getOptions === "function" || instance.options != null)) {
          try {
            let options = [];
            try { if (typeof instance.getOptions === "function") options = flattenTopics(instance.getOptions()); } catch { /* Try options. */ }
            if (!options.length) options = flattenTopics(instance.options);
            const value = instance.getValue();
            const selected = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,，;；]/).filter(Boolean) : value == null ? [] : [value];
            const names = selected.map(item => item && typeof item === "object" && typeof item.name === "string" ? item.name.trim()
              : text(first(options, option => text(option.value) === text(item && typeof item === "object" ? item.value : item))?.name).trim()).filter(Boolean);
            return { id, api: true, selected: [...new Set(names)], options: options.length, sample: options.slice(0, 5).map(option => text(option.name).trim()) };
          } catch { /* An unreadable instance must not leak its exception or values. */ }
        }
        const options = container ? Array.from(container.querySelectorAll(".xm-option")) : [];
        return { id, api: false, selected: options.filter(node => node.classList.contains("xm-option-selected")).map(topicLabel), options: options.length, sample: options.slice(0, 5).map(topicLabel) };
      });
      return { ok: true, states };
    }
    async function dormSample() {
      const fail = reason => ({ ok: false, reason });
      if (pageName() !== "DormitoryAdd") return fail("NOT_FORM");
      const apartment = element("selectX_Apartment");
      const unit = element("selectX_UnitName");
      const bedroom = element("selectX_Bedroom");
      if (!apartment || !unit || !bedroom) return fail("NOT_FOUND");
      const root = document.documentElement;
      const check = () => ledgerDocument(root, "DormitoryAdd");
      const options = (container, visibleOnly = false) => {
        const linked = `${container.getAttribute("aria-controls") || ""} ${container.getAttribute("aria-owns") || ""}`.split(/\s+/).filter(Boolean);
        const scopes = [container, ...linked.map(id => element(id)).filter(Boolean)];
        return [...new Set(scopes.flatMap(scope => Array.from(scope.querySelectorAll(".xm-option"))))]
          .filter(node => (!visibleOnly || visible(node)) && !["全选", "清空"].includes(compact(topicLabel(node))))
          .filter(node => !node.disabled && !node.matches(":disabled") && node.getAttribute("aria-disabled") !== "true");
      };
      let apartmentName = "";
      try {
        try {
          openLedgerSelect(apartment, window.ApartmentXmSel);
          const first = await pollLedger(() => options(apartment, true)[0], 2000, check);
          if (!first) return fail("NO_OPTIONS");
          apartmentName = compact(topicLabel(first));
          if (!apartmentName) return fail("NO_OPTIONS");
          // This is the only real selection made by the sample operation.
          if (!ledgerOptionSelected(first)) first.click();
        } finally { closeLedgerSelect(window.ApartmentXmSel); }
        const deadline = Date.now() + 6000;
        // Opening dependent menus allows lazy option DOM to render; do not select.
        try {
          openLedgerSelect(unit);
          if (!await pollLedger(() => options(unit).length, Math.max(0, deadline - Date.now()), check)) return fail("NO_OPTIONS");
        } finally { closeLedgerSelect(); }
        const names = (container, limit) => [...new Set(options(container).map(node => compact(topicLabel(node))).filter(Boolean))].slice(0, limit);
        let sample;
        try {
          openLedgerSelect(bedroom);
          sample = await pollLedger(() => {
            const units = names(unit, 20);
            const bedrooms = names(bedroom, 50);
            return units.length && bedrooms.length ? { units, bedrooms } : null;
          }, Math.max(0, deadline - Date.now()), check);
        } finally { closeLedgerSelect(); }
        if (!sample) return fail("NO_OPTIONS");
        return { ok: true, apartment: apartmentName, ...sample };
      } catch { return fail(pageName() === "DormitoryAdd" ? "NO_OPTIONS" : "NOT_FORM"); }
    }
    async function optionsOf(input) {
      // Export structural choices only, never a student/parent/person picker.
      const allowed = new Set(["selectX_Apartment", "selectX_UnitName", "selectX_Bedroom", "selectX_HeartTopic"]);
      if (!input || !allowed.has(input.containerId)) return { ok: false, reason: "NOT_FOUND" };
      const container = element(input.containerId);
      if (!container) return { ok: false, reason: "NOT_FOUND" };
      const limit = Number.isFinite(input.limit) ? Math.max(1, Math.min(500, Math.floor(input.limit))) : 200;
      const control = ["selectX_Apartment", "selectX_HeartTopic"].includes(input.containerId) ? window.ApartmentXmSel : null;
      const root = document.documentElement;
      const check = () => { if (document.documentElement !== root || !container.isConnected) throw new Error("DOCUMENT_CHANGED"); };
      const choices = () => {
        const linkedIds = `${container.getAttribute("aria-controls") || ""} ${container.getAttribute("aria-owns") || ""}`.split(/\s+/).filter(Boolean);
        const scopes = [container, ...linkedIds.map(id => element(id)).filter(Boolean)];
        // Do not fall back to an unrelated visible global menu: it may contain students.
        return [...new Set(scopes.flatMap(scope => Array.from(scope.querySelectorAll(".xm-option"))))].filter(visible);
      };
      try {
        if (!choices().length && container.getAttribute("aria-expanded") !== "true") openLedgerSelect(container, control);
        await pollLedger(() => choices().length, 2000, check);
        check();
        const options = [...new Set(choices().map(node => compact(topicLabel(node))).filter(name => name && !["全选", "清空"].includes(name)))].slice(0, limit);
        return { ok: true, options };
      } finally { closeLedgerSelect(control); }
    }
    function ledgerImageBytes(image) {
      if (!image || typeof image.name !== "string" || !image.name ||
        !/^image\/(png|jpeg|gif|webp)$/.test(image.mime) || typeof image.base64 !== "string") throw new Error("IMAGE_FAILED");
      try {
        const bytes = Uint8Array.from(atob(image.base64), char => char.charCodeAt(0));
        if (!bytes.length) throw new Error("IMAGE_FAILED");
        return bytes;
      } catch { throw new Error("IMAGE_FAILED"); }
    }
    function ledgerDate(value) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text(value))) return false;
      const date = new Date(value + "T00:00:00Z");
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    }
    function ledgerDocument(root, expected, docKey) {
      if (!renderedLedger() || document.documentElement !== root || pageName() !== expected ||
        (docKey != null && root.dataset.ledger543DocKey !== docKey)) throw new Error("DOCUMENT_CHANGED");
    }
    function ledgerSerialized() {
      try { return canonical(formData()); } catch { return ""; }
    }
    const ledgerOptionCache = new WeakMap();
    function ledgerOptions(container, onlyVisible = false) {
      const remember = options => { ledgerOptionCache.set(container, options); return options; };
      const collect = scope => {
        let nodes = Array.from(scope.querySelectorAll(".xm-option"));
        if (!nodes.length) nodes = Array.from(scope.querySelectorAll("[data-value]"));
        return nodes.filter(node => (!onlyVisible || visible(node)) && !["全选", "清空"].includes(topicLabel(node)))
          .filter(node => !nodes.some(other => other !== node && other.contains(node) && topicLabel(other) === topicLabel(node)));
      };
      const local = collect(container);
      if (local.length) return remember(local);
      const controls = `${container.getAttribute("aria-controls") || ""} ${container.getAttribute("aria-owns") || ""}`.split(/\s+/).filter(Boolean);
      const linked = controls.map(id => element(id)).filter(Boolean).flatMap(collect);
      if (linked.length) return remember([...new Set(linked)]);
      if (!onlyVisible) {
        const cached = (ledgerOptionCache.get(container) || []).filter(node => node.isConnected);
        if (cached.length) return cached;
      }
      // Body-portalled menus are usable only when exactly one visible menu exists.
      const global = collect(document).filter(visible);
      const menus = new Set(global.map(node => node.closest(".xm-body,.xm-select-dropdown,.xm-options,[role='listbox']") || node.parentElement));
      return menus.size === 1 ? remember(global) : [];
    }
    const ledgerOptionSelected = node => node.classList.contains("xm-option-selected") || node.getAttribute("aria-selected") === "true" ||
      Boolean(node.querySelector("input[type='checkbox']:checked"));
    function ledgerSelected(container, control) {
      if (typeof control?.getValue === "function") {
        try {
          const selected = control.getValue();
          if (Array.isArray(selected) && selected.every(item => item && typeof item.name === "string")) return selected.map(item => item.name.trim());
          if (Array.isArray(selected)) {
            const options = ledgerOptions(container);
            const names = selected.map(item => {
              const value = item && typeof item === "object" ? item.value : item;
              const option = first(options, node => topicValue(node) === text(value));
              return option ? topicLabel(option) : null;
            });
            if (!names.includes(null)) return names;
          }
        } catch { /* DOM selected flags remain authoritative when no API is exposed. */ }
      }
      return ledgerOptions(container).filter(ledgerOptionSelected).map(topicLabel);
    }
    function openLedgerSelect(container, control) {
      if (typeof control?.opened === "function") control.opened();
      else (first(Array.from(container.querySelectorAll(".xm-select,xm-select")), visible) || container).click();
    }
    function closeLedgerSelect(control) {
      if (typeof control?.closed === "function") control.closed();
      else document.body?.click();
    }
    async function pollLedger(check, milliseconds, assertDocument) {
      const deadline = Date.now() + milliseconds;
      do {
        assertDocument();
        const value = check();
        if (value) return value;
        if (Date.now() >= deadline) return null;
        await new Promise(resolve => setTimeout(resolve, Math.min(100, deadline - Date.now())));
      } while (true);
    }
    async function fillDorm(input) {
      const fail = reason => ({ ok: false, reason, serialized: "" });
      if (pageName() !== "DormitoryAdd") return fail("NOT_FORM");
      if (missingControls().missing.length || ["ID-laydate-demo", "timeRange", "TimeStr"].some(id => !element(id))) return fail("INCOMPLETE");
      const clock = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(text(value));
      if (!input || !text(input.apartment).trim() || !Array.isArray(input.bedrooms) || !input.bedrooms.length ||
        input.bedrooms.some(room => typeof room !== "string" || !room.trim()) || new Set(input.bedrooms).size !== input.bedrooms.length ||
        !ledgerDate(input.date) || !clock(input.startTime) || !clock(input.endTime) || input.startTime >= input.endTime || !compact(input.content)) return fail("INVALID_INPUT");
      const root = document.documentElement;
      const check = () => ledgerDocument(root, "DormitoryAdd", input.docKey);
      if (Number(input.startTime.slice(3, 5)) % 5 || Number(input.endTime.slice(3, 5)) % 5) return fail("TIME_NOT_5MIN");
      check();
      if (compact(element("DormitoryContent").value)) return fail("FORM_NOT_EMPTY");
      const bytes = ledgerImageBytes(input.image);
      const apartment = element("selectX_Apartment");
      const apartmentName = text(input.apartment).trim();
      const apiAvailable = Boolean(window.xmSelect && typeof window.xmSelect.get === "function");
      const apiInstance = id => {
        if (!apiAvailable) return null;
        try {
          const found = window.xmSelect.get(`#${id}`);
          const instance = Array.isArray(found) ? (found.length === 1 ? found[0] : null) : found;
          return instance && typeof instance.getValue === "function" && typeof instance.setValue === "function" &&
            (typeof instance.getOptions === "function" || instance.options != null) ? instance : null;
        } catch { return null; }
      };
      const apiOptions = instance => {
        try {
          if (typeof instance.getOptions === "function") {
            const options = flattenTopics(instance.getOptions());
            if (options.length) return options;
          }
        } catch { /* Some versions expose the options property instead. */ }
        return flattenTopics(instance.options);
      };
      const apiSelection = instance => {
        const value = instance.getValue();
        const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,，;；]/).filter(Boolean) : value == null ? [] : [value];
        const options = apiOptions(instance);
        const names = new Set(items.map(item => {
          if (item && typeof item === "object" && typeof item.name === "string") return item.name.trim();
          const selectedValue = item && typeof item === "object" ? item.value : item;
          return text(first(options, option => text(option.value) === text(selectedValue))?.name).trim();
        }).filter(Boolean));
        return { nonempty: items.length > 0, names };
      };
      const sleepCheck = async ms => { await new Promise(resolve => setTimeout(resolve, ms)); check(); };
      const geometricPanel = container => {
        const rect = container.getBoundingClientRect();
        if (!rect.width) return null;
        const candidates = new Set(document.querySelectorAll(".xm-select-parent,.xm-select-dropdown,.xm-body,.xm-options"));
        for (const option of document.querySelectorAll(".xm-option")) {
          if (!visible(option)) continue;
          for (let node = option.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) candidates.add(node);
        }
        const matches = Array.from(candidates).filter(node => {
          if (!visible(node)) return false;
          const bounds = node.getBoundingClientRect();
          const gap = bounds.top - rect.bottom;
          const overlap = Math.min(bounds.right, rect.right) - Math.max(bounds.left, rect.left);
          return bounds.width > 0 && gap >= 0 && gap <= 80 && overlap > rect.width * .5;
        });
        // Nested wrappers of the same panel count once, but distinct matching
        // menus remain ambiguous and are never guessed or mixed together.
        const unique = matches.filter(node => !matches.some(other => other !== node && other.contains(node)));
        return unique.length === 1 ? unique[0] : null;
      };
      const panelOptions = panel => panel ? Array.from(panel.querySelectorAll(".xm-option")).filter(node => visible(node) &&
        !["全选", "清空"].includes(topicLabel(node))) : [];
      const openPanel = async container => {
        let panel = geometricPanel(container);
        if (!panel) {
          (first(Array.from(container.querySelectorAll(".xm-select,xm-select")), visible) || container).click();
          await sleepCheck(400);
          panel = await pollLedger(() => geometricPanel(container), 2000, check);
        }
        return panel;
      };
      const chips = container => new Set(Array.from(container.querySelectorAll(".xm-label-block,.xm-label .label-item,.xm-label span,.label-item"))
        .map(node => text(node.textContent).trim()).filter(name => name && !/^(请选择|请输入)/.test(name)));
      const selectedNames = (container, panel) => new Set([...chips(container), ...Array.from(panel?.querySelectorAll(".xm-option-selected") || []).map(topicLabel)]);
      const clickOption = async (container, panel, option, name) => {
        if (ledgerOptionSelected(option) || selectedNames(container, panel).has(name)) return;
        const checkbox = option.querySelector("input[type='checkbox']:not(:disabled)");
        if (checkbox) { checkbox.click(); await sleepCheck(200); }
        if (!ledgerOptionSelected(option) && !selectedNames(container, panel).has(name)) { option.click(); await sleepCheck(200); }
      };
      const searchPanel = async (container, panel, name) => {
        const search = panel.querySelector(".xm-search-input") || container.querySelector(".xm-search-input");
        if (!search) return;
        search.value = "";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        search.value = name;
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await sleepCheck(600);
      };
      const detail = (reason, options, missing = []) => ({ ...fail(reason), detail: {
        missing, panelOptions: options.length, options: options.length,
        sample: options.slice(0, 30).map(option => typeof option.name === "string" ? option.name.trim() : topicLabel(option))
      } });
      const exact = (options, name) => options.filter(option => text(option.name).trim() === name && option.disabled !== true);
      let panel;
      try {
        panel = await openPanel(apartment);
        if (panel) {
          await searchPanel(apartment, panel, apartmentName);
          const options = panelOptions(panel);
          const matches = options.filter(node => topicLabel(node) === apartmentName);
          if (matches.length !== 1) return detail("APARTMENT_NOT_FOUND", options);
          await clickOption(apartment, panel, matches[0], apartmentName);
          if (!await pollLedger(() => selectedNames(apartment, panel).has(apartmentName) || ledgerOptionSelected(matches[0]), 1500, check)) return detail("APARTMENT_NOT_FOUND", panelOptions(panel));
        } else {
          const instance = apiInstance("selectX_Apartment");
          if (!instance) return fail("PANEL_NOT_FOUND");
          const options = apiOptions(instance);
          const matches = exact(options, apartmentName);
          if (matches.length !== 1) return detail("APARTMENT_NOT_FOUND", options);
          instance.setValue([matches[0].value]);
          if (!await pollLedger(() => apiSelection(instance).nonempty, 1500, check)) return detail("APARTMENT_NOT_FOUND", options);
        }
      } finally { document.body?.click(); }
      await sleepCheck(6000);
      const unit = element("selectX_UnitName");
      try {
        panel = await openPanel(unit);
        if (panel) {
          await pollLedger(() => panelOptions(panel).length, 12000, check);
          const options = panelOptions(panel);
          const option = first(options, node => topicLabel(node) === "1单元") || options[0];
          if (!option) return fail("UNIT_NOT_SELECTED");
          await clickOption(unit, panel, option, topicLabel(option));
          if (!await pollLedger(() => selectedNames(unit, panel).size || ledgerOptionSelected(option), 1500, check)) return fail("UNIT_NOT_SELECTED");
        } else {
          const instance = apiInstance("selectX_UnitName");
          if (!instance) return fail("PANEL_NOT_FOUND");
          const options = apiOptions(instance).filter(option => option.disabled !== true);
          const selected = apiSelection(instance);
          const option = first(options, option => selected.names.has(text(option.name).trim())) || options[0];
          if (!option) return fail("UNIT_NOT_SELECTED");
          instance.setValue([option.value]);
          if (!await pollLedger(() => apiSelection(instance).nonempty, 1500, check)) return fail("UNIT_NOT_SELECTED");
        }
      } finally { document.body?.click(); }
      const bedroom = element("selectX_Bedroom");
      const requested = input.bedrooms.map(name => name.trim());
      const tried = [];
      let bedroomPanel = null;
      let scrolled = 0;
      const findRoom = async name => {
        const exactOption = () => {
          const matches = panelOptions(bedroomPanel).filter(node => topicLabel(node) === name &&
            !node.disabled && !node.matches(":disabled") && node.getAttribute("aria-disabled") !== "true");
          return matches.length === 1 ? matches[0] : null;
        };
        const direct = exactOption();
        if (direct) return direct;
        const scrollerFor = () => {
          const candidates = [bedroomPanel, ...bedroomPanel.querySelectorAll("*")].filter(node => visible(node) &&
            node.clientHeight > 0 && node.scrollHeight > node.clientHeight && node.querySelector(".xm-option"));
          return first(candidates, node => !candidates.some(other => other !== node && node.contains(other)));
        };
        for (let round = 0; round < 5; round += 1) {
          for (let step = 0; step < 40; step += 1) {
            check();
            const scroller = scrollerFor();
            if (!scroller) return null;
            const before = scroller.scrollTop;
            scroller.scrollTop += 300;
            scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
            scrolled += 1;
            await sleepCheck(150);
            const found = exactOption();
            if (found) return found;
            if (scroller.scrollTop === before || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) break;
          }
          if (round === 4) break;
          const scroller = scrollerFor();
          if (!scroller) return null;
          scroller.scrollTop = 0;
          scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
          await sleepCheck(150);
          const found = exactOption();
          if (found) return found;
        }
        return null;
      };
      const roomDetail = (missing, options = panelOptions(bedroomPanel)) => {
        const failure = detail("BEDROOM_NOT_FOUND", options, missing);
        failure.detail.searchValue = text(bedroomPanel?.querySelector(".xm-search-input")?.value);
        failure.detail.scrolled = scrolled;
        return failure;
      };
      try {
        bedroomPanel = await openPanel(bedroom);
        for (const name of requested) {
          if (!bedroomPanel) {
            const instance = apiInstance("selectX_Bedroom");
            if (!instance) return fail("PANEL_NOT_FOUND");
            if (!await pollLedger(() => apiOptions(instance).length, 10000, check)) {
              return { ...fail("BEDROOM_NOT_LOADED"), detail: { bedroomOptions: 0, searchValue: "", scrolled } };
            }
            const options = apiOptions(instance);
            const missing = requested.filter(room => exact(options, room).length !== 1);
            if (missing.length) return roomDetail(missing, options);
            instance.setValue(requested.map(room => exact(options, room)[0].value));
            if (!await pollLedger(() => requested.every(room => apiSelection(instance).names.has(room)), 12000, check)) return roomDetail(requested.filter(room => !apiSelection(instance).names.has(room)), options);
            tried.length = 0;
            break;
          }
          const option = await findRoom(name);
          if (!option) { tried.push(name); continue; }
          if (!ledgerOptionSelected(option) && !chips(bedroom).has(name)) {
            const checkbox = option.querySelector("input[type='checkbox']:not(:disabled)");
            if (checkbox) { checkbox.click(); await sleepCheck(300); }
            if (!ledgerOptionSelected(option) && !chips(bedroom).has(name)) {
              option.click();
              await sleepCheck(300);
            }
          }
        }
        if (tried.length) return roomDetail(tried);
        if (bedroomPanel) {
          const selected = () => chips(bedroom);
          if (!tried.length) await pollLedger(() => requested.every(name => selected().has(name)), 12000, check);
          const missing = [...new Set([...tried, ...requested.filter(name => !selected().has(name))])];
          if (missing.length) return roomDetail(missing);
        }
      } finally { document.body?.click(); }
      
      check();
      setValue("ID-laydate-demo", input.date);
      setValue("timeRange", input.startTime + " - " + input.endTime);
      window.startTime = input.date + " " + input.startTime + ":00";
      window.endTime = input.date + " " + input.endTime + ":00";
      const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
      setValue("TimeStr", (minutes(input.endTime) - minutes(input.startTime)) + "分钟");
      setValue("DormitoryContent", text(input.content));
      try { await attachPhoto(input.image, bytes, root); }
      catch (error) { return fail(error?.message === "DOCUMENT_CHANGED" ? "DOCUMENT_CHANGED" : "IMAGE_FAILED"); }
      check();
      return { ok: true, reason: "OK", serialized: ledgerSerialized() };
    }
    function sendTypeScope() {
      const normalized = node => text(node.textContent).trim().replace(/^[\s*＊•·]+/, "").trim();
      const labels = Array.from(document.querySelectorAll("body *")).filter(node => visible(node) && normalized(node).startsWith("联系方式"));
      const leaf = labels.filter(node => !labels.some(child => child !== node && node.contains(child)));
      const scopes = [...new Set(leaf.map(label => label.closest(".layui-form-item") || label.parentElement?.parentElement || label.nextElementSibling).filter(Boolean))];
      return scopes.length === 1 ? scopes[0] : null;
    }
    async function sendTypeRect() {
      const scope = sendTypeScope();
      if (!scope) return { ok: false, reason: "NOT_FOUND" };
      let target = null;
      for (const selector of ["div.layui-form-select", "select", "input[readonly]"]) {
        const controls = Array.from(scope.querySelectorAll(selector)).filter(visible);
        if (controls.length === 1) { target = controls[0]; break; }
      }
      target = target || scope;
      if (!visible(target) || typeof target.scrollIntoView !== "function") return { ok: false, reason: "NOT_FOUND" };
      target.scrollIntoView({ block: "center" });
      await new Promise(resolve => setTimeout(resolve, 300));
      if (!target.isConnected || !visible(target)) return { ok: false, reason: "NOT_FOUND" };
      const rect = target.getBoundingClientRect();
      return { ok: true, rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
        screen: { x: window.screenX, y: window.screenY }, chromeH: window.outerHeight - window.innerHeight, dpr: window.devicePixelRatio };
    }
    async function chooseSendType(input) {
      const allowed = ["电话", "邮件", "面谈", "短信联系"];
      const wanted = allowed.includes(input?.value) ? input.value : "";
      let applied = "";
      let value = "";
      const result = (ok, reason = "SEND_TYPE_INVALID") => ({ ok, reason: ok ? "OK" : reason,
        applied, wanted, available: [...allowed], value,
        ...(!ok ? { detail: { wanted, applied, available: [...allowed] } } : {}) });
      if (pageName() !== "FamilyAdd") return result(false, "NOT_FORM");
      const root = document.documentElement;
      // Both callers must identify the current form; never operate on a stale reply.
      if (typeof input?.docKey !== "string" || !input.docKey) return result(false, "DOCUMENT_CHANGED");
      const check = () => ledgerDocument(root, "FamilyAdd", input.docKey);
      try {
        check();
        if (!wanted) return result(false);
        const selects = Array.from(document.querySelectorAll("select#SendType"));
        if (selects.length !== 1) return result(false);
        const select = selects[0];
        const wrapper = select.closest(".single-select");
        if (!wrapper || wrapper.querySelectorAll("select#SendType").length !== 1 || select.disabled) return result(false);
        const boxes = Array.from(wrapper.children).filter(node => node.matches(".boxwrap"));
        if (boxes.length !== 1) return result(false);
        const box = boxes[0];
        const titles = Array.from(box.children).filter(node => node.matches(".select-tit"));
        const menus = Array.from(box.children).filter(node => node.matches(".select-items"));
        if (titles.length !== 1 || menus.length !== 1) return result(false);
        const title = titles[0];
        const menu = menus[0];
        if (!visible(title) || typeof title.click !== "function") return result(false);
        const options = Array.from(select.options || []);
        if (options.length !== 4 || allowed.some(name => options.filter(option => option.text === name).length !== 1) ||
          options.some(option => !option.value || option.disabled || option.parentElement?.disabled) ||
          new Set(options.map(option => option.value)).size !== 4) return result(false);
        const target = options.filter(option => option.text === wanted)[0];
        const read = () => {
          const spans = Array.from(title.children).filter(node => node.tagName === "SPAN");
          const label = spans.length === 1 && visible(spans[0]) ? text(spans[0].textContent).trim() : "";
          applied = allowed.includes(label) ? label : "";
          value = options.some(option => option.value === select.value) ? text(select.value) : "";
          return label === wanted && select.options?.[select.selectedIndex]?.text === wanted && select.value === target.value;
        };
        const bound = () => {
          check();
          if (!select.isConnected || !wrapper.isConnected || !title.isConnected || !menu.isConnected || !visible(title)) throw new Error("DOCUMENT_CHANGED");
        };
        if (read()) return result(true);
        if (!visible(menu)) title.click();
        if (!await pollLedger(() => visible(menu), 1000, bound)) { read(); return result(false); }
        const items = Array.from(menu.querySelectorAll("li")).filter(node => visible(node) && text(node.textContent).trim() === wanted &&
          !node.matches(".disabled,:disabled") && node.getAttribute("aria-disabled") !== "true");
        if (items.length !== 1 || typeof items[0].click !== "function") { read(); return result(false); }
        items[0].click();
        const matched = await pollLedger(read, 1000, bound);
        return result(Boolean(matched));
      } catch (error) {
        return result(false, error?.message === "DOCUMENT_CHANGED" ? "DOCUMENT_CHANGED" : "SEND_TYPE_INVALID");
      }
    }
    async function setSendType(input) {
      const { ok, reason, applied, wanted, available, value } = await chooseSendType(input);
      return { ok, reason, applied, wanted, available, value };
    }
    async function fillFamily(input) {
      const warnings = [];
      const warning = value => { if (!warnings.includes(value)) warnings.push(value); };
      const timeException = error => {
        const name = error && typeof error.name === "string" && /^[A-Za-z_]{1,30}$/.test(error.name) ? error.name : "Error";
        warning(`time:${name}`);
      };
      const fail = (reason, detail) => ({ ok: false, reason, serialized: "", warnings, ...(detail ? { detail } : {}) });
      let step = "sendType";
      try {
      if (pageName() !== "FamilyAdd") return fail("NOT_FORM");
      if (missingControls().missing.some(id => id !== "SendTime" && id !== "SendType")) return fail("INCOMPLETE");
      if (!input || !Array.isArray(input.students) || input.students.length !== 1 || !compact(input.content) || typeof input.feedback !== "string") return fail("INVALID_INPUT");
      const sendType = compact(input.sendType);
      const availableSendTypes = ["电话", "邮件", "面谈", "短信联系"];
      if (!sendType) return fail("SEND_TYPE_INVALID", { wanted: "", available: availableSendTypes });
      const timePayloadValid = ledgerDate(input.date) && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(text(input.time));
      const sendTime = text(input.date) + " " + text(input.time).slice(0, 5);
      const root = document.documentElement;
      const check = () => ledgerDocument(root, "FamilyAdd", input.docKey);
      check();
      step = "student";
      const empty = () => !compact(element("SendContent")?.value) && !compact(element("FamilyContent")?.value) &&
        (typeof window.GetStudentAllArrayTwo !== "function" || !selectedStudents().length) &&
        !Array.from(element("studeltidListtwo")?.querySelectorAll("tbody tr") || []).some(row => {
          const cells = Array.from(row.querySelectorAll("td"));
          return cells.length > 1 && cells.some(cell => text(cell.textContent).trim());
        });
      if (!empty()) return fail("FORM_NOT_EMPTY");
      step = "image";
      const bytes = ledgerImageBytes(input.image);
      step = "student";
      const student = input.students[0];
      if (!student || !/^[A-Za-z0-9_-]{1,80}$/.test(text(student.id)) || !text(student.name).trim()) return fail("INVALID_INPUT");
      check();
      if (!empty()) return fail("FORM_NOT_EMPTY");
      step = "time";
      let timeInput = null;
      if (!timePayloadValid) warning("time:invalid");
      try {
        timeInput = document.getElementById("SendTime");
        if (!timeInput) warning("time:no-input");
        else {
          const writeTime = () => {
                      timeInput.value = sendTime;
                      if (typeof timeInput.dispatchEvent === "function") {
                        timeInput.dispatchEvent(new Event("input", { bubbles: true }));
                        timeInput.dispatchEvent(new Event("change", { bubbles: true }));
                        timeInput.dispatchEvent(new Event("blur", { bubbles: true }));
                      }
                    };
          writeTime();
        }
      } catch (error) {
        timeException(error);
      } finally {
        try {
          if (timeInput && typeof timeInput.blur === "function") timeInput.blur();
        } catch (error) { timeException(error); }
        try {
          const blurTarget = document.body;
          if (blurTarget && typeof blurTarget.click === "function") blurTarget.click();
        } catch (error) { timeException(error); }
      }
      try {
        if (timeInput) {
          if (timeInput.value !== sendTime) {
            const jq = window.jQuery;
            if (typeof jq === "function") {
              const field = jq(timeInput);
              if (field && typeof field.val === "function") field.val(sendTime);
              if (field && typeof field.trigger === "function") field.trigger("change");
            }
          }
          if (timeInput.value !== sendTime) warning("time:not-set");
          else window.SendTime = timeInput.value;
        }
      } catch (error) { timeException(error); warning("time:not-set"); }
      step = "student";
      check();
      let studentIdMatched = false;
      let triedApi = false;
      let popupSeen = false;
      let triedSearch = "id";
      let selectedCount = 0;
      let apiStudent = null;
      const readStudentSelection = () => {
        if (typeof window.GetStudentAllArrayTwo !== 'function') return false;
        try {
          const value = window.GetStudentAllArrayTwo();
          let items = value;
          if (typeof value === 'string') {
            try { items = JSON.parse(value); } catch { items = value.split(/[,;]/).map(item => item.trim()).filter(Boolean); }
          }
          if (!Array.isArray(items)) { selectedCount = 0; return false; }
          selectedCount = items.length;
          if (items.length !== 1) return false;
          const item = items[0];
          if (item && typeof item === 'object') {
            const id = studentField(item, ['studentid', 'studentId', 'studentNo', 'studentno', '学号']);
            if (id) return id === text(student.id);
          }
          const id = item && typeof item === 'object' ? item.userid ?? item.userId ?? item.id : item;
          // The queried original object binds an opaque userid back to this exact
          // student number; raw student-number return values also match directly.
          return text(id) === text(student.id) || Boolean(apiStudent && text(id) === apiStudent.userId);
        } catch { return false; }
      };
      const studentFailure = () => fail("STUDENT_FAILED", { triedApi, popupSeen, selectedCount, triedSearch });
      if (typeof window.AddTableStudentTwoParent === 'function' && typeof window.GetStudentAllArrayTwo === 'function') {
        triedApi = true;
        const checked = await findStudent({ studentId: student.id, studentName: student.name });
        check();
        if (checked.ok) {
          apiStudent = checked.student;
          for (const argument of [apiStudent.raw, [apiStudent.raw]]) {
            try { window.AddTableStudentTwoParent(argument); } catch { /* Verify state before trying the alternate signature. */ }
            studentIdMatched = Boolean(await pollLedger(readStudentSelection, 1500, check));
            if (studentIdMatched) break;
            // Never add again after a partial or wrong selection; use the popup
            // fallback instead of multiplying entries in the school's table.
            if (selectedCount > 0) break;
          }
        }
      }
      if (!studentIdMatched) {
      try {
      const modalSearch = modal => first(Array.from(modal?.querySelectorAll('button,a,input[type="button"],input[type="submit"],[role="button"]') || [])
        .filter(visible), node => text(node.tagName === 'INPUT' ? node.value : node.textContent).trim() === '搜索');
      const studentModal = () => {
        const candidates = Array.from(document.querySelectorAll('.layui-layer,[role="dialog"],.modal')).filter(node => visible(node) &&
          modalSearch(node) && Array.from(node.querySelectorAll('input:not([type="hidden"]):not([type="button"]):not([type="submit"])')).some(visible));
        const unique = candidates.filter(node => !candidates.some(other => other !== node && other.contains(node)));
        return unique.length === 1 ? unique[0] : null;
      };
      const labels = Array.from(document.querySelectorAll('body *')).filter(node => visible(node) && /^联系学生[：:]?$/.test(text(node.textContent).trim()));
      const caption = first(labels, node => !labels.some(child => child !== node && node.contains(child)));
      const captionRect = caption?.getBoundingClientRect();
      const additions = Array.from(document.querySelectorAll('.layui-icon-add-1,[class*="add"],button,a,span,i')).filter(node => visible(node) &&
        (node.matches('.layui-icon-add-1,[class*="add"]') || /^[+＋]$/.test(text(node.textContent).trim())));
      const targets = [...new Set(additions.map(node => node.closest('button,a,[onclick],[role="button"]') || node))].filter(node => {
        if (!captionRect || node.disabled || node.getAttribute('aria-disabled') === 'true') return false;
        const rect = node.getBoundingClientRect();
        const dx = Math.max(0, captionRect.left - rect.right, rect.left - captionRect.right);
        const dy = Math.max(0, captionRect.top - rect.bottom, rect.top - captionRect.bottom);
        return Math.hypot(dx, dy) <= 200;
      });
      const uniqueTargets = targets.filter(node => !targets.some(other => other !== node && other.contains(node)));
      if (uniqueTargets.length !== 1) return studentFailure();
      const addButton = uniqueTargets[0];
      if (!addButton || typeof addButton.click !== 'function') return studentFailure();
      addButton.click();
      const modal = await pollLedger(studentModal, 5000, check);
      popupSeen = Boolean(modal) || Array.from(document.querySelectorAll('.layui-layer,[role="dialog"],.modal')).some(visible);
      if (!modal) {
        readStudentSelection();
        return studentFailure();
      } else {
        const fields = Array.from(modal.querySelectorAll('input:not([type="hidden"]):not([type="button"]):not([type="submit"])')).filter(visible);
        const search = first(fields, node => /学号|姓名/.test(node.getAttribute('placeholder') || '')) || (fields.length === 1 ? fields[0] : null);
        if (!search) return studentFailure();
        let row = null;
        for (const mode of ["id", "name"]) {
          triedSearch = mode;
          search.value = mode === "id" ? text(student.id) : text(student.name).trim();
          if (typeof search.dispatchEvent !== 'function') return studentFailure();
          search.dispatchEvent(new Event('input', { bubbles: true }));
          const searchButton = modalSearch(modal);
          if (!searchButton || typeof searchButton.click !== 'function') return studentFailure();
          searchButton.click();
          await new Promise(resolve => setTimeout(resolve, 1500));
          check();
          const rows = Array.from(modal.querySelectorAll('tr')).filter(candidate => {
            const cells = Array.from(candidate.querySelectorAll('td'));
            return cells.some(cell => text(cell.textContent).trim() === text(student.id)) &&
              cells.some(cell => text(cell.textContent).trim() === text(student.name).trim());
          });
          if (rows.length === 1) { row = rows[0]; break; }
        }
        studentIdMatched = Boolean(row);
        if (!row) return studentFailure();
        const buttons = Array.from(row.querySelectorAll('button,a,input[type="button"],[role="button"]')).filter(visible);
        const choose = first(buttons, node => text(node.tagName === 'INPUT' ? node.value : node.textContent).trim() === '选择') || buttons[0];
        if (!choose || typeof choose.click !== 'function') return studentFailure();
        const inForm = () => {
          let scope = element('studeltidListtwo');
          if (!scope) {
            for (let parent = caption?.parentElement, depth = 0; parent && parent !== document.body && depth < 5; parent = parent.parentElement, depth += 1) {
              if (parent.querySelector('table')) { scope = parent; break; }
            }
          }
          const rows = scope ? Array.from(scope.querySelectorAll('tr')).filter(node => !node.closest('.layui-layer,[role="dialog"],.modal') &&
            node.querySelectorAll('td').length > 1 && !node.querySelector('td[colspan]')) : [];
          selectedCount = rows.length;
          const matching = rows.filter(node => Array.from(node.querySelectorAll('td')).some(cell => text(cell.textContent).trim() === text(student.id)));
          return rows.length === 1 && matching.length === 1;
        };
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (attempt && (!modal.isConnected || !visible(modal))) break;
          choose.click();
          await new Promise(resolve => setTimeout(resolve, 1000));
          check();
          if ((!modal.isConnected || !visible(modal)) && inForm()) break;
        }
        studentIdMatched = inForm();
        if ((modal.isConnected && visible(modal)) || !studentIdMatched) return studentFailure();
      }
      } catch (error) { check(); throw error; }
      }
      step = "content";
      setValue("SendContent", text(input.content));
      setValue("FamilyContent", input.feedback);
      step = "image";
      await attachPhoto(input.image, bytes, root);
      check();
      step = "sendType";
      const selectedType = await chooseSendType({ value: sendType, docKey: input.docKey });
      if (!selectedType.ok) return { ...fail(selectedType.reason, selectedType.detail), applied: selectedType.applied };
      warning(`sendType:${selectedType.applied}`);
      step = "serialize";
      // Serialization remains optional; only unexpected errors outside its
      // existing tolerant wrapper are reported as an exceptional stage failure.
      const serialized = ledgerSerialized();
      return { ok: true, reason: "OK", serialized, warnings };
      } catch (error) {
        const name = typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(error.name) ? error.name : "Error";
        return fail("OPERATION_FAILED", { step, errorName: name });
      }
    }
    // 时间冲突后回列表：提示被点「确定」关掉后由面板调用，点学校表单的「取消」。
    // 只读定位按钮，不写任何表单；清掉本次提交门闩，让下一条能正常提交。
    async function cancelForm() {
      if (pageType() !== "form") return { ok: false, cancelled: false, reason: "NOT_FORM" };
      const usable = node => node && visible(node) && !node.disabled && !node.matches(":disabled") &&
        node.getAttribute("aria-disabled") !== "true";
      const label = node => compact(node.tagName === "INPUT" ? node.value : node.textContent);
      // 排除日期面板和弹层里的「取消」，只认表单自身的按钮。
      const inPopup = node => Boolean(node.closest(".layui-laydate,.laydate-main-list,.layui-layer"));
      const nodes = Array.from(document.querySelectorAll("button,a,input[type='button'],input[type='submit'],[role='button'],[onclick]"))
        .filter(node => usable(node) && !inPopup(node) && label(node) === "取消");
      const unique = nodes.filter(node => !nodes.some(other => other !== node && node.contains(other)));
      if (unique.length !== 1) return { ok: false, cancelled: false, reason: unique.length ? "AMBIGUOUS" : "NOT_FOUND" };
      const root = document.documentElement;
      const beforeURL = location.href;
      unique[0].click();
      // 同一文档内返回列表时门闩仍在，必须清掉，否则下一条会被判成 ALREADY_SUBMITTED。
      if (root.dataset.ledger543Submit) delete root.dataset.ledger543Submit;
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 150));
        if (document.documentElement !== root || location.href !== beforeURL || pageType() !== "form") {
          return { ok: true, cancelled: true };
        }
      }
      return { ok: false, cancelled: false, reason: "NO_CHANGE" };
    }

    function submit() {
      let dialog = "none";
      const unknown = reason => ({ ok: false, kind: "unknown", proof: { dialog }, reason });
      const route = pageName();
      if (!["HeartAdd", "DormitoryAdd", "FamilyAdd"].includes(route)) return Promise.resolve(unknown("NOT_FORM"));
      const missing = route === "HeartAdd" ? talkMissingControls() : ["DormitoryAdd", "FamilyAdd"].includes(route)
        ? missingControls().missing : typeof window.btnSubmit === "function" ? [] : ["btnSubmit"];
      if (missing.length) return Promise.resolve(unknown("INCOMPLETE"));
      const root = document.documentElement;
      // 文档级一次性门闩：超时/拒绝也不自动重试，刷新文档由用户决定。
      if (root.dataset.ledger543Submit) return Promise.resolve(unknown("ALREADY_SUBMITTED"));
      root.dataset.ledger543Submit = "pending";
      return new Promise(resolve => {
        const initialURL = window.location.href;
        const initialDocKey = root.dataset.ledger543DocKey;
        const originalFetch = window.fetch;
        const proto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
        const originalOpen = proto && proto.open;
        const originalSend = proto && proto.send;
        const requests = new WeakMap();
        const listeners = new Map();
        const proofFields = ["activityID", "customguid", "typefalge", "StratTime", "EndTime"];
        const actual = {};
        let settled = false;
        let networkRejected = false;
        let successClicked = false;
        let confirmClicked = false;
        let successAttempted = false;
        let confirmAttempted = false;
        let saveAttempts = 0;
        let clickPending = false;
        let dialogActive = true;
        let conflictAt = 0;
        let conflictAttempts = 0;
        let conflictClickAt = 0;
        let rejectedAt = 0;
        const startedAt = Date.now();
        const confirmDeadline = startedAt + 10000;
        const dialogDeadline = Date.now() + 150000;
        const requestDeadline = dialogDeadline;
        let requestFailureReason = "";
        const clickedConfirm = new WeakSet();
        const clickedSuccess = new WeakSet();
        let timer;
        let documentTimer;
        const net = { addCheck: 0, img: 0, heart: 0, lastStatus: null, lastContentType: "" };
        const saveNet = () => { root.dataset.ledger543Net = JSON.stringify(net); };
        saveNet();
        function requestSent(req) {
          const key = { addcheckpost: "addCheck", imgpost: "img", heartaddpost: "heart" }[req.stage];
          if (key) net[key] = 1;
          saveNet();
        }
        function responseStructure(status, contentType) {
          net.lastStatus = Number.isInteger(status) ? status : null;
          net.lastContentType = !contentType ? "" : /json/i.test(contentType) ? "json" : /html/i.test(contentType) ? "html" : "other";
          saveNet();
        }
        function finish(result) {
          if (settled) return;
          settled = true;
          root.dataset.ledger543Submit = result.kind;
          clearTimeout(timer);
          // The best-effort dialog task deliberately outlives the returned result.
          if (result.kind === "rejected" || result.kind === "time_conflict") stopDialogs();
          if (window.fetch === wrappedFetch) window.fetch = originalFetch;
          if (proto && proto.open === wrappedOpen) proto.open = originalOpen;
          if (proto && proto.send === wrappedSend) proto.send = originalSend;
          for (const [xhr, callback] of listeners) xhr.removeEventListener("loadend", callback);
          listeners.clear();
          resolve({ ...result, proof: { ...actual, ...result.proof, dialog } });
        }
        const committed = () => ({ ok: true, kind: "committed", awaitList: true, proof: { ...actual, dialog } });
        // 学校明确因时间冲突拒收：未写入任何记录，面板据此跳过该条并继续。
        const conflictResult = () => {
          stopDialogs();
          dialog = "conflict_closed";
          return { ok: false, kind: "time_conflict", reason: "TIME_CONFLICT", proof: { ...actual, dialog } };
        };
        const documentChanged = () => document.documentElement !== root || window.location.href !== initialURL ||
          Boolean(initialDocKey && root.dataset.ledger543DocKey !== initialDocKey);
        function stopDialogs() {
          dialogActive = false;
          clearInterval(documentTimer);
          window.removeEventListener("pagehide", leaving);
        }
        function pendingRequestFailure(reason) {
          if (!settled && !requestFailureReason) requestFailureReason = reason;
        }
        function leaving() {
          if (settled) return;
          if (conflictAt) return finish(conflictResult());
          if (networkRejected) return finish({ ok: false, kind: "rejected", proof: { dialog }, reason: "REJECTED" });
          if (successClicked) {
            stopDialogs();
            dialog = "success_clicked";
            return finish(committed());
          }
          if (Date.now() - startedAt >= 3000 && (documentChanged() || pageType() !== "form")) {
            stopDialogs();
            dialog = "returned_to_list";
            return finish(committed());
          }
          // An early navigation can destroy the response channel. Do not declare
          // failure here; the panel verifies the list read-only if the reply is lost.
        }
        function dialogs() {
          return dialogPrompts().map(prompt => ({ ...prompt, container: prompt.node }));
        }
        function tick() {
          if (!dialogActive) return;
          try {
            if (!renderedLedger()) {
              stopDialogs();
              if (!settled) finish(unknown("PAGE_HIDDEN"));
              return;
            }
            if (settled && (documentChanged() || pageType() !== "form")) { stopDialogs(); return; }
            if (!settled && Date.now() - startedAt >= 3000 && (documentChanged() || pageType() !== "form")) return leaving();
            const active = dialogs();
            if (Date.now() >= dialogDeadline) {
              stopDialogs();
              if (!settled) {
                if (successClicked) { dialog = "success_clicked"; finish(committed()); }
                else finish(unknown(requestFailureReason || "TIMEOUT"));
              }
              return;
            }
            const conflict = first(active, prompt => prompt.kind === "conflict");
            if (conflict) {
              if (!conflictAt) { conflictAt = Date.now(); dialog = "conflict_seen"; }
              // 识别到就先点「确定」把提示关掉；关掉后再由面板点「取消」回列表。
              const retryReady = !conflictAttempts || Date.now() - conflictClickAt >= 1500;
              if (retryReady && !clickPending) {
                const target = conflictAttempts < 3 ? promptButton(conflict.node) : null;
                if (target) {
                  conflictAttempts += 1;
                  conflictClickAt = Date.now();
                  clickPending = true;
                  void clickPrompt(conflict.node, target.button)
                    .then(gone => { if (gone) finish(conflictResult()); }, () => pendingRequestFailure("DIALOG_FAILED"))
                    .finally(() => { clickPending = false; tick(); });
                } else if (conflictAttempts >= 3 || Date.now() - conflictAt >= 3000) {
                  // 点三次仍关不掉、或压根找不到「确定」：按时间冲突收尾，
                  // 交给面板点「取消」；取消不成会停批并提示手动处理。
                  finish(conflictResult());
                }
              }
            } else if (conflictAt) {
              // 已被点掉或自行消失，同样按时间冲突收尾。
              finish(conflictResult());
            }
            // Unrelated/ambiguous layers are never clicked and are not network proof.
            const layer = active.length === 1 && active[0].kind !== "other" ? active[0] : null;
            if (layer?.kind === "confirm" && Date.now() <= confirmDeadline && !confirmAttempted && !clickPending && !clickedConfirm.has(layer.container)) {
              dialog = "confirm_seen";
              const target = promptButton(layer.node);
              if (target) {
                clickedConfirm.add(layer.container);
                confirmAttempted = true;
                clickPending = true;
                void clickPrompt(layer.node, target.button).then(gone => { confirmClicked = gone; dialog = gone ? "confirm_clicked" : "confirm_seen"; }, () => pendingRequestFailure("DIALOG_FAILED"))
                  .finally(() => { clickPending = false; tick(); });
              }
            } else if (layer?.kind === "save" && saveAttempts < 3 && !clickPending) {
              // 「提示：如果需要上传文件…是否确认保存？」：点掉它才会继续上传并真正提交。
              dialog = "save_seen";
              const target = promptButton(layer.node);
              if (target) {
                saveAttempts += 1;
                clickPending = true;
                void clickPrompt(layer.node, target.button).then(gone => { dialog = gone ? "save_clicked" : "save_seen"; }, () => pendingRequestFailure("DIALOG_FAILED"))
                  .finally(() => { clickPending = false; tick(); });
              }
            } else if (layer?.kind === "success" && !successAttempted && !clickPending && !clickedSuccess.has(layer.container)) {
              dialog = "success_seen";
              const target = promptButton(layer.node);
              if (target) {
                clickedSuccess.add(layer.container);
                successAttempted = true;
                clickPending = true;
                void clickPrompt(layer.node, target.button).then(gone => { successClicked = gone; dialog = gone ? "success_clicked" : "success_seen"; }, () => pendingRequestFailure("DIALOG_FAILED"))
                  .finally(() => { clickPending = false; tick(); });
              }
            }
            if (!settled) {
              if (networkRejected && !conflictAt) {
                // 拒绝响应与提示弹层几乎同时到达：留 1.5 秒给弹层渲染，
                // 认出时间冲突就按跳过处理，否则仍是「学校拒绝」。
                if (Date.now() - rejectedAt >= 1500) finish({ ok: false, kind: "rejected", proof: { dialog }, reason: "REJECTED" });
              } else if (successClicked) {
                dialog = "success_clicked";
                finish(committed());
              }
            }
            if (confirmClicked && successClicked) stopDialogs();
          } catch { pendingRequestFailure("DIALOG_FAILED"); }
        }
        function request(rawURL) {
          try {
            const url = new URL(rawURL, initialURL);
            if (url.origin !== new URL(initialURL).origin) return null;
            const match = /AddCheckPost|ImgPost|HeartAddPost/i.exec(url.pathname);
            return match ? { url, stage: match[0].toLowerCase(), fields: {} } : null;
          } catch { return null; }
        }
        function collect(req, body) {
          const entries = [...req.url.searchParams.entries()];
          if (body instanceof URLSearchParams || body instanceof FormData) entries.push(...body.entries());
          else if (typeof body === "string") {
            if (/^\s*\{/.test(body)) entries.push(...Object.entries(JSON.parse(body)));
            else entries.push(...new URLSearchParams(body).entries());
          }
          for (const [key, value] of entries) {
            if (proofFields.includes(key) && ["string", "number", "boolean"].includes(typeof value)) req.fields[key] = value;
          }
        }
        function observed(req, status, data, responseURL) {
          if (settled) return;
          try {
            const url = new URL(responseURL || req.url.href, initialURL);
            if (url.origin !== req.url.origin || url.pathname !== req.url.pathname || status < 200 || status >= 300 ||
                !data || typeof data !== "object") return pendingRequestFailure("BAD_RESPONSE");
            const yes = data.isok === true || data.isok === 1 || data.isok === "true" || data.isok === "1";
            const no = data.isok === false || data.isok === 0 || data.isok === "false" || data.isok === "0";
            if (no) { networkRejected = true; rejectedAt = Date.now(); tick(); return; }
            if (!yes) return pendingRequestFailure("BAD_RESPONSE");
            if (req.stage === "imgpost") {
              for (const key of ["activityID", "customguid"]) if (key in req.fields) actual[key] = req.fields[key];
            }
            if (req.stage === "heartaddpost") {
              Object.assign(actual, req.fields);
            }
            // Network success is diagnostic only. Final success requires a clicked
            // success prompt or leaving this form, followed by the panel's list check.
            tick();
          } catch { pendingRequestFailure("BAD_RESPONSE"); }
        }
        function wrappedFetch(input, init) {
          const isRequest = typeof Request !== "undefined" && input instanceof Request;
          const req = request(isRequest ? input.url : input);
          let fields = Promise.resolve();
          if (req) {
            requestSent(req);
            try {
              const hasBody = init && Object.prototype.hasOwnProperty.call(init, "body");
              if (hasBody || !isRequest) collect(req, init && init.body);
              else {
                const copy = input.clone();
                fields = (/multipart\/form-data/i.test(copy.headers.get("content-type") || "") ? copy.formData() : copy.text())
                  .then(body => collect(req, body));
              }
            } catch { fields = Promise.reject(new Error("BAD_RESPONSE")); }
            // 即使传输同步失败也不产生未处理的观察器拒绝。
            fields = fields.catch(() => { pendingRequestFailure("BAD_RESPONSE"); });
          }
          let result;
          try { result = originalFetch.apply(this, arguments); }
          catch (error) { if (req) pendingRequestFailure("NETWORK"); throw error; }
          if (req) {
            result.then(response => {
              responseStructure(response.status, response.headers.get("content-type"));
              // 先 clone，避免学校先消费正文；原 Promise/Response 原样返回。
              const copy = response.clone();
              return Promise.all([fields, copy.json()]).then(([, data]) => observed(req, response.status, data, response.url));
            }).catch(() => pendingRequestFailure("BAD_RESPONSE"));
          }
          return result;
        }
        function wrappedOpen(method, url) {
          const result = originalOpen.apply(this, arguments);
          const req = request(url);
          if (req) requests.set(this, req); else requests.delete(this);
          return result;
        }
        function wrappedSend(body) {
          const req = requests.get(this);
          if (req) {
            requestSent(req);
            try { collect(req, body); } catch { pendingRequestFailure("BAD_RESPONSE"); }
            const callback = () => {
              listeners.delete(this);
              try { responseStructure(this.status, this.getResponseHeader("content-type")); } catch { responseStructure(this.status, ""); }
              try { observed(req, this.status, this.responseType === "json" ? this.response : JSON.parse(this.responseText), this.responseURL); }
              catch { pendingRequestFailure("BAD_RESPONSE"); }
            };
            listeners.set(this, callback);
            this.addEventListener("loadend", callback, { once: true });
          }
          try { return originalSend.apply(this, arguments); }
          catch (error) { if (req) pendingRequestFailure("NETWORK"); throw error; }
        }
        try {
          if (typeof originalFetch === "function") window.fetch = wrappedFetch;
          if (proto) { proto.open = wrappedOpen; proto.send = wrappedSend; }
          window.addEventListener("pagehide", leaving, { once: true });
          timer = setTimeout(() => {
            tick();
            if (!settled) {
              if (successClicked) { dialog = "success_clicked"; finish(committed()); }
              else finish(unknown(requestFailureReason || "TIMEOUT"));
            }
            stopDialogs();
          }, Math.max(0, requestDeadline - Date.now()));
          documentTimer = setInterval(tick, 200);
          // 仅调用一次学校提交函数；观察器不发起请求，不重试。
          const result = window.btnSubmit("1");
          if (result && typeof result.then === "function") result.catch(() => {
            pendingRequestFailure("SUBMIT_FAILED");
          });
          tick();
        } catch {
          pendingRequestFailure("SUBMIT_FAILED");
        }
      });
    }

    try {
      if (["clickAdd", "fill", "fillDorm", "fillFamily", "submit", "cancelForm", "setSendType"].includes(operation) && !renderedLedger()) {
        if (operation === "submit") return { ok: false, kind: "unknown", proof: { dialog: "none" }, reason: "PAGE_HIDDEN" };
        if (operation === "cancelForm") return { ok: false, cancelled: false, reason: "PAGE_HIDDEN" };
        return { ok: false, clicked: false, reason: "PAGE_HIDDEN" };
      }
      switch (operation) {
        case "detect": {
          if (!renderedLedger()) return { pageType: "other", route: pageName() };
          const root = document.documentElement;
          if (!root.dataset.ledger543DocKey) {
            root.dataset.ledger543DocKey = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, "0")).join("");
          }
          const { missing, complete } = missingControls();
          return { docKey: root.dataset.ledger543DocKey, pageType: pageType(), activityId: activityId(), activityName: activityName(),
            complete, missing, ready: document.readyState, route: pageName(), url: location.pathname };
        }
        case "clickAdd": {
          if (pageType() !== "list") return { clicked: false, reason: "not_list" };
          const exact = new Set(["添加", "新增", "添加记录", "新增记录", "添加谈心谈话", "新增谈心谈话"]);
          const selector = "button,a,input,[onclick]";
          const usable = node => {
            if (node.offsetParent === null || !visible(node) || node.disabled || node.matches(":disabled") || node.getAttribute("aria-disabled") === "true") return false;
            for (let parent = node.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
              const style = window.getComputedStyle(parent);
              if (parent.offsetParent === null || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
            }
            return true;
          };
          const label = node => text(node.tagName === "INPUT" ? node.value : node.textContent).trim();
          const nodes = Array.from(document.querySelectorAll("a,button,input,[role='button'],[onclick],[id],[class]")).filter(usable);
          const deduplicate = matches => {
            // A matching inner label belongs to its nearest actual click target.
            const targets = [...new Set(matches.map(node => node.closest(selector) || node))].filter(usable);
            const clickable = targets.filter(node => node.matches(selector));
            // Do not let a plain wrapper discard an actionable descendant.
            const pool = clickable.length ? clickable : targets;
            return pool.filter(node => !pool.some(other => other !== node && other.contains(node)));
          };
          let candidates = deduplicate(nodes.filter(node => exact.has(label(node)) || exact.has(label(node).replace(/[\s＋+]/g, ""))));
          if (!candidates.length) {
            candidates = deduplicate(nodes.filter(node => {
              const attributes = [node.id, node.getAttribute("class"), node.getAttribute("onclick")].map(text).join(" ");
              return /add/i.test(attributes) && !/删除|编辑|导出|移除/.test(label(node));
            }));
          }
          if (!candidates.length) return { clicked: false, reason: "not_found" };
          if (candidates.length !== 1) return { clicked: false, reason: "ambiguous" };
          const candidate = candidates[0];
          const candidateTag = text(candidate.tagName).slice(0, 30);
          const candidateClass = text(candidate.getAttribute("class")).slice(0, 30);
          candidate.click();
          return { clicked: true, reason: "ok", candidateTag, candidateClass };
        }
        case "preflightStudent": {
          const checked = await findStudent(payload);
          if (!checked.ok) return checked;
          const { id, name, userId } = checked.student;
          return { ok: true, student: { id, name, userId }, reason: "OK" };
        }
        case "diagnose": return diagnose();
        case "structure": return await structure();
        case "switchLedger": return await switchLedger(payload);
        case "fill": return await fill(payload);
        case "fillDorm": return await fillDorm(payload);
        case "fillFamily": return await fillFamily(payload);
        case "setSendType": return await setSendType(payload);
        case "sendTypeRect": return await sendTypeRect();
        case "debugSelects": return Array.from(document.querySelectorAll("select")).slice(0, 10).map(node => {
          const rect = node.getBoundingClientRect();
          return { id: node.id, name: node.name, cls: text(node.getAttribute("class")).slice(0, 40),
            rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, disabled: Boolean(node.disabled),
            optionTexts: Array.from(node.options || []).slice(0, 10).map(option => text(option.text)),
            selectedText: text(node.options?.[node.selectedIndex]?.text) };
        });
        case "optionsOf": return await optionsOf(payload);
        case "dormSample": return await dormSample();
        case "dormState": return dormState();
        case "submit": return await submit();
        case "cancelForm": return await cancelForm();
        case "readResult": {
          // 仅检查学校提示容器的完整固定成功提示，不读取学生表格或返回提示文本。
          const messages = new Set(["提交成功", "提交成功！", "提交成功!", "保存成功", "保存成功！", "保存成功!", "操作成功", "操作成功！", "操作成功!"]);
          const nodes = document.querySelectorAll(".layui-layer-content,.layui-layer-msg,.layui-form-mid,.alert-success,[role='alert']");
          for (const node of nodes) {
            if ((node.offsetWidth > 0 || node.offsetHeight > 0) && messages.has(text(node.textContent).trim())) return { success: true };
          }
          return { success: null };
        }
        default: return { ok: false, reason: "UNKNOWN_OPERATION" };
      }
    } catch (error) {
      // 原始异常可能含页面数据；仅放行本文件定义的固定错误码。
      const allowed = new Set(["STUDENT_FAILED", "STUDENT_NAME_MISMATCH", "TOPIC_FAILED", "CONTROL_FAILED", "SERIALIZE_FAILED", "APARTMENT_NOT_FOUND", "UNIT_NOT_SELECTED", "BEDROOM_NOT_FOUND", "BEDROOM_NOT_LOADED", "PANEL_NOT_FOUND", "SEND_TYPE_INVALID", "TIME_INVALID", "TIME_NOT_5MIN", "STUDENT_MISMATCH", "DOCUMENT_CHANGED", "IMAGE_FAILED"]);
      const reason = allowed.has(error && error.message) ? error.message : "OPERATION_FAILED";
      if (operation === "preflightStudent") return { ok: false, student: null, reason: "BAD_RESPONSE" };
      if (["fill", "fillDorm", "fillFamily"].includes(operation)) return { ok: false, reason, serialized: "" };
      if (operation === "submit") return { ok: false, kind: "unknown", proof: { dialog: "none" }, reason };
      if (operation === "cancelForm") return { ok: false, cancelled: false, reason };
      if (operation === "readResult") return { success: null };
      if (operation === "clickAdd") return { clicked: false, reason: "not_found" };
      return { ok: false, reason };
    }
  }

  window.LedgerOps = Object.freeze({
    detect: () => ({ func: pageOperation, args: ["detect", null] }),
    clickAdd: () => ({ func: pageOperation, args: ["clickAdd", null] }),
    preflightStudent: args => ({ func: pageOperation, args: ["preflightStudent", args] }),
    fill: args => ({ func: pageOperation, args: ["fill", args] }),
    fillDorm: args => ({ func: pageOperation, args: ["fillDorm", args] }),
    fillFamily: args => ({ func: pageOperation, args: ["fillFamily", args] }),
    setSendType: args => ({ func: pageOperation, args: ["setSendType", args] }),
    sendTypeRect: () => ({ func: pageOperation, args: ["sendTypeRect", null] }),
    debugSelects: () => ({ func: pageOperation, args: ["debugSelects", null] }),
    optionsOf: args => ({ func: pageOperation, args: ["optionsOf", args] }),
    dormSample: () => ({ func: pageOperation, args: ["dormSample", null] }),
    dormState: () => ({ func: pageOperation, args: ["dormState", null] }),
    submit: () => ({ func: pageOperation, args: ["submit", null] }),
    cancelForm: () => ({ func: pageOperation, args: ["cancelForm", null] }),
    readResult: () => ({ func: pageOperation, args: ["readResult", null] }),
    diagnose: () => ({ func: pageOperation, args: ["diagnose", null] }),
    structure: () => ({ func: pageOperation, args: ["structure", null] }),
    switchLedger: args => ({ func: pageOperation, args: ["switchLedger", args] })
  });
})();
