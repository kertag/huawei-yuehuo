(() => {
  if (window.top !== window || document.getElementById("hwm-host")) return;

  const TARGET = 400;
  const UI_PAGE_SIZE = 50;
  let apps = [];
  let page = 1;
  let open = false;

  const host = document.createElement("div");
  host.id = "hwm-host";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      :host{all:initial} *{box-sizing:border-box} button,input{font:inherit}
      .fab{position:fixed;right:24px;bottom:26px;z-index:2147483646;border:0;border-radius:28px;padding:13px 19px;background:#cf0a2c;color:#fff;box-shadow:0 8px 24px #0003;cursor:pointer;font:600 14px/20px system-ui,sans-serif}
      .shade{display:none;position:fixed;inset:0;z-index:2147483645;background:#0006;font-family:system-ui,"Microsoft YaHei",sans-serif;color:#181818}.shade.on{display:block}
      .panel{position:absolute;inset:5vh 4vw;background:#f6f7f9;border-radius:18px;box-shadow:0 20px 70px #0005;display:flex;flex-direction:column;overflow:hidden}
      header{display:flex;align-items:center;gap:14px;padding:19px 24px;background:#fff;border-bottom:1px solid #e9eaed} h2{font-size:20px;margin:0;flex:1}.sub{font-size:12px;color:#777}.close,.refresh{border:0;border-radius:9px;padding:9px 14px;cursor:pointer}.refresh{background:#cf0a2c;color:#fff}.close{background:#eee;font-size:18px}
      main{padding:20px 24px;overflow:auto}.cards{display:grid;grid-template-columns:repeat(4,minmax(130px,1fr));gap:12px;margin-bottom:18px}.card{background:#fff;border:1px solid #e8e9ec;border-radius:12px;padding:15px}.label{font-size:12px;color:#777}.value{font-size:25px;font-weight:700;margin-top:5px}.good{color:#16853f}.bad{color:#cf0a2c}
      .tools{display:flex;gap:10px;align-items:center;margin-bottom:12px}.tools input{width:260px;border:1px solid #d8d9dc;border-radius:8px;padding:9px 12px;background:#fff}.hint{font-size:12px;color:#777;margin-left:auto}
      table{border-collapse:separate;border-spacing:0;width:100%;background:#fff;border:1px solid #e6e7ea;border-radius:11px;overflow:hidden;font-size:13px}th,td{text-align:left;padding:12px 14px;border-bottom:1px solid #eee}th{position:sticky;top:-20px;background:#f0f2f5;color:#555;z-index:1}tr:last-child td{border:0}.id{color:#777;max-width:260px;word-break:break-all}.mau{font-weight:700;font-variant-numeric:tabular-nums}.progress{display:flex;align-items:center;gap:9px;min-width:180px}.track{width:105px;height:8px;border-radius:6px;background:#e8e9ec;overflow:hidden}.bar{height:100%;background:#cf0a2c;border-radius:6px}.bar.ok{background:#19a34a}.pct{width:48px;text-align:right;font-variant-numeric:tabular-nums}
      .pager{display:flex;justify-content:center;align-items:center;gap:12px;padding:15px}.pager button{border:1px solid #ddd;background:#fff;border-radius:8px;padding:7px 13px;cursor:pointer}.pager button:disabled{opacity:.4;cursor:default}.empty,.loading,.error{text-align:center;padding:70px 20px;background:#fff;border-radius:12px;color:#777}.error{color:#b00020}.retry{display:block;margin:14px auto 0;border:0;border-radius:8px;padding:9px 15px;background:#cf0a2c;color:#fff;cursor:pointer}
      @media(max-width:800px){.panel{inset:2vh 10px}.cards{grid-template-columns:repeat(2,1fr)}header,main{padding:14px}.tools{flex-wrap:wrap}.hint{width:100%;margin:0}.tablewrap{overflow:auto}table{min-width:720px}}
    </style>
    <button class="fab" title="统计已上架应用本月月活">月活统计</button>
    <section class="shade"><div class="panel">
      <header><div><h2>华为应用月活统计</h2><div class="sub">本月目标：每个应用 400 MAU</div></div><button class="refresh">刷新数据</button><button class="close" title="关闭">×</button></header>
      <main><div class="loading">正在获取全部应用数据（每页 50 条）…</div></main>
    </div></section>`;
  document.documentElement.appendChild(host);

  const $ = (s) => root.querySelector(s);
  $(".fab").onclick = toggle;
  $(".close").onclick = toggle;
  $(".shade").onclick = (event) => { if (event.target === $(".shade")) toggle(); };
  $(".refresh").onclick = load;
  chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === "HWM_TOGGLE") toggle(); });

  function toggle() {
    open = !open;
    $(".shade").classList.toggle("on", open);
    $(".fab").style.display = open ? "none" : "block";
    if (open && !apps.length) load();
  }

  async function load() {
    $("main").innerHTML = '<div class="loading">正在获取全部应用数据（每页 50 条）…</div>';
    const response = await chrome.runtime.sendMessage({ type: "HWM_LOAD" }).catch((e) => ({ ok:false,error:e.message }));
    if (!response?.ok) {
      $("main").innerHTML = `<div class="error">${escapeHtml(response?.error || "加载失败")}<button class="retry">重试</button></div>`;
      $(".retry").onclick = load;
      return;
    }
    const raw = response.data.applications || [];
    apps = raw
      .filter((app) => Number(app.isOnshelf) === 1)
      .map(normalizeApp)
      .sort((a, b) => b.mau - a.mau || a.appName.localeCompare(b.appName, "zh-CN"));
    page = 1;
    render(response.data);
  }

  function normalizeApp(app) {
    const item = findCurrentMonth(app.performanceDatas || []);
    const mau = Math.max(0, Number(item?.mau) || 0);
    return { appName: app.appName || "未命名应用", appId: app.appId || "-", mau, percent: Math.min(100, mau / TARGET * 100) };
  }

  function findCurrentMonth(items) {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth() + 1;
    return items.find((item) => {
      const text = String(item?.month ?? "").trim();
      const nums = text.match(/\d+/g)?.map(Number) || [];
      if (nums.length >= 2) return nums[0] === y && nums[1] === m;
      if (/^\d{6}$/.test(text)) return Number(text.slice(0,4)) === y && Number(text.slice(4)) === m;
      return Number(text) === m;
    });
  }

  function render(meta, query = "") {
    const filtered = apps.filter((a) => !query || `${a.appName} ${a.appId}`.toLowerCase().includes(query.toLowerCase()));
    const achieved = apps.filter((a) => a.mau >= TARGET).length;
    const totalMau = apps.reduce((sum, a) => sum + a.mau, 0);
    const totalPages = Math.max(1, Math.ceil(filtered.length / UI_PAGE_SIZE));
    page = Math.min(page, totalPages);
    const rows = filtered.slice((page - 1) * UI_PAGE_SIZE, page * UI_PAGE_SIZE);
    $("main").innerHTML = `
      <div class="cards">
        <div class="card"><div class="label">已上架应用</div><div class="value">${apps.length}</div></div>
        <div class="card"><div class="label">已达标（≥400）</div><div class="value good">${achieved}</div></div>
        <div class="card"><div class="label">未达标</div><div class="value bad">${apps.length-achieved}</div></div>
        <div class="card"><div class="label">本月总 MAU</div><div class="value">${formatNumber(totalMau)}</div></div>
      </div>
      <div class="tools"><input type="search" placeholder="搜索应用名称或 App ID" value="${escapeHtml(query)}"><span class="hint">接口共返回 ${meta.total ?? apps.length} 个应用 · 数据截止 ${escapeHtml(meta.cutOffTime || "未知")}</span></div>
      <div class="tablewrap">${rows.length ? `<table><thead><tr><th>应用名称</th><th>App ID</th><th>本月实际 MAU</th><th>达标进度</th><th>状态</th></tr></thead><tbody>${rows.map(rowHtml).join("")}</tbody></table>` : '<div class="empty">没有匹配的应用</div>'}</div>
      <div class="pager"><button class="prev" ${page<=1?"disabled":""}>上一页</button><span>第 ${page} / ${totalPages} 页（共 ${filtered.length} 条，每页 50 条）</span><button class="next" ${page>=totalPages?"disabled":""}>下一页</button></div>`;
    $("input").oninput = (e) => { page = 1; render(meta, e.target.value); requestAnimationFrame(() => { const i=$("input"); i.focus(); i.setSelectionRange(i.value.length,i.value.length); }); };
    $(".prev").onclick = () => { page--; render(meta, query); };
    $(".next").onclick = () => { page++; render(meta, query); };
  }

  function rowHtml(app) {
    const ok = app.mau >= TARGET;
    return `<tr><td>${escapeHtml(app.appName)}</td><td class="id">${escapeHtml(app.appId)}</td><td class="mau">${formatNumber(app.mau)}</td><td><div class="progress"><div class="track"><div class="bar ${ok?"ok":""}" style="width:${app.percent}%"></div></div><span class="pct">${formatPercent(app.percent)}</span></div></td><td class="${ok?"good":"bad"}">${ok?"已达标":"未达标"}</td></tr>`;
  }
  function formatNumber(n) { return new Intl.NumberFormat("zh-CN").format(n); }
  function formatPercent(n) { return `${n >= 100 ? "100" : n.toFixed(1)}%`; }
  function escapeHtml(value) { const d=document.createElement("div"); d.textContent=String(value); return d.innerHTML; }
})();
