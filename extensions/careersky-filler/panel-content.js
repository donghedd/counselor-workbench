/* 543-style floating panel: a persistent Shadow-DOM window on the school page.
 * The panel itself is the orchestrator, so it must survive page navigation —
 * progress and the imported table/resumes (memory only, never disk) live in
 * chrome.storage.session and the runner resumes from the current page.
 */
(async function careerskyPanel() {
  'use strict';
  if (window.__careerskyPanelLoaded) return;
  window.__careerskyPanelLoaded = true;
  if (!/^https:\/\/swpu\.careersky\.cn\//.test(location.href)) return;

  const asset = (name) => chrome.runtime.getURL(name);
  let html;
  let css;
  try {
    [html, css] = await Promise.all([
      fetch(asset('panel.html')).then((response) => response.text()),
      fetch(asset('panel.css')).then((response) => response.text())
    ]);
  } catch (_) {
    return;
  }

  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const main = parsed.querySelector('#cs-root');
  if (!main || document.getElementById('careersky-panel-host')) return;

  const host = document.createElement('div');
  host.id = 'careersky-panel-host';
  host.style.cssText = [
    'position:fixed', 'top:14px', 'right:14px', 'width:392px', 'max-height:88vh',
    'z-index:2147483647', 'border-radius:14px', 'overflow:hidden',
    'box-shadow:0 18px 44px rgba(16,40,38,.28)', 'background:#f2f4f1'
  ].join(';');
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = css.replace(/:root/g, ':host');
  shadow.append(style);

  const frame = document.createElement('div');
  frame.style.cssText = 'display:flex;flex-direction:column;max-height:88vh;';
  const bar = document.createElement('div');
  bar.style.cssText = [
    'display:flex', 'align-items:center', 'gap:8px', 'padding:6px 10px',
    'background:#176453', 'color:#fff', 'font:12px/1.6 "Microsoft YaHei",sans-serif',
    'cursor:move', 'user-select:none'
  ].join(';');
  const label = document.createElement('span');
  label.textContent = '就业网批量助手';
  label.style.cssText = 'flex:1;font-weight:600;';
  const collapse = document.createElement('button');
  collapse.type = 'button';
  collapse.textContent = '—';
  collapse.title = '折叠 / 展开';
  collapse.style.cssText = 'background:transparent;border:0;color:#fff;font-size:14px;cursor:pointer;padding:0 6px;';
  bar.append(label, collapse);

  const body = document.createElement('div');
  body.style.cssText = 'overflow:auto;max-height:calc(88vh - 30px);background:var(--canvas);';
  body.append(main);
  frame.append(bar, body);
  shadow.append(frame);

  let collapsed = false;
  collapse.addEventListener('click', () => {
    collapsed = !collapsed;
    body.hidden = collapsed;
    collapse.textContent = collapsed ? '▢' : '—';
  });

  // Drag by the title bar; position is kept for this tab only.
  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;
  bar.addEventListener('pointerdown', (event) => {
    if (event.target === collapse) return;
    dragging = true;
    const rect = host.getBoundingClientRect();
    offsetX = event.clientX - rect.left;
    offsetY = event.clientY - rect.top;
    bar.setPointerCapture(event.pointerId);
  });
  bar.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const left = Math.max(4, Math.min(window.innerWidth - 120, event.clientX - offsetX));
    const top = Math.max(4, Math.min(window.innerHeight - 40, event.clientY - offsetY));
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
    host.style.right = 'auto';
  });
  bar.addEventListener('pointerup', () => { dragging = false; });

  try {
    await import(asset('xlsx.js'));
    await import(asset('xlsx-write.js'));
    await import(asset('schema.js'));
    const { mount } = await import(asset('runner.js'));
    mount(shadow);
  } catch (_) {
    label.textContent = '就业网批量助手（加载失败，请刷新页面）';
  }
})();
