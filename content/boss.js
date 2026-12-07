// content/boss.js
// BOSS 直聘：职位检测手动按钮
//   - 职位详情页（/job_detail/）：直接显示按钮
//   - 职位列表页（/web/geek/jobs 等）：仅当用户点中某个职位卡片（有选中态）才显示按钮
//
// 约束：全程 try/catch，只读 DOM，不发请求

(() => {
  if (window.__kuaichaBossInjected) return;
  window.__kuaichaBossInjected = true;

  try {
    routeTick();
    // SPA 路由变化 + 列表选中态变化时重新评估
    setInterval(routeTick, 800);
  } catch (e) { /* 静默退出 */ }

  function routeTick() {
    const path = location.pathname;

    // ① 职位详情页：直接注入按钮
    if (/\/job_detail\//.test(path)) {
      injectButtonIfAbsent();
      return;
    }

    // ② 列表页：检测是否有"被选中/高亮"的职位卡片
    if (/\/web\/geek\/jobs/.test(path) || /\/jobs/.test(path)) {
      const selectedCard = detectSelectedCard();
      if (selectedCard) {
        injectButtonIfAbsent(selectedCard);
      } else {
        removeButton(); // 未选中任何职位 → 不显示按钮
      }
      return;
    }

    // 其他页面：移除按钮
    removeButton();
  }

  // 检测列表页里"当前选中"的职位卡片
  // BOSS 列表页选中态常见 class：.active / .selected / [class*="active"]
  function detectSelectedCard() {
    const candidates = [
      ".job-list-box .active",
      ".job-card-wrapper.active",
      '[class*="job-card"].active',
      '[class*="job-item"].active',
      '.job-list .selected',
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function injectButtonIfAbsent(selectedCard) {
    if (document.getElementById("kuaicha-boss-fab")) return;
    const fab = document.createElement("div");
    fab.id = "kuaicha-boss-fab";
    fab.innerHTML = "企业快查";
    fab.dataset.context = selectedCard ? "list-selected" : "detail";
    document.body.appendChild(fab);
    fab.addEventListener("click", () => runCheck(selectedCard));
  }

  function removeButton() {
    const fab = document.getElementById("kuaicha-boss-fab");
    if (fab) fab.remove();
    const panel = document.getElementById("kuaicha-boss-panel");
    if (panel) panel.remove();
  }

  // —— 检测逻辑 ——
  async function runCheck(selectedCard) {
    const old = document.getElementById("kuaicha-boss-panel");
    if (old) old.remove();

    // 列表页选中态：从卡片里读薪资/公司名；详情页：从页面主体读
    const isList = !!selectedCard;
    const root = selectedCard || document;

    const pick = (selectors) => {
      for (const s of selectors) {
        const el = root.querySelector(s);
        if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
      }
      return "";
    };

    const SEL = isList ? {
      // 列表卡片内选择器（结构更紧凑）
      jobTitle: [".job-name", '[class*="job-name"]', ".job-title", "a span"],
      salary:  [".salary", '[class*="salary"]', ".job-salary"],
      // 公司名：必须是公司链接（href 含 /companys/），排除职位名
      company: ['a[href*="/companys/"] .name', '.company-info a[href*="/companys/"]', '.company-name a[href*="/companys/"]'],
      area:    [".job-area", ".area", '[class*="area"]'],
      jobDesc: [".info-desc", '[class*="info-desc"]'],
    } : {
      // 详情页选择器——公司名只从"企业信息区块"找，绝不用 title 兜底
      jobTitle: [".job-banner .name", ".job-title", '[class*="job-title"] h1', "h1"],
      salary:  [".job-banner .salary", ".salary", ".job-salary", '[class*="salary"]', '.info-primary .salary'],
      jobDesc: [".job-sec-text", ".job-detail-section", '[class*="job-sec"]', ".describtion", '.job-description'],
      // 公司名：优先企业信息区块的链接（href 含 /companys/）
      company: [
        '.company-info a[href*="/companys/"]',
        '.sider-company a[href*="/companys/"]',
        'a[href*="/companys/"]',
      ],
      area:    [".job-area", '[class*="job-area"]', '.address', '.location'],
    };

    const salaryText = pick(SEL.salary);
    const jobTitle   = pick(SEL.jobTitle);
    const jobDesc    = pick(SEL.jobDesc);
    const areaText   = pick(SEL.area);

    // —— 公司名：放弃 DOM 选择器（一直猜错），改用"URL + title"精确提取 ——
    let companyName = extractCompanyNameFromPage();

    if (!salaryText && !jobDesc) {
      showPanel([{ tone: "info", text: isList
        ? "列表卡片里没读到薪资/JD，请点开详情页再检测"
        : "未读到职位数据，请手动查看" }]);
      return;
    }

    const warnings = [];

    // ① 薪资宽度
    const salary = analyzeSalary(salaryText);
    if (salary.warn === "wide") {
      warnings.push({ tone: "warn", text: `薪资跨度异常（${salary.lo}-${salary.hi}K，相差 ${salary.ratio.toFixed(1)} 倍），可能是引流挂岗` });
    } else if (salary.warn === "missing") {
      warnings.push({ tone: "info", text: "未标注薪资，建议主动询问" });
    } else if (salary.lo && salary.hi) {
      // 单数字（lo==hi）当作日结/时薪折算月薪显示
      const label = (salary.lo === salary.hi) ? "约合月薪" : "薪资范围";
      warnings.push({ tone: "ok", text: `${label} ${salary.lo}-${salary.hi}K（跨度正常）` });
    } else if (salary.raw) {
      // 兜底：解析失败但有原文，直接显示原文
      warnings.push({ tone: "info", text: `薪资：${salary.raw}` });
    }

    // ② JD 话术（列表页卡片没完整 JD，可能检测不到）
    const jdHits = analyzeJobDesc(jobDesc);

    // ②.5 岗位分类（供天眼查交叉匹配用）
    const jobCategory = classifyJob(jobTitle, jobDesc);

    if (jdHits.includes("招转培")) {
      warnings.push({ tone: "warn", text: "JD 含「接受转行/带薪培训/学历不限」话术，警惕招转培套路" });
    }
    if (jdHits.includes("外包/派遣")) {
      warnings.push({ tone: "info", text: "JD 含「驻场/外派/外包」字样，确认用工主体" });
    }
    if (jdHits.length === 0) {
      warnings.push({ tone: "info", text: isList
        ? "列表卡片 JD 摘要太短，未检测到套路话术（点开详情可更准确）"
        : "JD 未命中常见套路话术" });
    }

    // ③ 存快照（用 local 存储，跨标签页共享给天眼查浮层）
    const snapshotData = {
      source: "BOSS直聘",
      companyName,
      jobTitle,
      jobCategory,
      salaryText,
      areaText,
      jdHits,
      ts: Date.now(),
      url: location.href,
    };
    let snapshotStatus = "❓";
    try {
      await chrome.storage.local.set({ kuaicha_job_snapshot: snapshotData });
      snapshotStatus = "✅ 已存";
    } catch (e) {
      snapshotStatus = "❌ 失败:" + e.message;
    }

    warnings.push({ tone: "info", text: `快照状态: ${snapshotStatus}（公司名: "${companyName || "未抓到"}"）` });
    warnings.push({ tone: "info", text: "右键选中公司名跳天眼查可看交叉核对" });

    showPanel(warnings);
  }

  // 薪资分析：统一换算成「月薪 K」，再判跨度
  // 兼容格式：
  //   15-30K / 8千-1.2万 / 1.5-3万/月       → 范围格式
  //   300-500元/天 / 30-40元/时 / 6000-8000元/月  → 范围格式带单位
  //   500元/天 / 40元/时                     → 单数字（日结/时薪）
  function analyzeSalary(text) {
    if (!text) return { missing: true, warn: "missing" };

    // 第一步：先看是否含「范围」（数字-数字）
    const rangeMatch = text.match(/(\d+(?:\.\d+)?)\s*([Kk千万万元]*)\s*[-—～~]\s*(\d+(?:\.\d+)?)\s*([Kk千万万元]*)/);

    let loK, hiK;
    if (rangeMatch) {
      let lo = parseFloat(rangeMatch[1]);
      let hi = parseFloat(rangeMatch[3]);
      const u1 = (rangeMatch[2] || "").toLowerCase();
      const u2 = (rangeMatch[4] || "").toLowerCase();
      loK = normalizeToMonthlyK(lo, u1, text);
      hiK = normalizeToMonthlyK(hi, u2, text);
    } else {
      // 第二步：单数字（如 "500元/天" "40元/时"）
      const singleMatch = text.match(/(\d+(?:\.\d+)?)\s*([Kk千万万元]*)/);
      if (!singleMatch) return { missing: false, warn: "", raw: text };
      let v = parseFloat(singleMatch[1]);
      const u = (singleMatch[2] || "").toLowerCase();
      hiK = normalizeToMonthlyK(v, u, text);
      loK = hiK; // 单数字当作上下限相等
    }

    loK = Math.round(loK * 10) / 10;
    hiK = Math.round(hiK * 10) / 10;

    if (hiK <= 0) return { missing: false, warn: "", raw: text };

    // 跨度判断（单数字不算跨度异常）
    const ratio = hiK > loK ? hiK / loK : 1;
    if (rangeMatch && ratio > 3) {
      return { missing: false, warn: "wide", lo: loK, hi: hiK, ratio, raw: text };
    }
    return { missing: false, warn: "", lo: loK, hi: hiK, ratio, raw: text };
  }

  // 把任意单位换算成「月薪 K」
  // 规则（按出现顺序判断）：
  //   K / k         → 已经是 K
  //   千           → 已经是 K（8千 = 8K）
  //   万           → ×10（1万 = 10K）
  //   元/时        → ×8 小时 × 21.75 天 / 1000（40元/时 ≈ 7K）
  //   元/天        → ×21.75 天 / 1000（500元/天 ≈ 10.9K）
  //   元/月        → /1000（8000元/月 = 8K）
  //   无单位 + 数字 ≥ 100 → 视为「元/月」（如 6000-8000）
  //   无单位 + 数字 < 100 → 视为 K（BOSS 默认省略 K）
  function normalizeToMonthlyK(value, unit, fullText) {
    // 先判断「元/时」「元/天」「元/月」这种带斜杠的单位（优先级最高）
    if (/元\/?时|\/小时|\/时$/.test(fullText)) return (value * 8 * 21.75) / 1000;
    if (/元\/?天|\/日$/.test(fullText)) return (value * 21.75) / 1000;
    if (/元\/?月|\/月$/.test(fullText)) return value / 1000;

    // 再判断 K/千/万 这种独立单位
    if (/[Kk]/.test(unit)) return value;
    if (/千/.test(unit)) return value;
    if (/万/.test(unit)) return value * 10;

    // 无单位兜底
    if (value >= 100) return value / 1000;
    return value;
  }

  function analyzeJobDesc(text) {
    if (!text) return [];
    const hits = [];
    if (/接受转行|无经验|学历不限|零基础|热爱学习|带薪培训|岗前培训/.test(text)) {
      hits.push("招转培");
    }
    if (/驻场|外派|甲方项目|客户现场|外包/.test(text)) {
      hits.push("外包/派遣");
    }
    return hits;
  }

  // 岗位分类器：基于职位名+JD 关键词，输出大类别
  // 返回："技术" | "销售" | "运营" | "培训" | "其他"
  function classifyJob(jobTitle, jobDesc) {
    const text = `${jobTitle || ""} ${jobDesc || ""}`;
    if (/Java|Python|前端|后端|开发|工程师|算法|测试|运维|架构|数据分析|产品经理|UI|UX|设计师/.test(text)) {
      return "技术";
    }
    if (/销售|招商|顾问|客户代表|业务员|地推|电销|渠道/.test(text)) {
      return "销售";
    }
    if (/运营|新媒体|文案|编辑|市场|推广|直播|电商/.test(text)) {
      return "运营";
    }
    if (/教师|讲师|培训师|教练|辅导员/.test(text)) {
      return "培训";
    }
    return "其他";
  }

  // 从 BOSS 页面精确提取公司名（只依赖 document.title）
  // BOSS 真实 title 格式：
  //   「Java开发（南京-双休）招聘」_中软国际招聘-BOSS直聘
  //   即：「职位名招聘」_公司名招聘-BOSS直聘
  function extractCompanyNameFromPage() {
    const title = document.title || "";

    // ① BOSS 标准格式：」_公司名招聘-BOSS直聘（可信度最高，无需关键词验证）
    let m = title.match(/」_\s*([^_」]+?)招聘\s*[-—–]\s*BOSS直聘/);
    if (m && m[1]) {
      const name = m[1].trim();
      if (name.length >= 2) return name;
    }

    // ② 通用格式：_公司名招聘-BOSS直聘（位置不同但同样是 BOSS 后缀）
    m = title.match(/_\s*([^_」]+?)招聘\s*[-—–]\s*BOSS直聘/);
    if (m && m[1]) {
      const name = m[1].trim();
      if (name.length >= 2) return name;
    }

    // ③ 兜底：职位名-公司名 格式（其他招聘站）
    m = title.match(/[-—–｜|·]\s*([^-—–｜|·]{2,40}?)\s*(?:[-—–｜|·]|$)/);
    if (m && m[1]) {
      const name = m[1].trim();
      if (/(公司|有限|集团|科技|工作室|事务所|中心|院|社|店|厂|国际)/.test(name)) return name;
    }

    return "";
  }

  function showPanel(warnings) {
    const old = document.getElementById("kuaicha-boss-panel");
    if (old) old.remove();

    const panel = document.createElement("div");
    panel.id = "kuaicha-boss-panel";
    panel.innerHTML = `
      <div class="kbp-head">
        <span>企业快查 · 岗位自查</span>
        <span class="kbp-close" title="关闭">×</span>
      </div>
      <ul class="kbp-list">
        ${warnings.map(w => `<li class="kbp-${w.tone}">${w.text}</li>`).join("")}
      </ul>
      <div class="kbp-foot">提示仅基于当前页面文案，结合面试与天眼查交叉核对更准确</div>
    `;
    document.body.appendChild(panel);
    panel.querySelector(".kbp-close").addEventListener("click", () => panel.remove());
  }
})();
