// content/tianyancha.js
// v1.2 调整：
//   1) 修复 domExtract：宽松匹配 + 扩展元素选择器，解决经营状态抓不到
//   2) 判色阈值分档：失信/劳动争议按数量分级，大公司不再一律红
//   3) 每条指标的 tip 改为「语境判断」文案，不只给结论
//   4) 顶部加「语境提醒」section（反向提醒）
//   5) 登录墙/抽取失败时给用户明确提示

(() => {
  if (window.__kuaichaInjected) return;
  window.__kuaichaInjected = true;

  const SESSION_KEY = "kuaicha_last_query";

  const SELECTORS = {
    searchFirstRow: [
      ".search-result .header .title a",
      ".search-result .title a",
      '[class*="search-result"] a[href*="/company/"]',
      "a[href*='/company/']",
    ],
  };

  // —— 工具 ——
  const pickFirst = (selectors, root = document) => {
    for (const s of selectors) {
      const el = root.querySelector(s);
      if (el) return el;
    }
    return null;
  };

  // 宽松版 DOM 抽取：找到文本包含 label 的元素，再取相邻/父级文本
  const domExtract = (label) => {
    // 扩展选择器，覆盖天眼查可能的标签元素
    const all = document.querySelectorAll(
      "span, div, td, th, dt, dd, li, em, i, label, p, a, b, strong"
    );
    for (const el of all) {
      // 用 textContent 不受 CSS 隐藏影响；去空格、去冒号后比较
      const raw = (el.textContent || "").trim().replace(/[:：]\s*$/, "");
      if (raw === label) {
        // 优先：下一个兄弟节点
        let sib = el.nextElementSibling;
        while (sib) {
          const st = (sib.textContent || "").trim();
          if (st && st !== label && !st.includes(label)) {
            return st.split("\n")[0].trim();
          }
          sib = sib.nextElementSibling;
        }
        // 兜底：父节点里去掉标签文本
        const parent = el.parentElement;
        if (parent) {
          const pt = (parent.textContent || "")
            .replace(label, "")
            .replace(/[:：]\s*/g, "")
            .trim();
          if (pt) return pt.split("\n")[0].trim();
        }
      }
    }
    return "";
  };

  // 正则兜底：抓"标签后面跟着的值"，最多抓到换行或下一个已知标签
  const grab = (re) => {
    const m = (document.body.innerText || "").match(re);
    return m ? m[1].trim() : "";
  };

  // 分段提取：把整页文本按常见标签切段，取"经营状态"后面紧邻的值
  // 解决 DOM 兄弟节点提取不稳的问题（天眼查标签和值可能在同一父节点）
  const grabSegment = (label, knownLabels) => {
    const text = document.body.innerText || "";
    // 找到 label 第一次出现的位置
    const idx = text.indexOf(label);
    if (idx === -1) return "";
    // 从 label 结束位置开始取
    const start = idx + label.length;
    // 取到换行、下一个已知标签、或 30 个字符（取最小边界）
    let end = text.length;
    // 先找换行
    const nl = text.indexOf("\n", start);
    if (nl !== -1) end = Math.min(end, nl);
    // 再找下一个已知标签
    for (const lb of knownLabels) {
      const li = text.indexOf(lb, start);
      if (li !== -1) end = Math.min(end, li);
    }
    // 截取并清洗
    let val = text.slice(start, end).trim();
    // 去掉开头的冒号/空格
    val = val.replace(/^[:：\s]+/, "").trim();
    // 只取第一段（遇到多个空格分隔的情况）
    val = val.split(/\s{2,}/)[0].trim();
    return val;
  };

  // 常见标签列表（用于分段提取时找边界）
  const KNOWN_LABELS = [
    "企业名称", "公司名称", "经营状态", "法定代表人",
    "注册资本", "实缴资本", "成立日期", "成立时间",
    "参保人数", "统一社会信用代码", "纳税人识别号",
    "企业类型", "所属行业", "注册地址", "经营范围",
    "营业期限", "登记机关", "核准日期",
  ];

  // 参保人数抽取：先尽量抓到原始文本，再清洗掉"X人 2025年报"里的年份
  const extractInsured = () => {
    // 第一步：用通用分段抓取（和其他字段一致）
    let raw = domExtract("参保人数") ||
              grabSegment("参保人数", KNOWN_LABELS) ||
              grab(/(?:参保人数)\s*([^\n]{1,30})/);
    if (!raw) return "";

    // 第二步：清洗——去掉"2025年报""2024年报"等年份后缀
    raw = raw.replace(/\d{4}\s*年报.*$/, "").trim();
    // 再去掉多余空白
    raw = raw.replace(/\s+/g, "").trim();
    return raw;
  };

  // 数字感知：读"关键词 + 数字"
  const countHit = (kw) => {
    const text = document.body.innerText || "";
    const re = new RegExp(
      `${escapeRegExp(kw)}[^\\d]{0,6}(\\d+)`,
      "g"
    );
    let max = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > max) max = n;
    }
    return max;
  };
  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // —— A. 搜索页自动点首条 ——
  const maybeAutoEnterFirst = async () => {
    let query = null;
    try {
      const data = await chrome.storage.session.get(SESSION_KEY);
      query = data && data[SESSION_KEY];
    } catch (e) { return; }
    if (!query || !query.companyName) return;
    if (!/\/search(\?|$)/.test(location.pathname + location.search)) return;

    // 检测是否被重定向到登录页
    if (/login|passport/i.test(location.href)) {
      showLoginWall();
      return;
    }

    const startedAt = Date.now();
    while (Date.now() - startedAt < 8000) {
      // 中途检测登录墙
      if (/login|passport/i.test(location.href)) {
        showLoginWall();
        return;
      }
      const link = pickFirst(SELECTORS.searchFirstRow);
      if (link && link.href) {
        try { await chrome.storage.session.remove(SESSION_KEY); } catch (e) {}
        location.href = link.href;
        return;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  };

  // 登录墙提示
  const showLoginWall = () => {
    const root = document.createElement("div");
    root.id = "kuaicha-panel";
    root.innerHTML = `
      <div class="kp-head">
        <span class="kp-logo">企业快查</span>
        <span class="kp-close" title="关闭">×</span>
      </div>
      <div class="kp-login">
        <div class="kp-login-title">需要先登录天眼查</div>
        <div class="kp-login-tip">天眼查对未登录用户限制搜索。请在当前页面登录后，再回到招聘页重新右键查询。</div>
      </div>
    `;
    document.body.appendChild(root);
    root.querySelector(".kp-close").addEventListener("click", () => root.remove());
  };

  // —— B. 抽取 ——
  const extract = () => {
    const metrics = {
      companyName: domExtract("企业名称") || domExtract("公司名称") ||
        grab(/(?:企业名称|公司名称)\s*([^\n]{2,60})/) ||
        document.title.replace(/_天眼查.*$/, "").trim(),
      // 经营状态：三段式兜底——DOM → 分段提取 → 正则
      status: domExtract("经营状态") ||
        grabSegment("经营状态", KNOWN_LABELS) ||
        grab(/(?:经营状态)\s*([^\n]{1,20})/),
      regCapital: domExtract("注册资本") ||
        grabSegment("注册资本", KNOWN_LABELS) ||
        grab(/(?:注册资本)\s*([^\n]{1,30})/),
      paidCapital: domExtract("实缴资本") ||
        grabSegment("实缴资本", KNOWN_LABELS) ||
        grab(/(?:实缴资本)\s*([^\n]{1,30})/),
      estDate: domExtract("成立日期") || domExtract("成立时间") ||
        grabSegment("成立日期", KNOWN_LABELS) ||
        grab(/(?:成立日期|成立时间)\s*([^\n]{1,20})/),
      legalRep: domExtract("法定代表人") ||
        grabSegment("法定代表人", KNOWN_LABELS) ||
        grab(/(?:法定代表人)\s*([^\n]{1,20})/),
      // 参保人数：专门抽取——天眼查格式是"2人 2025年报"，
      // 必须只取"数字+人"，否则会把"2人"+"2025年报"拼成"22025"
      insured: extractInsured(),
      // 经营范围（用于培训机构/外包交叉核对）
      scope: domExtract("经营范围") ||
        grabSegment("经营范围", KNOWN_LABELS) ||
        grab(/(?:经营范围)\s*([^\n]{5,200})/),
      address: domExtract("注册地址") || domExtract("注册地址") ||
        grabSegment("注册地址", KNOWN_LABELS) ||
        grab(/(?:注册地址|企业地址)\s*([^\n]{5,100})/),
    };

    const counts = {
      serious: countHit("失信被执行人"),
      abnormal: countHit("经营异常"),
      labor: countHit("劳动争议"),
    };

    return { metrics, counts };
  };

  // —— C. 每行自动判色（阈值分档） ——
  const judgeRows = ({ metrics, counts }) => {
    const rows = [];

    // 1. 经营状态
    if (!metrics.status) {
      rows.push({ label: "经营状态", value: "未识别", tone: "unknown",
        tip: "可能是页面结构变动或未登录，请手动查看" });
    } else if (/在业|存续|开业/.test(metrics.status)) {
      rows.push({ label: "经营状态", value: metrics.status, tone: "ok" });
    } else if (/注销|吊销|停业|清算/.test(metrics.status)) {
      rows.push({ label: "经营状态", value: metrics.status, tone: "bad",
        tip: "已非正常经营" });
    } else {
      rows.push({ label: "经营状态", value: metrics.status, tone: "warn" });
    }

    // 2. 实缴资本（横线/破折号/空/未公示/0 元 都视为未公示或为零）
    const isPaidEmpty = !metrics.paidCapital ||
      /未公示|未披露|^[-—–－—]+$|^0(元|万)?$/.test(metrics.paidCapital);
    if (isPaidEmpty) {
      const val = metrics.paidCapital && !/^[-—–－—]+$/.test(metrics.paidCapital)
        ? metrics.paidCapital : "未公示";
      rows.push({ label: "实缴资本", value: val, tone: "warn",
        tip: "认缴≠实缴，实缴未公示/为 0 时抗风险能力待验证" });
    } else {
      const n = parseFloat(metrics.paidCapital.replace(/[^\d.]/g, ""));
      if (!isNaN(n) && n === 0) {
        rows.push({ label: "实缴资本", value: metrics.paidCapital, tone: "bad",
          tip: "实缴为 0，抗风险能力弱" });
      } else {
        rows.push({ label: "实缴资本", value: metrics.paidCapital, tone: "ok" });
      }
    }

    // 3. 注册资本（仅展示）
    rows.push({ label: "注册资本(认缴)", value: metrics.regCapital || "—", tone: "muted",
      tip: "认缴制下只是承诺，重点看实缴" });

    // 4. 参保人数（不按绝对数判稳定性——大公司总部主体可能只有 2 人，
    //    小公司也可能 20 人。只对"明显异常"的提示）
    const insuredN = parseInt((metrics.insured || "").replace(/[^\d]/g, ""), 10);
    if (!metrics.insured || isNaN(insuredN)) {
      rows.push({ label: "参保人数", value: metrics.insured || "未公示", tone: "warn",
        tip: "数据缺失。注意：大公司常把社保缴在分公司，主体参保少不代表规模小" });
    } else if (insuredN === 0) {
      rows.push({ label: "参保人数", value: metrics.insured, tone: "bad",
        tip: "参保 0 人，可能为空壳/挂靠（但也可能数据未及时更新）" });
    } else {
      // 有正常数据：不判色，中性展示，让用户自己和招聘页对照
      rows.push({ label: "参保人数", value: metrics.insured, tone: "ok",
        tip: "对照招聘页宣称规模看：招聘写'百人团队'但参保个位数才需警惕" });
    }

    // 5. 成立日期（加语境：阶段，不是风险）
    if (metrics.estDate) {
      const year = parseInt(metrics.estDate.slice(0, 4), 10);
      if (!isNaN(year) && year >= new Date().getFullYear() - 1) {
        rows.push({ label: "成立日期", value: metrics.estDate, tone: "warn",
          tip: "早期公司。关键看：有无实缴、有无参保、业务是否清晰" });
      } else {
        rows.push({ label: "成立日期", value: metrics.estDate, tone: "ok" });
      }
    } else {
      rows.push({ label: "成立日期", value: "—", tone: "unknown" });
    }

    // 6. 失信被执行人（按数量分档，避免大公司一律红）
    if (counts.serious === 0) {
      rows.push({ label: "失信被执行人", value: "0 条", tone: "ok" });
    } else if (counts.serious < 10) {
      rows.push({ label: "失信被执行人", value: `${counts.serious} 条`, tone: "warn",
        tip: "有记录但数量少。大公司诉讼基数大，重点看是否集中在劳动争议/欠薪" });
    } else {
      rows.push({ label: "失信被执行人", value: `${counts.serious} 条`, tone: "bad",
        tip: "数量较多。需逐条看：是合同/知识产权纠纷（与工资关系不大）还是劳动争议" });
    }

    // 7. 经营异常
    if (counts.abnormal === 0) {
      rows.push({ label: "经营异常", value: "0 条", tone: "ok" });
    } else {
      rows.push({ label: "经营异常", value: `${counts.abnormal} 条`, tone: "warn",
        tip: "通常是地址失联/未按时年报，管理规范性存疑" });
    }

    // 8. 劳动争议（按数量分档）
    if (counts.labor === 0) {
      rows.push({ label: "劳动争议", value: "0 条", tone: "ok" });
    } else if (counts.labor < 5) {
      rows.push({ label: "劳动争议", value: `${counts.labor} 条`, tone: "warn",
        tip: "少量劳动争议，需看是欠薪/违法辞退还是普通纠纷" });
    } else {
      rows.push({ label: "劳动争议", value: `${counts.labor} 条`, tone: "bad",
        tip: "劳动争议较多，用工规范性可能存疑" });
    }

    return rows;
  };

  // —— D. 顶部结论（按行的 tone 汇总） ——
  const judgeConclusion = (rows) => {
    const bad  = rows.filter(r => r.tone === "bad").length;
    const warn = rows.filter(r => r.tone === "warn").length;

    if (bad >= 1) {
      return { level: "风险较高", color: "#dc2626", bg: "#fef2f2", text: "#7f1d1d",
        summary: "存在明显异常信号，建议谨慎考虑" };
    }
    if (warn >= 4) {
      return { level: "存在疑点", color: "#d97706", bg: "#fffbeb", text: "#78350f",
        summary: "多项指标存疑，建议面试时重点询问" };
    }
    if (warn >= 1) {
      return { level: "基本正常", color: "#2563eb", bg: "#eff6ff", text: "#1e40af",
        summary: "有少量提示项，仍可继续了解" };
    }
    return { level: "未发现明显问题", color: "#16a34a", bg: "#ecfdf5", text: "#166534",
      summary: "关键指标均正常，可正常推进" };
  };

  // —— D2. 工商特征提取（供规则引擎用） ——
  // 公司名归一化：去括号、去空格、去"有限公司/股份"等后缀，方便比对
  const normalizeCompanyName = (name) => {
    if (!name) return "";
    return name
      .replace(/[\s　()（）]/g, "")
      .replace(/(有限责任公司|股份有限公司|有限公司|集团|\(中国\)|（中国）)/g, "")
      .toLowerCase();
  };

  // 判断两个公司名是否指向同一家公司（容错括号/空格/后缀差异）
  // 规则：
  //   - 两边都有名字 → 归一化后比对（相等或互相包含）
  //   - 快照侧没名字（BOSS 选择器没抓到）→ 不丢弃，信任快照新鲜度（30 分钟内）
  //   - 天眼查侧没名字 → 同上，无法比对就按"通过"处理，宁可显示也不误杀
  const isSameCompany = (a, b) => {
    const na = normalizeCompanyName(a);
    const nb = normalizeCompanyName(b);
    if (!na || !nb) return true; // 任一侧缺失：不阻断流程

    // 完全相等
    if (na === nb) return true;

    // 互相包含（容错"XX科技" vs "北京XX科技有限公司"）
    if (na.includes(nb) || nb.includes(na)) return true;

    // 核心词匹配（取双方前 4 个字，忽略地域前缀）
    const coreA = na.replace(/^(北京|上海|广州|深圳|杭州|南京|成都|武汉)/, "").slice(0, 4);
    const coreB = nb.replace(/^(北京|上海|广州|深圳|杭州|南京|成都|武汉)/, "").slice(0, 4);
    if (coreA && coreB && (na.includes(coreB) || nb.includes(coreA))) return true;

    return false;
  };

  // 经营范围分词：把"教育咨询；技术服务；餐饮"切成行业词数组
  const tokenizeScope = (scope) => {
    if (!scope) return [];
    return scope.split(/[；;，,。\.]/)
      .map(s => s.trim())
      .filter(s => s.length >= 2 && s.length <= 20);
  };

  // 地址类型检测：返回 "normal" | "secretary" | "incubator"
  const detectAddressType = (address) => {
    if (!address) return "unknown";
    if (/商务秘书|集群注册|托管|孵化器|创业园|工位|集中办公/.test(address)) return "secretary";
    return "normal";
  };

  // 薪资归一化：把"15-30K" / "8千-1.2万" / "300-500元/天" / "6000-8000元/月" / "40元/时"
  // 统一解析为「月薪 K」的高位数
  const parseMonthlyK = (text) => {
    if (!text) return 0;
    // 先判断带斜杠的单位（时/天/月）——优先级最高
    if (/元\/?时|\/小时/.test(text)) {
      const m = text.match(/(\d+(?:\.\d+)?)/);
      return m ? (parseFloat(m[1]) * 8 * 21.75) / 1000 : 0;
    }
    if (/元\/?天|\/日/.test(text)) {
      const m = text.match(/(\d+(?:\.\d+)?)/);
      return m ? (parseFloat(m[1]) * 21.75) / 1000 : 0;
    }
    if (/元\/?月|\/月/.test(text)) {
      const m = text.match(/(\d+(?:\.\d+)?)\s*[-—～~]\s*(\d+(?:\.\d+)?)/);
      if (m) return parseFloat(m[2]) / 1000;
      const m2 = text.match(/(\d+(?:\.\d+)?)/);
      return m2 ? parseFloat(m2[1]) / 1000 : 0;
    }

    // 范围格式
    const m = text.match(/(\d+(?:\.\d+)?)\s*([Kk千万万元]*)\s*[-—～~]\s*(\d+(?:\.\d+)?)\s*([Kk千万万元]*)/);
    if (!m) return 0;
    let hi = parseFloat(m[3]);
    const unit = (m[4] || "K").toLowerCase();
    if (/[Kk]/.test(unit)) return hi;
    if (/千/.test(unit)) return hi;
    if (/万/.test(unit)) return hi * 10;
    if (hi >= 100) return hi / 1000; // 无单位大数字 → 元/月
    return hi;
  };

  // —— D2. 交叉核对：规则引擎 R1-R6 + 评分模型 D1-D5 ——
  const crossCheck = async (metrics) => {
    let snapshot = null;
    let debugInfo = "❓ 未知";
    try {
      // 用 local 存储，跨标签页读取 BOSS 页面存的快照
      const data = await chrome.storage.local.get("kuaicha_job_snapshot");
      snapshot = data && data.kuaicha_job_snapshot;
      debugInfo = snapshot ? `✅ 读到快照（公司名: "${snapshot.companyName || "空"}"）` : "❌ 未读到快照（可能 BOSS 没存，或跨标签页不共享）";
    } catch (e) {
      debugInfo = "❌ 读快照失败: " + e.message;
    }

    // 数据过期清理：快照超过 30 分钟视为过期
    if (snapshot && Date.now() - snapshot.ts > 30 * 60 * 1000) {
      debugInfo = "⏰ 快照过期（超过 30 分钟）";
      snapshot = null;
      try { await chrome.storage.local.remove("kuaicha_job_snapshot"); } catch (e) {}
    }

    // 公司名比对：快照里的公司必须和当前天眼查页面的公司是同一家，
    // 否则就是"张冠李戴"（比如从智联跳来却读到 BOSS 的旧快照）
    if (snapshot) {
      const matched = isSameCompany(snapshot.companyName, metrics.companyName);
      if (!matched) {
        debugInfo = `❌ 公司名不匹配: 快照="${snapshot.companyName || "空"}" vs 天眼查="${metrics.companyName || "空"}"`;
        snapshot = null;
        try { await chrome.storage.local.remove("kuaicha_job_snapshot"); } catch (e) {}
      } else {
        debugInfo = `✅ 公司名匹配通过: "${snapshot.companyName}"`;
      }
    }

    if (!snapshot) {
      return { debugOnly: true, debugInfo }; // 返回调试信息，不返回数据
    }

    // 快照已被本次消费，立即清理，防止后续其他页面残留显示
    try { await chrome.storage.local.remove("kuaicha_job_snapshot"); } catch (e) {}

    const scope = metrics.scope || "";
    const scopeTokens = tokenizeScope(scope);
    const addrType = detectAddressType(metrics.address);
    const insuredN = parseInt((metrics.insured || "").replace(/[^\d]/g, ""), 10);

    // 薪资归一化到「月薪 K」（和 boss.js 同一套规则）
    const salaryText = snapshot.salaryText || "";
    const salaryHigh = parseMonthlyK(salaryText);
    const foundedDate = metrics.founded || "";
    const foundedYears = (() => {
      const m = foundedDate.match(/(\d{4})/);
      return m ? new Date().getFullYear() - parseInt(m[1], 10) : null;
    })();

    const findings = [];
    const scoreDims = { D1: 0, D2: 0, D3: 0, D4: 0, D5: 0 }; // 满分 100

    // —— 规则引擎（每条规则带证据） ——

    // R1: JD 含"接受转行/带薪培训" + 经营范围含教育/培训 → 疑似培训贷 (+3 / D2=25)
    if (snapshot.jdHits && snapshot.jdHits.includes("招转培") &&
        /教育|培训|校企|职业技能|技术咨询/.test(scope)) {
      findings.push({ rule: "R1", tone: "bad", text: "疑似培训贷", evidence: "JD 含「接受无经验/带薪培训」+ 经营范围含「教育咨询」" });
      scoreDims.D2 = 25;
    }

    // R2: 岗位是"技术"但经营范围完全不含技术/软件/科技 → 业务不匹配 (+2 / D1=30)
    if (snapshot.jobCategory === "技术" && !/软件|技术|网络|科技|信息|智能|数据|互联网/.test(scope)) {
      findings.push({ rule: "R2", tone: "warn", text: "业务与岗位不匹配", evidence: `招「技术岗」但经营范围为「${scope.slice(0, 30)}」` });
      scoreDims.D1 = 30;
    }

    // R3: 岗位是"销售"但经营范围是"科技/软件" → 挂羊头卖狗肉 (+1 / D1=10)
    if (snapshot.jobCategory === "销售" && /软件|科技|网络|信息/.test(scope) &&
        !/销售|贸易|批发|零售|代理/.test(scope)) {
      findings.push({ rule: "R3", tone: "warn", text: "挂羊头卖狗肉", evidence: "招「销售岗」但经营范围偏科技，未见销售/贸易" });
      scoreDims.D1 = Math.max(scoreDims.D1, 10);
    }

    // R4: 薪资 > 20K + 成立 <1 年 + 参保=0 → 高薪诱饵 (+3 / D3=20)
    if (salaryHigh >= 20 && foundedYears !== null && foundedYears < 1 && insuredN === 0) {
      findings.push({ rule: "R4", tone: "bad", text: "高薪诱饵嫌疑", evidence: `薪资 ${salaryHigh}K + 成立 <1 年 + 参保 0 人` });
      scoreDims.D3 = 20;
    }

    // R5: 注册地址是商务秘书/集群注册 → 挂靠地址 (+1 / D4=10)
    if (addrType === "secretary") {
      findings.push({ rule: "R5", tone: "warn", text: "注册地址为托管/集群注册", evidence: `地址含「${(metrics.address.match(/商务秘书|集群注册|孵化器|托管|工位/) || [""])[0]}」` });
      scoreDims.D4 = 10;
    }

    // R6: 经营范围横跨 ≥3 个不相关行业 → 业务杂乱 (+1 / D5=15)
    const uniqueIndustries = new Set(scopeTokens.map(t => t.slice(0, 4))).size;
    if (uniqueIndustries >= 5) {
      findings.push({ rule: "R6", tone: "info", text: "经营范围较杂乱", evidence: `经营范围含 ${uniqueIndustries} 类业务` });
      scoreDims.D5 = 15;
    } else if (uniqueIndustries >= 3) {
      findings.push({ rule: "R6", tone: "info", text: "经营范围略杂", evidence: `经营范围含 ${uniqueIndustries} 类业务` });
      scoreDims.D5 = 8;
    }

    // 旧规则保留：参保=0 / 面试城市 vs 注册城市 / 外包确认（并入对应维度）
    if (!isNaN(insuredN) && insuredN === 0 && scoreDims.D3 === 0) {
      findings.push({ rule: "R7", tone: "warn", text: "参保 0 人", evidence: "天眼查显示参保 0 人，若招聘宣称有团队规模则矛盾" });
      scoreDims.D3 = Math.max(scoreDims.D3, 10);
    }

    if (snapshot.areaText && metrics.address) {
      const areaCity = (snapshot.areaText.match(/[\u4e00-\u9fa5]{2,8}(?=·|区|市|县)/) || [""])[0];
      if (areaCity && !metrics.address.includes(areaCity)) {
        findings.push({ rule: "R8", tone: "info", text: "面试地与注册地不一致", evidence: `面试在「${areaCity}」，注册在「${metrics.address.slice(0, 15)}」` });
      }
    }

    if (snapshot.jdHits && snapshot.jdHits.includes("外包/派遣") &&
        /人力资源|劳务|外包|派遣/.test(scope + metrics.companyName)) {
      findings.push({ rule: "R9", tone: "info", text: "外包属性确认", evidence: "JD 含驻场/外派 + 经营范围含人力/劳务" });
    }

    // —— 总分与分档 ——
    const totalScore = Object.values(scoreDims).reduce((a, b) => a + b, 0);
    const scoreBand = (() => {
      if (totalScore >= 71) return { level: "高度可疑", color: "#dc2626", desc: "强烈疑似套路，建议放弃" };
      if (totalScore >= 41) return { level: "较可疑", color: "#d97706", desc: "多处矛盾，谨慎考虑" };
      if (totalScore >= 16) return { level: "有疑点", color: "#d97706", desc: "存在不一致，建议面试时问清楚" };
      return { level: "一致", color: "#16a34a", desc: "JD 与工商信息未见明显矛盾" };
    })();

    if (findings.length === 0) {
      return { snapshot, findings: [], clean: true, totalScore, scoreDims, scoreBand };
    }
    return { snapshot, findings, clean: false, totalScore, scoreDims, scoreBand };
  };

  // 渲染交叉核对区（含 JD-工商一致性评分）
  const renderCrossCheck = (cross) => {
    if (!cross) return ""; // 无 BOSS 快照，不显示

    // 调试模式：显示断点信息
    if (cross.debugOnly) {
      return `
        <div class="kp-section kp-cross">
          <div class="kp-section-title">JD-工商交叉核对（调试）</div>
          <div class="kp-cross-debug">${cross.debugInfo}</div>
        </div>`;
    }

    const band = cross.scoreBand || { level: "未知", color: "#6b7280", desc: "" };

    // 评分区块
    const dimsHtml = `
      <div class="kp-score-band" style="border-color:${band.color};color:${band.color}">
        <div class="kp-score-head">
          <span class="kp-score-num">${cross.totalScore}<small>/100</small></span>
          <span class="kp-score-level">${band.level}</span>
        </div>
        <div class="kp-score-desc">${band.desc}</div>
        <div class="kp-score-dims">
          <span>D1 岗位-业务匹配: ${cross.scoreDims.D1}/30</span>
          <span>D2 培训贷话术: ${cross.scoreDims.D2}/25</span>
          <span>D3 薪资-实力: ${cross.scoreDims.D3}/20</span>
          <span>D4 地址异常: ${cross.scoreDims.D4}/10</span>
          <span>D5 经营范围杂: ${cross.scoreDims.D5}/15</span>
        </div>
      </div>`;

    if (cross.clean) {
      return `
        <div class="kp-section kp-cross">
          <div class="kp-section-title">JD-工商一致性评分</div>
          ${dimsHtml}
          <div class="kp-cross-clean">未发现明显矛盾</div>
        </div>`;
    }
    return `
      <div class="kp-section kp-cross">
        <div class="kp-section-title">JD-工商一致性评分（${cross.findings.length} 处矛盾）</div>
        ${dimsHtml}
        <ul>${cross.findings.map(f =>
          `<li class="kp-x-${f.tone}"><b>[${f.rule}] ${f.text}</b><br><span class="kp-evidence">证据：${f.evidence}</span></li>`
        ).join("")}</ul>
      </div>`;
  };

  // —— E. 语境提醒（反向提醒 + 防误导） ——
  const renderContextTips = () => {
    return `
      <div class="kp-section kp-context">
        <div class="kp-section-title">怎么看这些数据</div>
        <ul>
          <li><b>失信记录先别慌</b>：大公司诉讼基数大，重点看是否集中在<b>劳动争议/欠薪</b>。若是合同、知识产权纠纷，和你的工资关系不大。</li>
          <li><b>参保人数要对照招聘页</b>：招聘写"百人团队"但参保个位数 = 矛盾；写"初创 10 人"参保 8 人 = 合理。天眼查数据也可能不准。</li>
          <li><b>成立时间短 ≠ 坏公司</b>：关键看有无实缴、有无参保、业务是否清晰。刚成立但规范的小公司，可能比十年空壳老公司更值得聊。</li>
          <li><b>"太干净"不等于安全</b>：零诉讼、零变更、参保极少、成立很短——可能只是还没暴露问题。干净是中性信号，不是加分项。</li>
        </ul>
      </div>
    `;
  };

  // —— F. 渲染 ——
  const renderPanel = ({ metrics, rows, conclusion, cross }) => {
    const old = document.getElementById("kuaicha-panel");
    if (old) old.remove();

    const toneBadge = (tone) => {
      switch (tone) {
        case "ok":     return '<span class="kp-badge kp-ok">正常</span>';
        case "warn":   return '<span class="kp-badge kp-warn">需留意</span>';
        case "bad":    return '<span class="kp-badge kp-bad">异常</span>';
        case "unknown":return '<span class="kp-badge kp-unknown">未识别</span>';
        default:       return "";
      }
    };

    const rowsHtml = rows.map(r => `
      <div class="kp-row">
        <div class="kp-row-head">
          <span class="kp-row-label">${r.label}</span>
          ${toneBadge(r.tone)}
        </div>
        <div class="kp-row-value">${r.value || "—"}</div>
        ${r.tip ? `<div class="kp-row-tip">${r.tip}</div>` : ""}
      </div>
    `).join("");

    const root = document.createElement("div");
    root.id = "kuaicha-panel";
    root.innerHTML = `
      <div class="kp-head">
        <span class="kp-logo">企业快查</span>
        <span class="kp-close" title="关闭">×</span>
      </div>

      <div class="kp-conclusion" style="background:${conclusion.bg};color:${conclusion.text};">
        <div class="kp-conclusion-level" style="color:${conclusion.color};">${conclusion.level}</div>
        <div class="kp-conclusion-summary">${conclusion.summary}</div>
        <div class="kp-conclusion-company">${metrics.companyName || "（未识别公司名）"}</div>
      </div>

      <div class="kp-rows">
        ${rowsHtml}
      </div>

      ${renderCrossCheck(cross)}

      ${renderContextTips()}

      <div class="kp-foot">
        结论基于天眼查当前页面公开信息自动汇总，仅供参考，不构成求职或投资建议。建议结合面试感受、网络口碑综合判断。
      </div>
    `;
    document.body.appendChild(root);
    root.querySelector(".kp-close").addEventListener("click", () => root.remove());
  };

  // —— G. 入口 ——

  // 立即显示"加载中"浮层（不等数据，先给用户反馈）
  const showLoadingPanel = () => {
    const old = document.getElementById("kuaicha-panel");
    if (old) old.remove();
    const root = document.createElement("div");
    root.id = "kuaicha-panel";
    root.innerHTML = `
      <div class="kp-head">
        <span class="kp-logo">企业快查</span>
        <span class="kp-close" title="关闭">×</span>
      </div>
      <div class="kp-loading">
        <div class="kp-loading-spinner"></div>
        <div class="kp-loading-text">正在读取天眼查页面数据…</div>
      </div>
    `;
    document.body.appendChild(root);
    root.querySelector(".kp-close").addEventListener("click", () => root.remove());
    return root;
  };

  // 直接在整页文本里搜索已知经营状态关键词（兜底，不等 DOM 渲染）
  const directStatusSearch = () => {
    const text = document.body.innerText || "";
    // 按优先级匹配：先匹配最常见的"存续/在业"，再匹配其他
    const patterns = [
      { re: /经营状态[：:\s]*存续/, value: "存续" },
      { re: /经营状态[：:\s]*在业/, value: "在业" },
      { re: /经营状态[：:\s]*开业/, value: "开业" },
      { re: /经营状态[：:\s]*注销/, value: "注销" },
      { re: /经营状态[：:\s]*吊销/, value: "吊销" },
      { re: /经营状态[：:\s]*停业/, value: "停业" },
      { re: /经营状态[：:\s]*清算/, value: "清算" },
      // 如果找不到"经营状态"标签，直接搜孤立的状态词
      { re: /(?:^|\n)\s*(存续|在业|开业)\s*(?:\n|$)/, value: null },
    ];
    for (const p of patterns) {
      const m = text.match(p.re);
      if (m) {
        return p.value || m[1];
      }
    }
    return "";
  };

  // 轮询抽取：最多 3 秒，每 300ms 试一次
  const pollExtract = async (timeoutMs = 3000, intervalMs = 300) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (/login|passport/i.test(location.href)) return "loginwall";
      const { metrics } = extract();
      // 只要经营状态或注册资本抓到一个就算成功
      if (metrics.status || metrics.regCapital) {
        return { metrics, counts: extract().counts };
      }
      await new Promise(r => setTimeout(r, intervalMs));
    }
    return null;
  };

  const run = async () => {
    await maybeAutoEnterFirst();
    if (!/\/company\//.test(location.pathname)) return;

    // 详情页也检测登录墙
    if (/login|passport/i.test(location.href)) {
      showLoginWall();
      return;
    }

    // 1) 立即弹"加载中"（用户体验：马上有反馈）
    const loadingPanel = showLoadingPanel();

    // 2) 先尝试直接抽取（可能已渲染好）
    let result = extract();
    let metrics = result.metrics;
    let counts = result.counts;

    // 3) 如果经营状态还没抓到，尝试直接搜页面文本里的状态词
    if (!metrics.status) {
      const direct = directStatusSearch();
      if (direct) metrics.status = direct;
    }

    // 4) 如果经营状态和注册资本都没有，轮询等待最多 3 秒
    if (!metrics.status && !metrics.regCapital) {
      const polled = await pollExtract(3000, 300);
      if (polled === "loginwall") {
        showLoginWall();
        return;
      }
      if (polled) {
        metrics = polled.metrics;
        counts = polled.counts;
      }
    }

    // 5) 最终兜底：直接搜状态词
    if (!metrics.status) {
      const direct = directStatusSearch();
      if (direct) metrics.status = direct;
    }

    // 6) 如果全部字段都空，显示登录墙
    const allEmpty = !metrics.status && !metrics.regCapital && !metrics.insured;
    if (allEmpty) {
      showLoginWall();
      return;
    }

    // 7) 替换"加载中"为正式浮层
    loadingPanel.remove();
    const rows = judgeRows({ metrics, counts });
    const conclusion = judgeConclusion(rows);
    const cross = await crossCheck(metrics);
    renderPanel({ metrics, rows, conclusion, cross });
  };

  // SPA 路由变化时重跑
  let lastUrl = location.href;
  new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      setTimeout(run, 800);
    }
  }).observe(document.body, { childList: true, subtree: true });

  run();
})();
