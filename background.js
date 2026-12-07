// background.js — Manifest V3 Service Worker
// 三层架构中的「编排层」：
//   1) 统一的「重建右键菜单」入口：onInstalled / onStartup / 菜单点击后都调用
//   2) 把选中的公司名写入 storage.session，并在 storage.local 记一条「最近查询」
//   3) 新标签打开天眼查搜索页；天眼查 content script 会读取 session 并自动进详情

const MENU_ID = "qiye-kuaicha-lookup";
const RECENT_KEY = "kuaicha_recent";
const SESSION_KEY = "kuaicha_last_query";
const MAX_RECENT = 20;

const ALLOWED_HOSTS = [
  "zhipin.com",      // BOSS 直聘
  "zhaopin.com",     // 智联招聘
  "liepin.com",      // 猎聘
];

function rebuildMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: '企业快查：查询“%s”',
      contexts: ["selection"],
    });
  });
}

// —— 入口：所有可能触发菜单不一致的时机都调一次 ——
chrome.runtime.onInstalled.addListener(rebuildMenu);
chrome.runtime.onStartup.addListener(rebuildMenu);

// —— 菜单点击编排 ——
chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== MENU_ID) return;

  const raw = (info.selectionText || "").trim();
  if (!raw) return;

  // 清洗：去换行/引号/前后空格
  const companyName = raw.replace(/[\r\n]+/g, " ").replace(/[“”"\'']/g, "").trim();
  if (!companyName) return;

  const url = `https://www.tianyancha.com/search?key=${encodeURIComponent(companyName)}`;

  // 1) session 给 content script 用：进入搜索页后自动点首条
  try {
    await chrome.storage.session.set({
      [SESSION_KEY]: { companyName, ts: Date.now() },
    });
  } catch (e) { /* session 存失败也不影响跳转 */ }

  // 2) local 给 popup 用：最近查询列表
  try {
    const data = await chrome.storage.local.get(RECENT_KEY);
    const list = Array.isArray(data[RECENT_KEY]) ? data[RECENT_KEY] : [];
    const next = [
      { companyName, ts: Date.now(), from: info.pageUrl || "" },
      ...list.filter((it) => it.companyName !== companyName),
    ].slice(0, MAX_RECENT);
    await chrome.storage.local.set({ [RECENT_KEY]: next });
  } catch (e) { /* 最近记录失败不阻塞跳转 */ }

  // 3) 新标签打开
  await chrome.tabs.create({ url });
});
