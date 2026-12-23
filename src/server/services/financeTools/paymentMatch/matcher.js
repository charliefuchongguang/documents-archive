/**
 * 回款关联匹配算法
 * 移植自离线版 payment_match/core/matcher.py
 * 三步法：名称模糊匹配（rapidfuzz ratio）-> 金额综合置信度 -> 全局贪心 + 时间邻近选优
 */
const {
  PAYMENT_NAME_SIMILARITY_HIGH: NAME_SIMILARITY_HIGH,
  PAYMENT_NAME_SIMILARITY_LOW: NAME_SIMILARITY_LOW,
  PAYMENT_AMOUNT_TOLERANCE: AMOUNT_TOLERANCE,
  PAYMENT_AMOUNT_DIFF_THRESHOLD: AMOUNT_DIFF_THRESHOLD
} = require('../config');
const { ratio } = require('../shared/fuzzy');

function calculateNameSimilarity(name1, name2) {
  if (!name1 || !name2) return 0;
  const s1 = String(name1).trim();
  const s2 = String(name2).trim();
  if (!s1 || !s2) return 0;
  return ratio(s1, s2);
}

/** 计算置信度，返回 { confidence, status, reason } */
function calculateConfidence(nameSimilarity, feeType, bankAmount, ledgerAmount) {
  const simText = nameSimilarity.toFixed(1);
  if (feeType === 'rate') {
    return {
      confidence: nameSimilarity * 0.7 + 20,
      status: 'pending',
      reason: `费率项目，名称相似度${simText}%`
    };
  }
  if (ledgerAmount === null || ledgerAmount === undefined) {
    return {
      confidence: nameSimilarity * 0.5 + 30,
      status: 'pending',
      reason: `固定金额但金额为空，名称相似度${simText}%`
    };
  }
  const amountDiff = bankAmount - ledgerAmount;
  if (Math.abs(amountDiff) <= AMOUNT_TOLERANCE + 1e-9) {
    const confidence = nameSimilarity * 0.6 + 40;
    if (confidence >= 80 && nameSimilarity >= NAME_SIMILARITY_HIGH) {
      return {
        confidence,
        status: 'matched',
        reason: `金额相等（银行${bankAmount.toFixed(2)} = 台账${ledgerAmount.toFixed(2)}），名称相似度${simText}%`
      };
    }
    return {
      confidence,
      status: 'pending',
      reason: `金额相等但置信度不足（银行${bankAmount.toFixed(2)} = 台账${ledgerAmount.toFixed(2)}），名称相似度${simText}%`
    };
  }
  if (bankAmount < ledgerAmount && (ledgerAmount - bankAmount) <= AMOUNT_DIFF_THRESHOLD) {
    return {
      confidence: nameSimilarity * 0.5 + 30,
      status: 'pending',
      reason: `未全额汇款（银行${bankAmount.toFixed(2)} < 台账${ledgerAmount.toFixed(2)}，差额${(ledgerAmount - bankAmount).toFixed(2)}元），名称相似度${simText}%`
    };
  }
  if (bankAmount > ledgerAmount) {
    return {
      confidence: nameSimilarity * 0.5 + 30,
      status: 'pending',
      reason: `可能多笔合并（银行${bankAmount.toFixed(2)} > 台账${ledgerAmount.toFixed(2)}），名称相似度${simText}%`
    };
  }
  return {
    confidence: nameSimilarity * 0.3 + 10,
    status: 'pending',
    reason: `金额差异过大（银行${bankAmount.toFixed(2)} vs 台账${ledgerAmount.toFixed(2)}，差额${Math.abs(amountDiff).toFixed(2)}元），名称相似度${simText}%`
  };
}

/** 多候选时按约定收款时间与交易时间的接近程度选优 */
function selectBestCandidate(bankRecord, candidates) {
  if (!candidates.length) throw new Error('候选列表为空');
  if (candidates.length === 1) return candidates[0];
  const maxConf = Math.max(...candidates.map((c) => c.confidence));
  const top = candidates.filter((c) => Math.abs(c.confidence - maxConf) < 0.001);
  if (top.length === 1) return top[0];
  const timeDistance = (item) => {
    const l = item.ledgerRecord;
    if (!bankRecord.transactionTime || !l.expectedDate) return Infinity;
    return Math.abs(bankRecord.transactionTime.getTime() - l.expectedDate.getTime());
  };
  top.sort((a, b) => timeDistance(a) - timeDistance(b));
  return top[0];
}

/**
 * 主匹配函数
 * @returns {Array} 匹配结果列表（按银行记录原始顺序）
 */
function matchAllRecords(bankRecords, ledgerRecords) {
  const banks = bankRecords || [];
  const ledgers = ledgerRecords || [];

  // Step 1 & 2：为每条银行记录计算所有候选
  const bankCandidates = [];
  banks.forEach((bank) => {
    const candidates = [];
    ledgers.forEach((ledger, ledgerIdx) => {
      if (!ledger.owner) return;
      const nameSim = calculateNameSimilarity(bank.counterparty, ledger.owner);
      if (nameSim < NAME_SIMILARITY_LOW) return;
      const { confidence, status, reason } = calculateConfidence(
        nameSim, ledger.feeType, bank.amount, ledger.feeAmount
      );
      candidates.push({ ledgerIdx, confidence, status, reason });
    });
    bankCandidates.push(candidates);
  });

  // Step 3：全局贪心，优先置信度最高的组合
  const bankWithCandidates = [];
  bankCandidates.forEach((candidates, bankIdx) => {
    if (candidates.length) {
      const bestConf = Math.max(...candidates.map((c) => c.confidence));
      bankWithCandidates.push({ bestConf, bankIdx });
    }
  });
  bankWithCandidates.sort((a, b) => (b.bestConf - a.bestConf) || (b.bankIdx - a.bankIdx));

  const usedLedger = new Set();
  const matchedBank = new Set();
  const results = [];

  for (const { bankIdx } of bankWithCandidates) {
    const bank = banks[bankIdx];
    const all = bankCandidates[bankIdx];
    const available = all.filter((c) => !usedLedger.has(c.ledgerIdx));
    if (!available.length) continue;
    const sorted = available.slice().sort((a, b) => b.confidence - a.confidence);
    const maxConf = sorted[0].confidence;
    const topCandidates = sorted.filter((c) => Math.abs(c.confidence - maxConf) < 0.001);
    const topWithRecords = topCandidates.map((c) => ({
      ledgerIdx: c.ledgerIdx,
      ledgerRecord: ledgers[c.ledgerIdx],
      confidence: c.confidence,
      status: c.status,
      reason: c.reason
    }));

    let chosen;
    let status;
    if (topCandidates.length === 1 && topCandidates[0].status === 'matched') {
      chosen = topWithRecords[0];
      status = 'matched';
    } else {
      chosen = selectBestCandidate(bank, topWithRecords);
      status = 'pending';
    }
    usedLedger.add(chosen.ledgerIdx);
    matchedBank.add(bankIdx);
    results.push({
      bankRecord: bank,
      ledgerRecord: chosen.ledgerRecord,
      confidence: chosen.confidence,
      status,
      matchReason: chosen.reason,
      isConfirmed: false,
      isIgnored: false,
      candidates: available.map((c) => ledgers[c.ledgerIdx])
    });
  }

  // 未匹配的银行记录
  banks.forEach((bank, bankIdx) => {
    if (matchedBank.has(bankIdx)) return;
    results.push({
      bankRecord: bank,
      ledgerRecord: null,
      confidence: 0,
      status: 'unmatched',
      matchReason: '无匹配台账记录',
      isConfirmed: false,
      isIgnored: false,
      candidates: []
    });
  });

  // 按原始银行记录顺序排序
  const bankOrder = new Map(banks.map((b, i) => [b, i]));
  results.sort((a, b) => (bankOrder.get(a.bankRecord) || 0) - (bankOrder.get(b.bankRecord) || 0));
  return results;
}

module.exports = {
  calculateNameSimilarity,
  calculateConfidence,
  selectBestCandidate,
  matchAllRecords
};
