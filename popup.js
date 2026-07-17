const TARGET = 400;
const PAGE_SIZE = 50;
const EXTENSION_VERSION = chrome.runtime.getManifest().version;
let apps = [];
let meta = {};
let page = 1;
let query = "";
const main = document.getElementById("main");
const pinButton = document.getElementById("pin");
const isPinnedWindow = new URLSearchParams(location.search).get("pinned") === "1";

if (isPinnedWindow) {
  pinButton.textContent = "已置顶";
  pinButton.classList.add("pinned");
  pinButton.disabled = true;
} else {
  pinButton.addEventListener("click", openPinnedWindow);
}

document.getElementById("refresh").addEventListener("click", load);
load();

async function openPinnedWindow() {
  pinButton.disabled = true;
  try {
    await chrome.windows.create({
      url: chrome.runtime.getURL("popup.html?pinned=1"),
      type: "popup",
      width: 820,
      height: 660,
      focused: true
    });
    window.close();
  } catch (error) {
    pinButton.disabled = false;
    pinButton.title = `打开独立窗口失败：${error.message}`;
  }
}

async function load() {
  main.innerHTML = '<div class="message">正在获取全部应用数据（每页 50 条）…</div>';
  const response = await chrome.runtime.sendMessage({ type: "HWM_LOAD" }).catch((error) => ({ ok:false,error:error.message }));
  if (!response?.ok) {
    main.innerHTML = `<div class="message error">${escapeHtml(response?.error || "加载失败")}<button id="retry">重试</button></div>`;
    document.getElementById("retry").onclick = load;
    return;
  }
  meta = response.data;
  const metadata = meta.metadata || {};
  const metadataByName = meta.metadataByName || {};
  apps = (meta.applications || [])
    .filter((app) => Number(app.isOnshelf) === 1)
    .map((app) => {
      const byId = metadata[normalizeAppId(app.appId)];
      const byName = findByName(metadataByName, app.appName);
      return normalize(app, byId || byName || {}, byId ? "App ID" : byName ? "应用名称" : "");
    })
    .sort(sortByMauDescending);
  page = 1; query = ""; render();
}

function normalize(app, extra, matchType) {
  const performance = findCurrentMonth(app.performanceDatas || []);
  const mau = Math.max(0, Number(performance?.mau) || 0);
  return { name: app.appName || "未命名应用", id: app.appId || "-", packageName: extra.packageName || "-", icon: extra.icon || "", matchType, mau, percent: Math.min(100, mau / TARGET * 100) };
}

function normalizeName(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function normalizeAppId(value) {
  return String(value ?? "").trim().replace(/^C/, "");
}

function findByName(index, appName) {
  const name = normalizeName(appName);
  if (!name) return undefined;
  if (index[name]) return index[name];
  const candidate = Object.entries(index).find(([agcName]) => name.length >= 3 && agcName.length >= 3 && (name.includes(agcName) || agcName.includes(name)));
  return candidate?.[1];
}

function sortByMauDescending(a, b) {
  return b.mau - a.mau || a.name.localeCompare(b.name, "zh-CN");
}

function findCurrentMonth(items) {
  const now = new Date(), year = now.getFullYear(), month = now.getMonth() + 1;
  return items.find((item) => {
    const text = String(item?.month ?? "").trim();
    if (/^\d{6}$/.test(text)) return Number(text.slice(0,4)) === year && Number(text.slice(4)) === month;
    const nums = text.match(/\d+/g)?.map(Number) || [];
    if (nums.length >= 2) return nums[0] === year && nums[1] === month;
    return Number(text) === month;
  });
}

function render() {
  const filtered = apps.filter((app) => !query || `${app.name} ${app.id} ${app.packageName}`.toLowerCase().includes(query.toLowerCase()));
  const achieved = apps.filter((app) => app.mau >= TARGET).length;
  const totalMau = apps.reduce((sum, app) => sum + app.mau, 0);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  page = Math.min(page, pages);
  const rows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  main.innerHTML = `<div class="cards">
    <div class="card"><div class="label">已上架应用</div><div class="value">${apps.length}</div></div>
    <div class="card"><div class="label">已达标（≥400）</div><div class="value good">${achieved}</div></div>
    <div class="card"><div class="label">未达标</div><div class="value bad">${apps.length-achieved}</div></div>
    <div class="card"><div class="label">本月总 MAU</div><div class="value">${formatNumber(totalMau)}</div></div>
  </div><div class="tools"><input id="search" type="search" placeholder="搜索名称、App ID 或包名" value="${escapeHtml(query)}"><span class="hint">v${escapeHtml(EXTENSION_VERSION)} · MAU ${meta.total ?? apps.length} 个 · AGC ${meta.agcAppCount ?? 0} 个 · 成功关联 ${matchedCount()} 个</span></div>
  ${meta.metadataWarning ? `<div class="warning">${escapeHtml(meta.metadataWarning)}</div>` : ""}
  <div class="tablewrap">${rows.length ? `<table><thead><tr><th>应用</th><th>App ID / 包名</th><th>本月 MAU</th><th>达标进度</th><th>状态</th></tr></thead><tbody>${rows.map(rowHtml).join("")}</tbody></table>` : '<div class="empty">没有匹配的应用</div>'}</div>
  <div class="pager"><button id="prev" ${page<=1?"disabled":""}>上一页</button><span>${page} / ${pages}（共 ${filtered.length} 条）</span><button id="next" ${page>=pages?"disabled":""}>下一页</button></div>`;
  document.getElementById("search").oninput = (event) => { query=event.target.value; page=1; render(); const input=document.getElementById("search"); input.focus(); input.setSelectionRange(input.value.length,input.value.length); };
  document.getElementById("prev").onclick = () => { page--; render(); };
  document.getElementById("next").onclick = () => { page++; render(); };
}

function rowHtml(app) {
  const ok = app.mau >= TARGET;
  const icon = app.icon ? `<img class="appicon" src="${escapeAttr(app.icon)}" alt="" referrerpolicy="no-referrer">` : '<span class="appicon fallback">应</span>';
  return `<tr><td><div class="appcell">${icon}<span>${escapeHtml(app.name)}</span></div></td><td class="id"><div>${escapeHtml(app.id)}</div><div class="pkg">${escapeHtml(app.packageName)}</div></td><td class="mau">${formatNumber(app.mau)}</td><td><div class="progress"><div class="track"><div class="bar ${ok?"ok":""}" style="width:${app.percent}%"></div></div><span class="pct">${app.percent>=100?"100":app.percent.toFixed(1)}%</span></div></td><td class="${ok?"good":"bad"}">${ok?"已达标":"未达标"}</td></tr>`;
}
function formatNumber(number) { return new Intl.NumberFormat("zh-CN").format(number); }
function matchedCount() { return apps.filter((app) => app.packageName !== "-" || app.icon).length; }
function escapeHtml(value) { const element=document.createElement("div"); element.textContent=String(value); return element.innerHTML; }
function escapeAttr(value) { return escapeHtml(value).replace(/`/g, "&#96;"); }
