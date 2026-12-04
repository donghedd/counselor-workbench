"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const serverInput = document.getElementById("workbench-url");
  const codeInput = document.getElementById("pair-code");
  const pairButton = document.getElementById("pair-button");
  const status = document.getElementById("status");
  const connectionStatus = document.getElementById("connection-status");
  const executionButton = document.getElementById("connect-execution-button");
  const executionTargets = document.getElementById("execution-targets");
  const executionStatus = document.getElementById("execution-status");
  let pairing = false;
  let revision = 0;
  let controlProbeRequested = false;
  const executionMessages = Object.freeze({
    NOT_PAIRED: "请先配对本机工作台，再连接学校页面。",
    TASK_ACTIVE: "已有执行任务或连接请求，请先在工作台停止或断开后再连接。",
    TARGET_NOT_FOUND: "当前标签页没有已加载的543页面，请手动打开后重试。",
    TARGET_AMBIGUOUS: "请选择唯一的543页面。",
    TARGET_SCAN_FAILED: "无法扫描当前543页面，请检查学校页面权限并重新加载扩展。",
    TASK_NETWORK_ERROR: "无法连接本机工作台，请确认工作台已启动且地址正确。",
    TASK_TIMEOUT: "连接本机工作台超时（7秒），请稍后重试。",
    TASK_INVALID_RESPONSE: "本机工作台返回了无效连接响应，请确认地址和版本。",
    EXTENSION_UNAVAILABLE: "无法连接扩展后台，请重新打开弹窗或重新加载扩展。",
    CONNECT_FAILED: "连接未完成，请确认已配对并在学校页面登录后重试。",
    CONTROLS_CHANGED: "学校控件检查未通过，尚未继续执行。",
  });

  function showExecutionFailure(result) {
    if (!executionStatus) return;
    const suppliedCode = result && result.error;
    const code = typeof suppliedCode === "string" &&
      (Object.prototype.hasOwnProperty.call(executionMessages, suppliedCode) || /^TASK_HTTP_[45][0-9]{2}$/.test(suppliedCode)) ? suppliedCode : "CONNECT_FAILED";
    const suppliedMessage = result && result.message;
    const message = typeof suppliedMessage === "string" && suppliedMessage.length > 0 && suppliedMessage.length <= 240 ?
      suppliedMessage.replace(/[\u0000-\u001f\u007f-\u009f]/g, "") :
      executionMessages[code] || `本机工作台拒绝连接（HTTP ${code.slice(-3)}），请查看工作台诊断。`;
    // Background returns only reviewed safe diagnostics; never interpret text
    // as markup, script, URLs or executable error names.
    executionStatus.textContent = `${message} [${code}]`;
  }

  function render(result) {
    status.textContent = result.error || result.message || "";
    connectionStatus.textContent = result.connected || result.connection === "connected" ?
      "已连接工作台" : (result.paired ? "工作台未连接" : "尚未配对");
    if (result.execution_error) showExecutionFailure(result.execution_error);
    if (executionStatus && result.control_diagnostic) {
      const value = result.control_diagnostic;
      const names = ["HeartType", "ID-laydate-demo", "timeRange", "TimeStr", "Address", "HeartContent", "upload", "studeltidListtwo",
        "AddTableStudentTwoParent", "GetStudentAllArrayTwo", "ProgessFromData", "ApartmentXmSel", "btnSubmit", "pageGlobal", "pageGlobal.confirm", "customguid", "info"];
      if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 3 &&
          Object.keys(value).every(key => ["phase", "ready_state", "missing"].includes(key)) &&
          ["index.enter", "heart.inspect", "heart.prepare", "heart.session", "heart.commit"].includes(value.phase) &&
          ["loading", "interactive", "complete", "unknown"].includes(value.ready_state) &&
          Array.isArray(value.missing) && value.missing.length > 0 && value.missing.length <= names.length &&
          value.missing.every(name => typeof name === "string" && names.includes(name)) && new Set(value.missing).size === value.missing.length) {
        showExecutionFailure({ error: "CONTROLS_CHANGED" });
        executionStatus.textContent += ` 检查阶段：${value.phase}；页面加载状态：${value.ready_state}；缺少：${value.missing.join("、")}`;
        if (!controlProbeRequested) {
          controlProbeRequested = true;
          void chrome.runtime.sendMessage({ type: "inspect_control_state" }).then(probe => {
            const current = probe && probe.diagnostic;
            const flags = ["apartment_window_present", "apartment_lexical_present", "renderer_available", "topic_dom_present"];
            if (probe && probe.ok && current && Object.keys(current).length === 8 &&
                ["heart.inspect", "index.enter"].includes(current.phase) &&
                ["loading", "interactive", "complete", "unknown"].includes(current.ready_state) &&
                ["undefined", "function", "object", "boolean", "number", "string", "symbol", "bigint"].includes(current.init_function_type) &&
                flags.every(key => typeof current[key] === "boolean") && Array.isArray(current.missing) &&
                current.missing.length <= names.length && current.missing.every(name => names.includes(name)) &&
                new Set(current.missing).size === current.missing.length) {
              const yes = flag => flag ? "有" : "无";
              executionStatus.textContent += ` 当前只读检查：加载${current.ready_state}，主题window${yes(current.apartment_window_present)}，词法${yes(current.apartment_lexical_present)}，初始化函数${current.init_function_type}，渲染库${yes(current.renderer_available)}，主题DOM${yes(current.topic_dom_present)}；当前缺少${current.missing.join("、") || "无"}`;
            } else {
              const code = probe && ["TARGET_AMBIGUOUS", "TARGET_NOT_FOUND", "TARGET_CHANGED", "CONTROL_STATE_INVALID", "CONTROL_STATE_UNAVAILABLE"].includes(probe.error) ? probe.error : "CONTROL_STATE_INVALID";
              executionStatus.textContent += ` 当前只读检查失败 [${code}]`;
            }
          }).catch(() => { executionStatus.textContent += " 当前只读检查失败 [CONTROL_STATE_UNAVAILABLE]"; });
        }
      }
    }
  }

  const initialRevision = revision;
  chrome.runtime.sendMessage({ type: "get_status" }).then(result => {
    if (revision !== initialRevision || !result) return;
    // Do not overwrite an address the user has already begun entering.
    if (!serverInput.value || serverInput.value === "http://127.0.0.1:8787") {
      serverInput.value = result.server_url || "http://127.0.0.1:8787";
    }
    render(result);
  }).catch(() => {
    if (revision === initialRevision) status.textContent = "无法读取扩展状态，请重新打开此窗口。";
  });

  async function submit(event) {
    event.preventDefault();
    if (pairing) return;
    pairing = true;
    revision += 1;
    pairButton.disabled = true;
    status.textContent = "正在配对并检测已打开的543页面…";
    try {
      const result = await chrome.runtime.sendMessage({
        type: "pair",
        server_url: serverInput.value.trim(),
        code: codeInput.value.trim(),
      });
      if (!result) throw new Error("No response");
      render(result);
      if (result.ok) codeInput.value = "";
    } catch {
      status.textContent = "无法连接扩展后台，请重试。";
      connectionStatus.textContent = "连接失败";
    } finally {
      pairing = false;
      pairButton.disabled = false;
    }
  }

  pairButton.addEventListener("click", submit);
  if (pairButton.form) pairButton.form.addEventListener("submit", submit);

  let targets = [];
  if (executionButton && executionTargets && executionStatus) {
    executionButton.addEventListener("click", async event => {
      event.preventDefault();
      executionButton.disabled = true;
      executionStatus.textContent = "正在查找当前标签页中的543页面…";
      try {
        let chosen;
        if (!executionTargets.hidden && executionTargets.value !== "") {
          chosen = targets[Number(executionTargets.value)];
        } else {
          const result = await chrome.runtime.sendMessage({ type: "list_execution_targets" });
          if (!result || !result.ok) { showExecutionFailure(result || { error: "TARGET_SCAN_FAILED" }); return; }
          targets = result.targets;
          if (targets.length > 1) {
            executionTargets.replaceChildren();
            const placeholder = document.createElement("option");
            placeholder.value = "";
            placeholder.textContent = "请选择要连接的543页面";
            executionTargets.append(placeholder);
            targets.forEach((target, index) => {
              const option = document.createElement("option");
              option.value = String(index);
              option.textContent = `${target.page_type} · 页面 ${target.frame_id}`;
              executionTargets.append(option);
            });
            executionTargets.hidden = false;
            showExecutionFailure({ error: "TARGET_AMBIGUOUS", message: "发现多个543页面，请选择后再次连接。" });
            return;
          }
          if (targets.length === 0) { showExecutionFailure({ error: "TARGET_NOT_FOUND" }); return; }
          chosen = targets[0];
        }
        if (!chosen) { showExecutionFailure({ error: "TARGET_AMBIGUOUS" }); return; }
        const result = await chrome.runtime.sendMessage({ type: "connect_execution", target: {
          tab_id: chosen.tab_id, frame_id: chosen.frame_id, document_id: chosen.document_id,
        } });
        if (!result || !result.ok) { showExecutionFailure(result || { error: "TASK_INVALID_RESPONSE" }); return; }
        executionStatus.textContent = result.message || "正在连接；请返回工作台查看状态。";
      } catch {
        showExecutionFailure({ error: "EXTENSION_UNAVAILABLE" });
      } finally { executionButton.disabled = false; }
    });
  }
});
