const PAGE_SIZE = 50;
const SERVICE = "partnerActivityService/v1/developer/queryDeveloperRewardAppList";
const AGC_APP_LIST_URL = "https://agc-drcn.developer.huawei.com/agc/edge/amis/app-manage/v1/app/list";

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "HWM_LOAD") return;
  loadWithHuaweiTab(sender)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => sendResponse({ ok: false, error: friendlyError(error) }));
  return true;
});

async function loadWithHuaweiTab(sender) {
  const resolved = await resolveHuaweiTab(sender);
  try {
    if (resolved.temporary) await waitForTabComplete(resolved.tabId, 30000);
    await waitForDeveloperApi(resolved.tabId, 30000);
    return await loadInPage(resolved.tabId);
  } finally {
    if (resolved.temporary) await chrome.tabs.remove(resolved.tabId).catch(() => {});
  }
}

async function resolveHuaweiTab(sender) {
  if (sender.tab?.id && sender.tab.url?.startsWith("https://developer.huawei.com/")) {
    return { tabId: sender.tab.id, temporary: false };
  }
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active?.id && active.url?.startsWith("https://developer.huawei.com/")) {
    return { tabId: active.id, temporary: false };
  }
  const tabs = await chrome.tabs.query({ url: "https://developer.huawei.com/*" });
  if (tabs[0]?.id) return { tabId: tabs[0].id, temporary: false };
  const tab = await chrome.tabs.create({
    url: "https://developer.huawei.com/consumer/cn/",
    active: false
  });
  if (!tab.id) throw new Error("无法创建开发者联盟临时页面");
  return { tabId: tab.id, temporary: true };
}

async function loadInPage(tabId) {
  const result = await queryApplicationsWithRetry(tabId, 30000);
  if (!result) throw new Error("页面没有返回查询结果，请刷新页面后重试");
  if (!result.ok) throw new Error(result.error || "接口请求失败");
  const metadataResult = await loadAppMetadata();
  return { ...result.data, ...metadataResult };
}

async function waitForDeveloperApi(tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => Boolean(globalThis.AUI2?.OPENGW?.createGWService && globalThis.AUI2?.LOGIN)
    });
    if (results?.[0]?.result) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("开发者联盟接口初始化超时");
}

async function queryApplicationsWithRetry(tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastResult;
  while (Date.now() < deadline) {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: queryAllApplications,
      args: [SERVICE, PAGE_SIZE]
    });
    lastResult = results?.[0]?.result;
    if (lastResult?.ok || !/LOGIN_REQUIRED|登录|login/i.test(lastResult?.error || "")) return lastResult;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return lastResult;
}

async function loadAppMetadata() {
  try {
    return formatMetadataResult(await queryAgcMetadataDirect());
  } catch (directError) {
    // AGC 会对裸请求返回 401；自动借助临时 AGC 页面建立其运行时鉴权环境。
    try {
      const fallback = await loadAppMetadataFromAgcTab(true);
      if (fallback) return fallback;
    } catch (fallbackError) {
      return {
        metadata: {},
        metadataWarning: `包名和图标暂未获取：AGC 自动鉴权失败（${String(fallbackError?.message || fallbackError)}）`
      };
    }
    return { metadata: {}, metadataWarning: `包名和图标暂未获取：${String(directError?.message || directError)}` };
  }
}

async function queryAgcMetadataDirect() {
  const allApps = [];
  let fromRecCount = 1;
  let totalCount = Infinity;
  while (allApps.length < totalCount) {
    const url = new URL(AGC_APP_LIST_URL);
    url.search = new URLSearchParams({
      nameFuzzyQuery: "",
      fromRecCount: String(fromRecCount),
      maxReqCount: String(PAGE_SIZE),
      orderBy: "1",
      returnVersionList: "1",
      packageType: "7",
      appDevelopStatus: "1"
    });
    const httpResponse = await fetch(url, { credentials: "include", cache: "no-store" });
    if (!httpResponse.ok) throw new Error(`AGC 接口请求失败（HTTP ${httpResponse.status}）`);
    const rawResponse = await httpResponse.json();
    const response = rawResponse?.body?.queryAppListRsp || rawResponse?.body?.appListInfoRsp || rawResponse?.data || rawResponse;
    const list = response?.appList || response?.apps || response?.list || [];
    if (!Array.isArray(list)) throw new Error(rawResponse?.message || rawResponse?.msg || "AGC 应用列表返回格式无法识别");
    totalCount = Number(response?.totalCount ?? response?.pageInfo?.totalCount ?? list.length);
    allApps.push(...list);
    if (!list.length || list.length < PAGE_SIZE) break;
    fromRecCount += PAGE_SIZE;
  }
  return buildMetadata(allApps);
}

function buildMetadata(allApps) {
  const metadata = {};
  const metadataByName = {};
  for (const app of allApps) {
    const appId = normalizeMetadataAppId(app.appId ?? app.appID);
    if (!appId) continue;
    const preferredVersion = app.versionList?.[0] || app.serviceVersionList?.[0];
    const languages = preferredVersion?.languages || app.languages || [];
    const language = languages.find((item) => item.language === app.defaultLang) || languages[0];
    const entry = {
      packageName: app.packageName || app.bundleName || "",
      icon: app.appIcon || language?.deviceMaterials?.[0]?.appIcon || "",
      agcAppId: appId,
      appName: app.appName || app.name || ""
    };
    metadata[appId] = entry;
    const normalizedName = String(entry.appName).normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
    if (normalizedName) metadataByName[normalizedName] = entry;
  }
  return { ok: true, metadata, metadataByName, agcAppCount: allApps.length };
}

function normalizeMetadataAppId(value) {
  return String(value ?? "").trim().replace(/^C/, "");
}

function formatMetadataResult(result) {
  if (!result?.ok) throw new Error(result?.error || "AGC 应用信息请求失败");
  const count = Object.keys(result.metadata || {}).length;
  return {
    metadata: result.metadata || {},
    metadataByName: result.metadataByName || {},
    metadataCount: count,
    agcAppCount: result.agcAppCount || count,
    metadataWarning: count ? "" : "AGC 接口未返回可关联的 HarmonyOS 应用，请确认当前团队账号正确。"
  };
}

async function loadAppMetadataFromAgcTab(createIfMissing = false) {
  const tabs = await chrome.tabs.query({ url: "https://developer.huawei.com/consumer/*/service/josp/agc/*" });
  let tab = tabs.find((item) => item.id && item.status === "complete");
  let temporaryTabId;
  try {
    if (!tab?.id && createIfMissing) {
      tab = await chrome.tabs.create({
        url: "https://developer.huawei.com/consumer/cn/service/josp/agc/index.html#/myApp",
        active: false
      });
      temporaryTabId = tab.id;
      await waitForTabComplete(tab.id, 30000);
    }
    if (!tab?.id) return null;
    await waitForAgcApi(tab.id, 30000);
    const result = await queryAgcMetadataWithRetry(tab.id, 60000);
    return formatMetadataResult(result);
  } catch (error) {
    if (createIfMissing) throw error;
    return null;
  } finally {
    if (temporaryTabId) await chrome.tabs.remove(temporaryTabId).catch(() => {});
  }
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(done, timeoutMs, new Error("AGC 临时页面加载超时"));
    function onUpdated(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") done();
    }
    function done(error) {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      error ? reject(error) : resolve();
    }
    chrome.tabs.get(tabId).then((current) => {
      if (current.status === "complete") done();
      else chrome.tabs.onUpdated.addListener(onUpdated);
    }).catch(done);
  });
}

async function waitForAgcApi(tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => Boolean(globalThis.AGC_API?.API_AMIS?.queryAppList)
    });
    if (results?.[0]?.result) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("AGC 鉴权环境初始化超时");
}

async function queryAgcMetadataWithRetry(tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "AGC 鉴权尚未就绪";
  while (Date.now() < deadline) {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: queryAgcMetadata
    });
    const result = results?.[0]?.result;
    if (result?.ok) return result;
    lastError = result?.error || "AGC 应用信息请求失败";
    // 页面运行时先出现，团队与鉴权上下文稍后才完成；初始化期间接口会返回 401/403。
    if (!/(?:status code|HTTP)?\s*(?:401|403)|unauthorized|forbidden/i.test(lastError)) {
      throw new Error(lastError);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`等待 AGC 鉴权完成超时；最后一次错误：${lastError}`);
}

async function queryAgcMetadata() {
  try {
    const agc = globalThis.AGC_API;
    if (!agc?.API_AMIS?.queryAppList) throw new Error("AGC 页面尚未加载完成，请刷新“我的应用”页面");
    const metadata = {};
    const metadataByName = {};
    const allApps = collectRenderedApps();
    let fromRecCount = 1;
    const maxReqCount = 50;
    let totalCount = Infinity;
    while (allApps.length < totalCount) {
      const rawResponse = await agc.API_AMIS.queryAppList({
        params: {
          nameFuzzyQuery: "",
          fromRecCount,
          maxReqCount,
          orderBy: 1,
          returnVersionList: 1,
          packageType: 7,
          appDevelopStatus: 1
        },
        preventErrorMsgbox: true
      });
      const response = rawResponse?.body?.queryAppListRsp || rawResponse?.body?.appListInfoRsp || rawResponse?.data || rawResponse;
      const list = response?.appList || response?.apps || response?.list || [];
      if (!Array.isArray(list)) throw new Error("AGC 应用列表返回格式无法识别");
      totalCount = Number(response?.totalCount ?? response?.pageInfo?.totalCount ?? list.length);
      allApps.push(...list);
      if (!list.length || list.length < maxReqCount) break;
      fromRecCount += maxReqCount;
    }
    const objectIds = [];
    for (const app of allApps) {
      const appId = normalizeAgcAppId(app.appId ?? app.appID);
      if (!appId) continue;
      const preferredVersion = app.versionList?.[0] || app.serviceVersionList?.[0];
      const languages = preferredVersion?.languages || app.languages || [];
      const language = languages.find((item) => item.language === app.defaultLang) || languages[0];
      const icon = app.appIcon || language?.deviceMaterials?.[0]?.appIcon || "";
      const entry = { packageName: app.packageName || app.bundleName || "", icon, agcAppId: appId, appName: app.appName || app.name || "" };
      metadata[appId] = entry;
      const normalizedName = normalizeAgcAppName(entry.appName);
      if (normalizedName) metadataByName[normalizedName] = entry;
      if (icon && !/^https?:\/\//i.test(icon)) objectIds.push(icon);
    }
    if (objectIds.length && agc.API_CFS?.generateFilesDownlodUrl) {
      for (let index = 0; index < objectIds.length; index += 20) {
        const rawResponse = await agc.API_CFS.generateFilesDownlodUrl({ objectIds: objectIds.slice(index, index + 20) });
        const response = rawResponse?.body?.generateFilesDownlodUrlRsp || rawResponse?.body || rawResponse?.data || rawResponse;
        for (const info of response?.urlsInfo || response?.urlInfoList || []) {
          for (const value of Object.values(metadata)) {
            if (value.icon === info.objectId) value.icon = info.url || "";
          }
        }
      }
    }
    return { ok: true, metadata, metadataByName, agcAppCount: allApps.length };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }

  function normalizeAgcAppName(value) {
    return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  }

  // delegate 的 appId 带 C 前缀，AGC app/list 的 appId 不带该前缀。
  function normalizeAgcAppId(value) {
    return String(value ?? "").trim().replace(/^C/, "");
  }

  function collectRenderedApps() {
    const found = new Map();
    for (const element of document.querySelectorAll("*")) {
      const key = Object.keys(element).find((name) => name.startsWith("__vueParentComponent"));
      let component = key ? element[key] : null;
      let depth = 0;
      while (component && depth++ < 12) {
        const candidates = [component.proxy?.appList, component.data?.appList, component.setupState?.appList];
        for (const list of candidates) {
          if (!Array.isArray(list)) continue;
          for (const app of list) {
            const id = normalizeAgcAppId(app?.appId ?? app?.appID);
            if (id && (app.packageName || app.appName)) found.set(id, app);
          }
        }
        component = component.parent;
      }
    }
    return [...found.values()];
  }
}

function friendlyError(error) {
  const text = String(error?.message || error || "未知错误");
  if (/AUI2|登录|login/i.test(text)) return "自动加载开发者联盟登录态失败，请稍后重试。";
  return text;
}

async function queryAllApplications(serviceName, pageSize) {
  try {
    const api = globalThis.AUI2?.OPENGW;
    const login = globalThis.AUI2?.LOGIN;
    if (!api?.createGWService || !login?.isLogin?.()) {
      throw new Error("LOGIN_REQUIRED");
    }

    const request = api.createGWService(serviceName, {
      csZone: login.getSiteId(),
      prefix: false,
      reqType: 1
    });
    const applications = [];
    let current = 1;
    let total = Infinity;
    let cutOffTime = "";

    while (applications.length < total) {
      const response = await request({ current, pageSize });
      if (!response || Number(response.code) !== 0 || !response.result) {
        throw new Error(response?.message || response?.msg || `第 ${current} 页请求失败`);
      }
      const payload = JSON.parse(response.result.resultString || "{}");
      const rows = Array.isArray(payload.appPerfDataList) ? payload.appPerfDataList : [];
      total = Number(payload.pageInfo?.totalCount ?? rows.length);
      cutOffTime = payload.cutOffTime || cutOffTime;
      applications.push(...rows);
      if (!rows.length || rows.length < pageSize) break;
      current += 1;
      if (current > 1000) throw new Error("分页数量异常，已停止请求");
    }
    return { ok: true, data: { applications, total, cutOffTime, pageSize } };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}
