// popup.js — 读取最近查询 + 点击重查 + 清空
const RECENT_KEY = "kuaicha_recent";

const fmtTime = (ts) => {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const render = (list) => {
  const ul = document.getElementById("recent-list");
  if (!list || list.length === 0) {
    ul.innerHTML = '<li class="empty">暂无记录</li>';
    return;
  }
  ul.innerHTML = list
    .map(
      (it) => `
      <li>
        <span class="name" title="${it.companyName}" data-name="${it.companyName}">${it.companyName}</span>
        <span class="time">${fmtTime(it.ts)}</span>
      </li>`
    )
    .join("");
};

const load = async () => {
  const data = await chrome.storage.local.get(RECENT_KEY);
  render(data[RECENT_KEY] || []);
};

document.getElementById("recent-list").addEventListener("click", async (e) => {
  const name = e.target && e.target.dataset && e.target.dataset.name;
  if (!name) return;
  // 复用 background 的 session 协议：写 session → 开新 tab
  await chrome.storage.session.set({
    kuaicha_last_query: { companyName: name, ts: Date.now() },
  });
  await chrome.tabs.create({
    url: `https://www.tianyancha.com/search?key=${encodeURIComponent(name)}`,
  });
});

document.getElementById("clear").addEventListener("click", async () => {
  await chrome.storage.local.set({ [RECENT_KEY]: [] });
  render([]);
});

load();
