/**
 * utils.js - 工具函数和枚举常量
 * 挂载到全局 window.Utils
 */

/**
 * 造价咨询类归档文件类型
 * 依据《业务档案归档管理办法》第六条「造价咨询业务归档内容」
 * 合同、成果、原始资料、过程、评价、回访参与 AI 摘录；
 * 拟承接/申请书/实施情况/任务书/其它附件仅存储
 */
const COST_DOC_TYPES = {
  cost_project_intake: { label: '拟承接项目情况表', required: false, batchSelectable: false, storeOnly: true },
  cost_application: { label: '委托咨询申请书', required: false, batchSelectable: false, storeOnly: true },
  cost_contract: { label: '造价咨询合同', required: true },
  cost_implementation: { label: '实施项目情况表', required: false, batchSelectable: false, storeOnly: true },
  cost_task_book: { label: '造价咨询项目任务书', required: false, batchSelectable: false, storeOnly: true },
  cost_raw_material: { label: '造价咨询业务原始资料', required: true },
  cost_result: { label: '造价咨询成果文件', required: true },
  cost_process: { label: '造价咨询过程文件', required: true },
  cost_evaluation: { label: '造价咨询工作履约评价表', required: true },
  cost_return_visit: { label: '咨询工作回访记录', required: true },
  cost_other_attach: { label: '其它附件', required: false, batchSelectable: false, storeOnly: true }
};

const COST_DOC_TYPE_CODES = Object.keys(COST_DOC_TYPES);

/**
 * PPP咨询类归档文件类型
 * 依据《业务档案归档管理办法》（2026-4修订）第五条「PPP咨询业务归档内容」
 * 顺序与第五条一致；中标类文档参与 AI 摘录，其余归档材料仅存储（不转 MD、不提取）
 * win_public / win_notice / evaluation / handover_list / other_attach 与招标类共用编码
 */
const CONSULT_DOC_TYPES = {
  consult_comparison_doc: { label: '咨询比选文件', required: true },
  consult_comparison_apply: { label: '比选申请文件', required: true, batchSelectable: false, storeOnly: true },
  consult_comparison_notice: { label: '比选公告', required: true, batchSelectable: false, storeOnly: true },
  win_public: { label: '中标公示', required: true },
  win_notice: { label: '中标通知书', required: true },
  consult_contract: { label: '委托咨询合同', required: true },
  consult_early_work: { label: '前期工作及批复（如工可报告及批复等）', required: false },
  consult_process: { label: '过程文件（咨询报告、汇报文件等）', required: true, batchSelectable: false, storeOnly: true },
  consult_report_record: { label: '咨询报告编写记录表', required: true },
  consult_report: { label: '咨询报告', required: true },
  consult_financial_model: { label: '财务测算模型', required: true, batchSelectable: false, storeOnly: true },
  evaluation: { label: '咨询服务履约评价表', required: true },
  consult_report_approval: { label: '咨询成果批复', required: true, batchSelectable: false, storeOnly: true },
  consult_ndrc_registration: { label: '发改委入库信息', required: true, batchSelectable: false, storeOnly: true },
  handover_list: { label: '交接资料清单', required: true, batchSelectable: false, storeOnly: true },
  consult_authorization: { label: '授权文件（实施机构、政府出资人代表）', required: false, batchSelectable: false, storeOnly: true },
  consult_archive_stats: { label: '公司项目资料归档统计表', required: true, batchSelectable: false, storeOnly: true },
  other_attach: { label: '其它附件', required: false, batchSelectable: false, storeOnly: true }
};

const CONSULT_DOC_TYPE_CODES = Object.keys(CONSULT_DOC_TYPES);

/** 与招标类共用编码的类型（不作为「咨询专属类型」从招标类中剔除） */
const SHARED_DOC_TYPE_CODES = ['win_public', 'win_notice', 'evaluation', 'handover_list', 'other_attach'];

/** 咨询专属类型（招标代理项目不展示） */
const CONSULT_ONLY_DOC_TYPE_CODES = CONSULT_DOC_TYPE_CODES.filter(
  (code) => !SHARED_DOC_TYPE_CODES.includes(code)
);

/** 咨询专属类型定义（仅用于「编码→中文名」映射） */
const CONSULT_ONLY_DOC_TYPES = Object.fromEntries(
  Object.entries(CONSULT_DOC_TYPES).filter(([code]) => !SHARED_DOC_TYPE_CODES.includes(code))
);

/** 造价项目统计表 A–P 列对应字段（Q 列及以后不使用） */
const COST_FIELD_KEYS = [
  'projectNo',
  'projectName',
  'industry',
  'costServiceContent',
  'costAmount',
  'mileage',
  'roadLevel',
  'projectOverview',
  'contractAmount',
  'contractName',
  'clientUnit',
  'entrustDate',
  'projectManager',
  'techManager',
  'otherMembers'
];

/** 造价项目字段展示名（对齐统计表 A–P 列） */
const COST_FIELD_LABELS = {
  projectNo: '编号',
  projectName: '项目名称',
  industry: '行业',
  costServiceContent: '造价咨询内容',
  costAmount: '造价金额（万元）',
  mileage: '里程km',
  roadLevel: '道路等级',
  projectOverview: '项目概况',
  contractAmount: '合同金额（万元）',
  contractName: '合同名称',
  clientUnit: '委托单位',
  entrustDate: '合同日期',
  projectManager: '项目负责人',
  techManager: '技术负责人',
  otherMembers: '其他人员'
};

window.Utils = {

  // ==================== 枚举常量 ====================

  /**
   * 业务枚举值（来自需求文档）
   */
  ENUMS: {
    projectType: ['招投标', '政府采购', '招投标+政府采购'],
    tenderType: ['规划编制', '项目业主', '项目管理', '可研', '勘察', '设计', '勘察设计', '设计施工总承包', '设备材料', '施工', '施工监理', '试验检测', '保险', '其他'],
    tenderMethod: ['邀请招标', '公开招标', '竞争性谈判', '竞争性磋商', '询价', '单一来源采购', '比选'],
    buildType: ['新建', '改扩建', '养护/大中修'],
    roadLevel: ['高速公路', '一级路', '二级路'],
    sealUnit: ['招标人', '招标代理', '招标人+招标代理', '招标人+招标代理+交易中心', '招标人+交易中心', '招标代理+交易中心', '其他'],
    industry: ['公路', '水运', '航空', '铁路', '市政', '建筑房地产', '电力', '化工医药', '机械电子', '能源工业', '冶金矿产', '农林水利', '轻纺食品', '环保', '旅游', '其它']
  },

  /**
   * 中国省级行政区（所属地域下拉；归档路径一级目录）
   */
  PROVINCES: [
    '北京市','上海市','天津市','重庆市',
    '黑龙江省','山西省','辽宁省','吉林省',
    '湖北省','湖南省','青海省','山东省',
    '贵州省','河北省','江苏省','浙江省',
    '安徽省','福建省','江西省','河南省',
    '广东省','海南省','四川省','云南省',
    '陕西省','甘肃省','新疆维吾尔自治区',
    '西藏自治区','内蒙古自治区','广西壮族自治区',
    '宁夏回族自治区','香港特别行政区','澳门特别行政区',
    '台湾省'
  ],

  /**
   * 文档类型定义
   * batchSelectable: false 表示一键提取分类复选框永久禁用
   */
  DOC_TYPES: {
    tender_notice: { label: '招标公告截图', required: true },
    tender_doc: { label: '招标文件', required: true },
    win_notice: { label: '中标通知书', required: true },
    win_public: { label: '中标公示', required: true },
    // 2026-10-25: 履约评价、交接清单部分项目天然缺失，改为非必传
    evaluation: { label: '履约评价', required: false },
    contract: { label: '代理服务合同', required: true },
    // 2026-08-27: 评标报告、交接清单 — 整类仅存（不转 MD、不提取），排在其它附件之前
    bid_eval_report: { label: '评标报告', required: true, batchSelectable: false, storeOnly: true },
    handover_list: { label: '交接清单', required: false, batchSelectable: false, storeOnly: true },
    // 2026-10-18: 招标项目固定文件夹结构引入的类型，整类仅存（不转 MD、不提取）
    // 2026-12-09: 批复改为必传（工可/初步设计/施工图审批），确实没有的上传说明文件兜底
    approval: { label: '批复（工可/初步设计/施工图审批）', required: true, batchSelectable: false, storeOnly: true },
    prequal_notice: { label: '资格预审公告', required: false, batchSelectable: false, storeOnly: true },
    prequal_doc: { label: '资格预审文件', required: false, batchSelectable: false, storeOnly: true },
    prequal_review: { label: '评审报告（资格预审）', required: false, batchSelectable: false, storeOnly: true },
    other_attach: { label: '其它附件', required: false, batchSelectable: false, storeOnly: true },
    ...COST_DOC_TYPES,
    // 咨询专属类型（仅用于编码→中文名映射；招标项目按分类过滤后不展示）
    ...CONSULT_ONLY_DOC_TYPES
  },

  COST_DOC_TYPES,
  COST_DOC_TYPE_CODES,
  CONSULT_DOC_TYPES,
  CONSULT_DOC_TYPE_CODES,
  COST_FIELD_KEYS,
  COST_FIELD_LABELS,

  /**
   * 按业务分类取可上传的文档类型
   * - 招标代理：全部招标类文档
   * - 咨询：通用文档，隐藏招标专用类型
   * - 造价咨询：仅《归档管理办法》第六条列明的造价类文件
   * @param {'tender'|'consult'|'cost'} categoryCode
   * @returns {Object}
   */
  getDocTypesForCategory(categoryCode) {
    const all = this.DOC_TYPES || {};
    const costKeys = new Set(this.COST_DOC_TYPE_CODES || []);
    if (categoryCode === 'cost') {
      return Object.fromEntries(
        Object.entries(all).filter(([code]) => costKeys.has(code))
      );
    }
    if (categoryCode === 'consult') {
      // PPP咨询：严格按《归档管理办法》第五条目录顺序返回
      return { ...CONSULT_DOC_TYPES };
    }
    const tenderOnly = new Set(this.TENDER_ONLY_DOC_TYPES || []);
    const consultOnly = new Set(CONSULT_ONLY_DOC_TYPE_CODES);
    return Object.fromEntries(
      Object.entries(all).filter(([code]) => {
        if (costKeys.has(code)) return false;
        if (consultOnly.has(code)) return false;
        if (categoryCode !== 'tender' && tenderOnly.has(code)) return false;
        return true;
      })
    );
  },

  /**
   * 「从文件夹导入」核心必传类型（缺失仅高亮提示，不阻断）
   * 与 DOC_TYPES.required 解耦，避免影响逐类上传/复核流程
   * @param {'tender'|'consult'|'cost'} [categoryCode]
   * @returns {string[]}
   */
  getFolderImportRequired(categoryCode) {
    if (categoryCode === 'consult') {
      return [
        'consult_comparison_doc',
        'consult_comparison_apply',
        'consult_comparison_notice',
        'consult_contract',
        'consult_report',
        'win_notice'
      ];
    }
    if (categoryCode === 'cost') {
      return ['cost_contract', 'cost_result', 'cost_process', 'cost_evaluation'];
    }
    return this.FOLDER_IMPORT_REQUIRED;
  },

  /**
   * 「从文件夹导入」核心必传类型（招标代理默认口径，兼容旧调用）
   */
  FOLDER_IMPORT_REQUIRED: [
    'contract',
    'tender_doc',
    'bid_eval_report',
    'win_notice'
  ],

  /**
   * 仅招标类项目使用的文档类型（非招标项目不展示对应上传卡片）
   */
  TENDER_ONLY_DOC_TYPES: ['approval', 'prequal_notice', 'prequal_doc', 'prequal_review'],

  /**
   * 上传文件类型（与 server/utils/fileTypes.js 保持同步）
   * - pdf / image / docx / pptx / xlsx：MineRU 转 MD，可提取
   * - md/markdown/txt：直读文本，可提取
   * - 其余扩展名：仅存储，不可提取
   * - bid_eval_report / handover_list / other_attach：整类仅存储，不转 MD、不提取
   */
  FILE_TYPES: {
    PDF_EXTS: ['.pdf'],
    IMAGE_EXTS: ['.jpg', '.jpeg', '.png'],
    OFFICE_MINERU_EXTS: ['.docx', '.pptx', '.xlsx'],
    /** 需 MineRU 转 MD（与 IMAGE/OFFICE 列表保持同步，避免 getter 兼容问题） */
    MINERU_EXTS: ['.pdf', '.jpg', '.jpeg', '.png', '.docx', '.pptx', '.xlsx'],
    TEXT_EXTS: ['.md', '.markdown', '.txt'],
    STORE_ONLY_EXTS: [
      '.doc',
      '.xls',
      '.ppt',
      '.zip', '.rar', '.7z',
      '.html', '.htm', '.mht'
    ],
/** 整类仅存储的文档类型（与 server STORE_ONLY_DOC_TYPES 同步） */
    STORE_ONLY_DOC_TYPES: [
      'bid_eval_report',
      'handover_list',
      'other_attach',
      'approval',
      'prequal_notice',
      'prequal_doc',
      'prequal_review',
      'cost_project_intake',
      'cost_application',
      'cost_implementation',
      'cost_task_book',
      'cost_other_attach',
      // 咨询类：咨询报告/编写记录表/前期工作及批复/比选文件/中标类可提取，其余仅存储
      'consult_comparison_apply',
      'consult_comparison_notice',
      'consult_process',
      'consult_financial_model',
      'consult_report_approval',
      'consult_ndrc_registration',
      'consult_authorization',
      'consult_archive_stats'
    ],
    get ALLOWED_EXTS() {
      return [...this.MINERU_EXTS, ...this.TEXT_EXTS, ...this.STORE_ONLY_EXTS];
    },
    get ACCEPT_ATTR() {
      return this.ALLOWED_EXTS.join(',');
    }
  },

  /**
   * @param {string} fileName
   * @returns {string} 小写扩展名（含点）
   */
  getFileExt(fileName) {
    if (!fileName) return '';
    const idx = String(fileName).lastIndexOf('.');
    if (idx < 0) return '';
    return String(fileName).slice(idx).toLowerCase();
  },

  /** 是否允许上传 */
  isAllowedFile(fileName) {
    return this.FILE_TYPES.ALLOWED_EXTS.includes(this.getFileExt(fileName));
  },

  /** 允许上传格式提示文案（不含点，顿号分隔） */
  getAllowedExtHintText() {
    return this.FILE_TYPES.ALLOWED_EXTS.map(ext => ext.slice(1)).join('、');
  },

  /** 文档类型是否整类仅存储（评标报告 / 交接清单 / 其它附件等） */
  isStoreOnlyDocType(docType) {
    if (docType && this.DOC_TYPES[docType] && this.DOC_TYPES[docType].storeOnly) return true;
    return this.FILE_TYPES.STORE_ONLY_DOC_TYPES.includes(docType);
  },

  /**
   * 是否需 MineRU 转 MD（整类仅存类型否）
   * @param {string} fileName
   * @param {string} [docType]
   */
  needsMineruFile(fileName, docType) {
    if (this.isStoreOnlyDocType(docType)) return false;
    return this.FILE_TYPES.MINERU_EXTS.includes(this.getFileExt(fileName));
  },

  /**
   * 可 AI 提取（MinerU 类型 / md / txt；整类仅存类型一律不可提取）
   * @param {string} fileName
   * @param {string} [docType]
   */
  isExtractableFile(fileName, docType) {
    if (this.isStoreOnlyDocType(docType)) return false;
    const ext = this.getFileExt(fileName);
    return this.FILE_TYPES.MINERU_EXTS.includes(ext)
      || this.FILE_TYPES.TEXT_EXTS.includes(ext);
  },

  /** 仅存储扩展名 */
  isStoreOnlyFile(fileName) {
    return this.FILE_TYPES.STORE_ONLY_EXTS.includes(this.getFileExt(fileName));
  },

  /**
   * 是否按仅存储展示/统计（扩展名仅存，或整类仅存）
   * @param {string} fileName
   * @param {string} [docType]
   */
  isStoreOnlyUpload(fileName, docType) {
    return this.isStoreOnlyDocType(docType) || this.isStoreOnlyFile(fileName);
  },

  /**
   * 是否可标记「含纸质」（有效上传状态）
   * @param {{ status?: string }} file
   * @returns {boolean}
   */
  canMarkPaperFile(file) {
    if (!file || !file.status) return false;
    return ['uploaded', 'done', 'success'].includes(file.status);
  },

  /**
   * 文件所属分类展示（含多标段标段名）
   * @param {string} docType
   * @param {number} [segmentNo]
   * @param {Array<{name?: string}>} [segments]
   * @returns {string}
   */
  formatFileDocCategory(docType, segmentNo, segments) {
    const info = this.DOC_TYPES[docType];
    const label = (info && info.label) || docType || '—';
    const segNo = Number(segmentNo) || 0;
    if (segNo > 0 && Array.isArray(segments) && segments.length > 1) {
      const seg = segments[segNo - 1];
      const segName = (seg && seg.name) ? seg.name : `标段${segNo}`;
      return `${label} · ${segName}`;
    }
    return label;
  },

  /**
   * 字段元数据定义（用于复核表单渲染）
   * 含系统项目编号 + 招标文件编号等分组字段
   */
  FIELDS: [
    { key: 'projectNo', label: '项目编号', group: 'basic', type: 'text', required: true },
    // 2026-08-27: 招标文件编号与系统项目编号分开，提取结果写入本字段，不覆盖 projectNo
    { key: 'tenderDocNo', label: '招标文件编号', group: 'basic', type: 'text', required: false },
    { key: 'projectType', label: '项目类型', group: 'basic', type: 'enum', enumKey: 'projectType', required: true },
    { key: 'province', label: '项目所在省份', group: 'basic', type: 'text', required: true },
    { key: 'industry', label: '行业', group: 'basic', type: 'enum', enumKey: 'industry', required: true },
    { key: 'projectName', label: '招标项目名称', group: 'basic', type: 'text', required: true },
    // 造价咨询项目专用：统计表 A–P 中的 E/F 列
    { key: 'costServiceContent', label: '造价咨询内容', group: 'basic', type: 'text', required: false, costOnly: true },
    { key: 'costAmount', label: '造价金额（万元）', group: 'basic', type: 'number', required: false, costOnly: true },
    // 咨询（PPP）项目专用
    { key: 'consultServiceContent', label: '咨询内容', group: 'basic', type: 'text', required: false, consultOnly: true },
    { key: 'tenderType', label: '招标类型/招标内容', group: 'tender', type: 'enum', enumKey: 'tenderType', required: false },
    { key: 'tenderMethod', label: '招标/采购方式', group: 'tender', type: 'enum', enumKey: 'tenderMethod', required: false },
    { key: 'announceDate', label: '公告时间', group: 'tender', type: 'date', required: false },
    { key: 'announceMedia', label: '公告媒体', group: 'tender', type: 'text', required: false },
    { key: 'bidOpeningDate', label: '开标时间', group: 'tender', type: 'date', required: false },
    { key: 'orgMode', label: '项目管理组织模式', group: 'tender', type: 'text', required: false },
    { key: 'buildType', label: '招标项目建设类型', group: 'tender', type: 'enum', enumKey: 'buildType', required: false },
    { key: 'mileage', label: '里程', group: 'tender', type: 'text', required: false },
    // allowCreate: 复核页用 autocomplete，可选建议或手输，失焦即保留
    { key: 'roadLevel', label: '道路等级', group: 'tender', type: 'enum', enumKey: 'roadLevel', required: false, allowCreate: true },
    { key: 'totalInvestment', label: '项目总投资（万元）', group: 'overview', type: 'number', required: false },
    { key: 'projectOverview', label: '项目概况', group: 'overview', type: 'textarea', required: false },
    { key: 'contractName', label: '合同名称', group: 'contract', type: 'text', required: false },
    // 造价咨询项目专用：统计表 L 列（咨询项目同样展示「委托单位」）
    { key: 'clientUnit', label: '委托单位', group: 'contract', type: 'text', required: false, costOnly: true, alsoConsult: true },
    { key: 'entrustDate', label: '委托时间', group: 'contract', type: 'partialDate', required: false },
    { key: 'entrustAmount', label: '委托金额(万元)', group: 'contract', type: 'number', required: false },
    // 造价咨询项目专用：合同价款（万元）；咨询项目同样展示「合同金额」
    { key: 'contractAmount', label: '合同金额（万元）', group: 'contract', type: 'number', required: false, costOnly: true, alsoConsult: true },
    // 项目侧回款条款（来自项目归档上传的合同提取；看板只读取这里，与合同台账独立）
    { key: 'feePayer', label: '向谁收费', group: 'contract', type: 'text', required: false },
    { key: 'feeRate', label: '费率/打折', group: 'contract', type: 'text', required: false },
    { key: 'isEstimated', label: '金额是否估算', group: 'contract', type: 'text', required: false },
    { key: 'paymentRatio1', label: '第1期比例(%)', group: 'contract', type: 'number', required: false },
    { key: 'paymentAmount1', label: '第1期金额（万元）', group: 'contract', type: 'number', required: false },
    { key: 'paymentNote1', label: '第1期说明', group: 'contract', type: 'text', required: false },
    { key: 'paymentRatio2', label: '第2期比例(%)', group: 'contract', type: 'number', required: false },
    { key: 'paymentAmount2', label: '第2期金额（万元）', group: 'contract', type: 'number', required: false },
    { key: 'paymentNote2', label: '第2期说明', group: 'contract', type: 'text', required: false },
    { key: 'paymentRatio3', label: '第3期比例(%)', group: 'contract', type: 'number', required: false },
    { key: 'paymentAmount3', label: '第3期金额（万元）', group: 'contract', type: 'number', required: false },
    { key: 'paymentNote3', label: '第3期说明', group: 'contract', type: 'text', required: false },
    { key: 'projectManager', label: '项目负责人', group: 'contract', type: 'text', required: false },
    { key: 'techManager', label: '技术负责人', group: 'contract', type: 'text', required: false },
    { key: 'otherMembers', label: '其他参与人员', group: 'contract', type: 'text', required: false },
    { key: 'publicDate', label: '公示时间', group: 'result', type: 'text', required: false },
    { key: 'winUnit', label: '中标单位', group: 'result', type: 'text', required: false },
    { key: 'winAmount', label: '中标金额（万元）', group: 'result', type: 'number', required: false },
    { key: 'winNoticeDate', label: '中标通知书时间', group: 'result', type: 'date', required: true },
    { key: 'sealUnit', label: '中标通知书盖章单位', group: 'result', type: 'enum', enumKey: 'sealUnit', required: false, allowCreate: true },
    // 咨询（PPP）项目专用：成果文件日期
    { key: 'deliverableDate', label: '成果文件日期', group: 'result', type: 'partialDate', required: false, consultOnly: true },
    // 2026-10-25: 履约评价独立区块，字段按标段填写；招标人/联系人优先取履约评价，无则取招标文件
    { key: 'evalDate', label: '评价书出具时间', group: 'evaluation', type: 'partialDate', required: false },
    { key: 'tenderUnit', label: '招标人', group: 'evaluation', type: 'text', required: false },
    { key: 'contactInfo', label: '联系人及电话', group: 'evaluation', type: 'text', required: false }
  ],

  /**
   * 字段分组定义
   */
  FIELD_GROUPS: [
    { key: 'basic', label: '基本信息' },
    { key: 'tender', label: '招标信息' },
    { key: 'overview', label: '项目概况' },
    { key: 'contract', label: '合同与人员' },
    { key: 'result', label: '中标信息' },
    { key: 'evaluation', label: '履约评价' }
  ],

  // ==================== 工具函数 ====================

  /**
   * 解析部分日期（年 / 年月 / 年月日）
   * @param {*} raw
   * @returns {{ ok: boolean, empty?: boolean, start?: string|null, end?: string|null, precision?: 'year'|'month'|'day'|null, normalized?: string, error?: string }}
   */
  parsePartialDate(raw) {
    if (raw === null || raw === undefined) {
      return { ok: true, empty: true, start: null, end: null, precision: null, normalized: '' };
    }
    let s = String(raw).trim();
    if (!s) {
      return { ok: true, empty: true, start: null, end: null, precision: null, normalized: '' };
    }
    s = s.split(/[T\s]/)[0];
    const cleaned = s
      .replace(/[年]/g, '-')
      .replace(/[月]/g, '-')
      .replace(/[日]/g, '')
      .replace(/[./]/g, '-')
      .replace(/\s+/g, '')
      .replace(/-+/g, '-')
      .replace(/-$/, '');
    const match = cleaned.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/);
    if (!match) {
      return { ok: false, error: '日期格式应为 2022、2022-03 或 2022-03-10' };
    }
    const pad2 = (n) => String(n).padStart(2, '0');
    const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
    const year = Number(match[1]);
    const hasMonth = match[2] !== undefined;
    const hasDay = match[3] !== undefined;
    const month = hasMonth ? Number(match[2]) : null;
    const day = hasDay ? Number(match[3]) : null;

    if (year < 1000 || year > 9999) {
      return { ok: false, error: '年份应为 4 位数字' };
    }
    if (hasMonth && (!Number.isInteger(month) || month < 1 || month > 12)) {
      return { ok: false, error: '月份应在 1-12 之间' };
    }
    if (hasDay && (!Number.isInteger(day) || day < 1 || day > daysInMonth(year, month))) {
      return { ok: false, error: '日期不存在，请检查年月日' };
    }
    if (!hasMonth) {
      return { ok: true, start: `${year}-01-01`, end: `${year}-12-31`, precision: 'year', normalized: String(year) };
    }
    if (!hasDay) {
      return {
        ok: true,
        start: `${year}-${pad2(month)}-01`,
        end: `${year}-${pad2(month)}-${pad2(daysInMonth(year, month))}`,
        precision: 'month',
        normalized: `${year}-${pad2(month)}`
      };
    }
    const date = `${year}-${pad2(month)}-${pad2(day)}`;
    return { ok: true, start: date, end: date, precision: 'day', normalized: date };
  },

  /**
   * 规范化部分日期；非法/为空返回空串
   * @param {*} raw
   * @returns {string}
   */
  normalizePartialDate(raw) {
    const parsed = this.parsePartialDate(raw);
    return parsed.ok ? (parsed.normalized || '') : '';
  },

  /**
   * 是否为合法的部分日期（空值视为合法）
   * @param {*} raw
   * @returns {boolean}
   */
  isValidPartialDate(raw) {
    return this.parsePartialDate(raw).ok;
  },

  /**
   * 格式化日期为 YYYY-MM-DD
   * @param {Date|string|number} date - 日期对象、日期字符串或时间戳
   * @returns {string} 格式化后的日期字符串
   */
  formatDate(date) {
    if (!date) return '';
    const d = dayjs ? dayjs(date) : new Date(date);
    if (dayjs) {
      return d.format('YYYY-MM-DD');
    }
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  },

  /**
   * 解析金额字符串为数字（万元）
   * 支持中文数字、千分位逗号、单位后缀等
   * @param {string|number} str - 金额字符串
   * @returns {number|null} 解析后的数字（万元），解析失败返回 null
   */
  parseAmount(str) {
    if (str === null || str === undefined || str === '') return null;
    if (typeof str === 'number') return str;

    // 转换为字符串并清理
    let s = String(str).trim();

    // 去除千分位逗号
    s = s.replace(/,/g, '');

    // 提取数字部分（支持小数）
    const match = s.match(/(\d+(?:\.\d+)?)/);
    if (!match) return null;

    let amount = parseFloat(match[1]);

    // 处理单位转换
    if (/亿/.test(s)) {
      amount = amount * 10000; // 亿元转万元
    } else if (/万/.test(s)) {
      // 已经是万元单位，不做转换
    } else if (/元/.test(s)) {
      amount = amount / 10000; // 元转万元
    }

    return parseFloat(amount.toFixed(4));
  },

  /**
   * 模糊匹配标段名称，返回匹配的标段号（1-based），未匹配返回 0
   * @param {string} name - 待匹配的标段名称
   * @param {Array<{name?: string}>} segments - 标段配置列表
   * @returns {number}
   */
  fuzzyMatchSegmentName(name, segments) {
    if (!name || !Array.isArray(segments) || segments.length === 0) return 0;

    const normalize = (s) => (s || '').trim().replace(/\s+/g, '');
    const inputNorm = normalize(name);

    const cnNumMap = {
      '一': '1', '二': '2', '三': '3', '四': '4', '五': '5',
      '六': '6', '七': '7', '八': '8', '九': '9', '十': '10',
      '①': '1', '②': '2', '③': '3', '④': '4', '⑤': '5',
      '⑥': '6', '⑦': '7', '⑧': '8', '⑨': '9', '⑩': '10',
      '壹': '1', '贰': '2', '叁': '3', '肆': '4', '伍': '5',
      '陆': '6', '柒': '7', '捌': '8', '玖': '9'
    };

    const extractNumber = (s) => {
      const norm = normalize(s);
      const cnMatch = norm.match(/第([一二三四五六七八九十①②③④⑤⑥⑦⑧⑨⑩壹贰叁肆伍陆柒捌玖])/);
      if (cnMatch) {
        return cnNumMap[cnMatch[1]] || cnMatch[1];
      }
      const numMatch = norm.match(/(\d+)/);
      if (numMatch) return numMatch[1];
      const letterMatch = norm.match(/([A-Za-z])/);
      if (letterMatch) return letterMatch[1].toUpperCase();
      return norm;
    };

    const inputNum = extractNumber(name);

    for (let i = 0; i < segments.length; i++) {
      const segNorm = normalize(segments[i].name);

      if (inputNorm === segNorm) return i + 1;

      if (inputNorm.includes(segNorm) || segNorm.includes(inputNorm)) return i + 1;

      const segNum = extractNumber(segments[i].name);
      if (inputNum && segNum && inputNum === segNum) return i + 1;
    }

    return 0;
  },

  /**
   * 解析标段名称中的序号（第一标段 / 1标段 / 标段三 / 第①标段 / HPZLSG1标段）
   * @param {string} name
   * @returns {number|null} 1-based 序号，无法识别返回 null
   */
  parseSegmentOrdinal(name) {
    const s = String(name || '').trim();
    if (!s) return null;

    const cnDigit = {
      '零': 0, '〇': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5,
      '六': 6, '七': 7, '八': 8, '九': 9,
      '①': 1, '②': 2, '③': 3, '④': 4, '⑤': 5,
      '⑥': 6, '⑦': 7, '⑧': 8, '⑨': 9, '⑩': 10,
      '壹': 1, '贰': 2, '叁': 3, '肆': 4, '伍': 5,
      '陆': 6, '柒': 7, '捌': 8, '玖': 9
    };
    const toNumber = (raw) => {
      const text = String(raw || '');
      if (!text) return null;
      if (/^\d+$/.test(text)) return parseInt(text, 10);
      // 中文数字（支持 十 / 十一 / 二十三）
      let total = 0;
      let current = 0;
      let hasTen = false;
      for (const ch of text) {
        if (ch === '十') {
          hasTen = true;
          total += (current || 1) * 10;
          current = 0;
          continue;
        }
        const v = cnDigit[ch];
        if (v === undefined) return null;
        current = v;
      }
      if (hasTen) return total + current;
      return text.length === 1 ? current : null;
    };

    const patterns = [
      /第\s*([一二三四五六七八九十零〇①-⑩壹贰叁肆伍陆柒捌玖\d]+)\s*标段/,
      /^([一二三四五六七八九十零〇①-⑩壹贰叁肆伍陆柒捌玖\d]+)\s*标段/,
      /标段\s*([一二三四五六七八九十零〇①-⑩壹贰叁肆伍陆柒捌玖\d]+)/
    ];
    for (const re of patterns) {
      const m = s.match(re);
      if (m) {
        const n = toNumber(m[1]);
        if (n && n > 0) return n;
      }
    }
    // 兜底：名称中最后一个数字（如「第HPZLSG1标段」→ 1）
    const nums = s.match(/\d+/g);
    if (nums && nums.length > 0) {
      const n = parseInt(nums[nums.length - 1], 10);
      if (n > 0) return n;
    }
    return null;
  },

  /**
   * 按标段名称中的序号排序（稳定性排序：无序号排最后且保持原顺序）
   * @param {Array<{name?: string}>} segments
   * @returns {Array<{name?: string}>}
   */
  sortSegmentsByOrdinal(segments) {
    const list = Array.isArray(segments) ? segments : [];
    return list
      .map((seg, index) => ({
        seg,
        index,
        ordinal: this.parseSegmentOrdinal(seg && seg.name)
      }))
      .sort((a, b) => {
        if (a.ordinal == null && b.ordinal == null) return a.index - b.index;
        if (a.ordinal == null) return 1;
        if (b.ordinal == null) return -1;
        if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
        return a.index - b.index;
      })
      .map((item) => item.seg);
  },

  /**
   * 生成项目ID（格式：proj_YYYYMMDD_xxx）
   * @returns {string} 项目ID
   */
  generateProjectId() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const random = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
    return `proj_${year}${month}${day}_${random}`;
  }

};
