import '../test-database-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAutomaticExaminationResultsByStudent,
  buildSalesForecastAmountUpdate,
  mapExaminationFormResult,
  mapEntryPlanExaminationFormResult,
} from './sheetsService.js';
import {
  AUTOMATICALLY_OVERRIDABLE_MANUAL_RESULTS,
  advanceExaminationFormSyncState,
  applyAutomaticExaminationResults,
  buildAutomaticExaminationSyncPayloads,
  canAutomaticallyOverwriteExaminationResult,
  getOrInitializeExaminationFormSyncState,
  getOrInitializeEntryPlanExaminationBaseline,
  isValidExtensionCycle,
} from './examinationResultSyncService.js';
import {
  buildExaminationResultDiscordMessage,
  getExaminationDiscordWebhookEnvName,
} from './discordService.js';
import { isExaminationOverdue } from '../../src/utils/examinationStatus.js';
import {
  getEntryPlanExaminationCycle,
  getExaminationRevenueAmount,
  isActiveExaminationStudent,
} from '../utils/examinationCycle.js';

function lessonStartDateForMonth(monthsElapsed) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - (monthsElapsed - 1), 1);
  const year = start.getFullYear();
  const month = String(start.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

test('フォームの結果を指定ルールで審査結果へ変換する', () => {
  assert.equal(mapExaminationFormResult('延長'), '延長');
  assert.equal(mapExaminationFormResult('永久会員+PROプラン'), '延長');
  assert.equal(mapExaminationFormResult('永久会員＋PROプラン'), '延長');
  assert.equal(mapExaminationFormResult('正規退会'), '退会');
  assert.equal(mapExaminationFormResult('無断キャンセル'), '退会');
  assert.equal(mapExaminationFormResult('永久会員'), '永久会員');
  assert.equal(mapExaminationFormResult('在籍'), null);
  assert.equal(mapExaminationFormResult('退会'), null);
});

test('同じ年月・学籍番号では最新回答を採用し、指定外の最新値は自動入力しない', () => {
  const rows = [
    ['2026/08/01 09:00:00', '', '', 'OLST240001-AA', '', '', '', '延長'],
    ['2026/08/15 18:00:00', '', '', 'OLTS240001-AA', '', '', '', '永久会員'],
    ['2026/08/10 12:00:00', '', '', 'OLTS240002-BB', '', '', '', '正規退会'],
    ['2026/08/20 12:00:00', '', '', 'OLTS240003-CC', '', '', '', '延長'],
    ['2026/08/21 12:00:00', '', '', 'OLTS240003-CC', '', '', '', '在籍'],
    ['2026/07/31 23:59:59', '', '', 'OLTS240004-DD', '', '', '', '延長'],
  ];

  const results = buildAutomaticExaminationResultsByStudent(rows, '2026-08');

  assert.deepEqual(results['OLTS240001-AA'], {
    result: '永久会員',
    sourceValue: '永久会員',
    sourceTimestamp: '2026/08/15 18:00',
    sourceRowNumber: 3,
  });
  assert.equal(results['OLTS240002-BB'].result, '退会');
  assert.equal(results['OLTS240003-CC'], undefined);
  assert.equal(results['OLTS240004-DD'], undefined);
});

test('EP専用のI列を取り込み、従来の延長や他プラン向けの値は無視する', () => {
  const rows = [
    ['2026/08/01', '', '', 'EP-A', '', '', '', 'スタンダード（EP専用）'],
    ['2026/08/02', '', '', 'EP-B', '', '', '', 'プレミアム（EP専用）'],
    ['2026/08/03', '', '', 'EP-C', '', '', '', 'EP継続'],
    ['2026/08/04', '', '', 'EP-C', '', '', '', '延長'],
    ['2026/08/04', '', '', 'EP-D', '', '', '', '延長'],
    ['2026/08/05', '', '', 'EP-E', '', '', '', ' 正規退会 '],
    ['2026/08/06', '', '', 'EP-F', '', '', '', '無断キャンセル'],
  ];
  const ep = buildAutomaticExaminationResultsByStudent(rows, '2026-08', {
    mapResult: mapEntryPlanExaminationFormResult,
    ignoreUnmapped: true,
  });
  assert.deepEqual(Object.values(ep).map(row => row.result), ['スタンダード', 'プレミアム', 'EP継続', '退会']);
  assert.equal(ep['EP-F'], undefined);
  assert.equal(ep['EP-C'].sourceRowNumber, 4);
  const ordinary = buildAutomaticExaminationResultsByStudent(rows, '2026-08');
  assert.deepEqual(Object.keys(ordinary), ['EP-C', 'EP-D', 'EP-E', 'EP-F']);
  assert.equal(ordinary['EP-D'].result, '延長');
});

test('拡張サイクルは1回目から10回目だけを許可する', () => {
  assert.equal(isValidExtensionCycle(1), true);
  assert.equal(isValidExtensionCycle(10), true);
  assert.equal(isValidExtensionCycle(0), false);
  assert.equal(isValidExtensionCycle(11), false);
  assert.equal(isValidExtensionCycle(1.5), false);
});

test('エントリープランの審査回数を5ヶ月目から6ヶ月ごとに判定する', () => {
  assert.equal(getEntryPlanExaminationCycle(5), 1);
  assert.equal(getEntryPlanExaminationCycle(11), 2);
  assert.equal(getEntryPlanExaminationCycle(17), 3);
  assert.equal(getEntryPlanExaminationCycle(23), 4);
  assert.equal(getEntryPlanExaminationCycle(59), 10);
  assert.equal(getEntryPlanExaminationCycle(4), null);
  assert.equal(getEntryPlanExaminationCycle(12), null);
  assert.equal(getEntryPlanExaminationCycle(65), null);
});

test('審査結果と契約プランから売上予測へ入力する金額を判定する', () => {
  assert.equal(getExaminationRevenueAmount('エントリープラン', '延長'), 5980);
  assert.equal(getExaminationRevenueAmount('エントリープラン', 'アップセル'), 22000);
  assert.equal(getExaminationRevenueAmount('通常プラン', '延長'), 22000);
  assert.equal(getExaminationRevenueAmount('通常プラン', 'アップセル'), null);
  assert.equal(getExaminationRevenueAmount('エントリープラン', '退会'), null);
  for (const [result, amount] of [['スタンダード', 22000], ['プレミアム', 55000], ['EP継続', 5980]]) {
    assert.equal(getExaminationRevenueAmount('エントリープラン', result), amount);
    assert.equal(getExaminationRevenueAmount('通常プラン', result), null);
    const update = buildSalesForecastAmountUpdate(amount);
    assert.deepEqual(update.requestBody.values, [Array(6).fill(amount.toLocaleString('en-US'))]);
    assert.equal(getExaminationDiscordWebhookEnvName(result), 'EXAMINATION_DISCORD_WEBHOOK_URL');
    assert.match(buildExaminationResultDiscordMessage({ resultLabel: result }).content, new RegExp(`審査結果：${result}`));
  }
});

test('手動入力した未払い・音信不通だけは自動結果で上書きできる', () => {
  assert.deepEqual(AUTOMATICALLY_OVERRIDABLE_MANUAL_RESULTS, ['未払い', '音信不通']);
  assert.equal(canAutomaticallyOverwriteExaminationResult(true, '未払い'), true);
  assert.equal(canAutomaticallyOverwriteExaminationResult(true, ' 音信不通 '), true);
  assert.equal(canAutomaticallyOverwriteExaminationResult(true, '延長'), false);
  assert.equal(canAutomaticallyOverwriteExaminationResult(true, '退会'), false);
  assert.equal(canAutomaticallyOverwriteExaminationResult(false, '延長'), true);
});

test('延長審査画面はアクティブな生徒だけを表示対象にする', () => {
  const students = [
    { studentId: 'OLTS-A', status: 'アクティブ' },
    { studentId: 'OLTS-B', status: '正規退会' },
    { studentId: 'OLTS-C', status: '強制退会' },
    { studentId: 'OLTS-D', status: '無断キャンセル' },
    { studentId: 'OLTS-E', status: '休会' },
  ];

  assert.deepEqual(
    students.filter(isActiveExaminationStudent).map(student => student.studentId),
    ['OLTS-A']
  );
});

test('バックグラウンド同期は画面と同じ月数・ステータス条件で対象を振り分ける', () => {
  const students = [
    { studentId: 'OLTS-A', lessonStartDate: lessonStartDateForMonth(6), status: 'アクティブ' },
    { studentId: 'OLTS-B', lessonStartDate: lessonStartDateForMonth(11), status: '無断キャンセル' },
    { studentId: 'OLTS-C', lessonStartDate: lessonStartDateForMonth(17), status: 'アクティブ' },
    { studentId: 'OLTS-D', lessonStartDate: lessonStartDateForMonth(5), status: '強制退会' },
  ];
  const proStart = lessonStartDateForMonth(5);
  const formResultsByOffset = new Map([[0, {
    available: true,
    resultsByStudent: {
      'OLTS-A': { result: '延長', sourceValue: '永久会員＋PROプラン' },
      'OLTS-B': { result: '退会', sourceRowNumber: 101 },
      'OLTS-C': { result: '永久会員', sourceRowNumber: 102 },
    },
  }]]);

  const payloads = buildAutomaticExaminationSyncPayloads({
    students,
    suspensionData: {
      'OLTS-A': { suspensionMonths: 1 },
    },
    proStartMap: {
      'OLTS-C': { proStartDate: proStart },
    },
    formResultsByOffset,
    monthOffsets: [0],
    automationBaselineRow: 100,
  });

  assert.deepEqual(payloads.get(1).get('OLTS-A'), {
    result: '延長',
    sourceValue: '永久会員＋PROプラン',
    sourceRowNumber: null,
    automationEligible: false,
  });
  assert.equal(payloads.get(2).get('OLTS-B').result, '退会');
  assert.equal(payloads.get(2).get('OLTS-B').automationEligible, true);
  assert.equal(payloads.get(3).get('OLTS-C').result, '永久会員');
  assert.equal(payloads.get(4).get('OLTS-C').result, '永久会員');
  assert.equal(payloads.get(1).has('OLTS-D'), false);
});

test('EP専用回答はEPの基準行より後の審査対象を同期し、正規退会済みの退会回答も扱う', () => {
  const students = [
    {
      studentId: 'OLTS-ENTRY-3',
      lessonStartDate: lessonStartDateForMonth(17),
      status: 'アクティブ',
      plan: 'エントリープラン',
    },
    {
      studentId: 'OLTS-ENTRY-4',
      lessonStartDate: lessonStartDateForMonth(23),
      status: 'アクティブ',
      plan: 'エントリープラン',
    },
  ];
  for (const [studentId, status, plan] of [
    ['OLTS-ENTRY-NEW', 'アクティブ', 'エントリープラン'],
    ['OLTS-ENTRY-INACTIVE', '正規退会', 'エントリープラン'],
    ['OLTS-ENTRY-WITHDRAWAL', '正規退会', 'エントリープラン'],
    ['OLTS-ORDINARY', 'アクティブ', '通常プラン'],
  ]) {
    students.push({ studentId, status, plan, lessonStartDate: lessonStartDateForMonth(5) });
  }
  const formResultsByOffset = new Map([[0, {
    available: true,
    resultsByStudent: {
      'OLTS-ENTRY-3': { result: '延長', sourceValue: '延長', sourceRowNumber: 201 },
      'OLTS-ENTRY-4': { result: '永久会員', sourceValue: '永久会員', sourceRowNumber: 202 },
    },
    entryPlanResultsByStudent: {
      'OLTS-ENTRY-4': { result: 'スタンダード', sourceRowNumber: 210 },
      'OLTS-ENTRY-NEW': { result: 'プレミアム', sourceRowNumber: 211 },
      'OLTS-ENTRY-INACTIVE': { result: 'EP継続', sourceRowNumber: 212 },
      'OLTS-ORDINARY': { result: 'EP継続', sourceRowNumber: 213 },
      'OLTS-ENTRY-WITHDRAWAL': { result: '退会', sourceValue: '正規退会', sourceRowNumber: 214 },
    },
  }]]);

  const payloads = buildAutomaticExaminationSyncPayloads({
    students,
    suspensionData: {},
    proStartMap: {
      'OLTS-ENTRY-3': { proStartDate: lessonStartDateForMonth(11) },
      'OLTS-ENTRY-4': { proStartDate: lessonStartDateForMonth(17) },
    },
    formResultsByOffset,
    monthOffsets: [0],
    automationBaselineRow: 200,
    entryPlanBaselineRow: 210,
  });

  for (const cyclePayload of payloads.values()) {
    assert.equal(cyclePayload.has('OLTS-ENTRY-3'), false);
    assert.equal(cyclePayload.has('OLTS-ENTRY-4'), false);
    assert.equal(cyclePayload.has('OLTS-ENTRY-INACTIVE'), false);
  }
  assert.equal(payloads.get(1).get('OLTS-ORDINARY').automationEligible, false);
  assert.deepEqual(payloads.get(1).get('OLTS-ENTRY-NEW'), {
    result: 'プレミアム', sourceValue: null, sourceRowNumber: 211,
    automationEligible: true, entryPlan: true, entryPlanRevenueAmount: 55000,
  });
  assert.deepEqual(payloads.get(1).get('OLTS-ENTRY-WITHDRAWAL'), {
    result: '退会', sourceValue: '正規退会', sourceRowNumber: 214,
    automationEligible: true, entryPlan: true, entryPlanRevenueAmount: null,
  });
});

test('DB同期SQLは未払い・音信不通を除く手動固定済みの審査結果を上書きしない', async () => {
  let capturedQuery;
  let capturedParams;
  const pool = {
    async query(query, params) {
      capturedQuery = query;
      capturedParams = params;
    },
  };

  const result = await applyAutomaticExaminationResults({
    pool,
    cycle: 7,
    automaticResultsByStudent: new Map([
      ['OLTS-A', { result: '延長', automationEligible: true }],
      ['OLTS-C', { result: '退会', automationEligible: true }],
      ['OLTS-D', { result: '永久会員', automationEligible: true }],
      ['OLTS-B', { result: null, automationEligible: false }],
    ]),
  });

  assert.match(capturedQuery, /examination_result_manual_override_7/);
  assert.match(capturedQuery, /discord_notification_pending_7/);
  assert.match(capturedQuery, /revenue_extension_pending_7/);
  assert.match(capturedQuery, /revenue_extension_completed_7/);
  assert.match(capturedQuery, /source\.examination_result = '延長' OR source\.entry_plan_revenue_amount IS NOT NULL/);
  assert.match(capturedQuery, /source\.examination_result = ANY\(\$6::text\[\]\)/);
  assert.match(capturedQuery, /COALESCE\(EXCLUDED\.discord_notification_pending_7, FALSE\)/);
  assert.match(capturedQuery, /WHEN COALESCE\(student_extensions\.examination_result_manual_override_7, FALSE\)/);
  assert.match(capturedQuery, /= ANY\(\$5::text\[\]\)/);
  assert.match(capturedQuery, /examination_result_manual_override_7 = CASE/);
  assert.deepEqual(capturedParams, [
    ['OLTS-A', 'OLTS-C', 'OLTS-D'],
    ['延長', '退会', '永久会員'],
    ['延長', '退会', '永久会員'],
    [true, true, true],
    ['未払い', '音信不通'],
    ['延長', 'アップセル', '退会', '永久会員', 'スタンダード', 'プレミアム', 'EP継続'],
    [null, null, null],
    [],
  ]);
  assert.deepEqual(result, { syncedCount: 3, mappedCount: 3 });
});

test('EP自動入力は結果名を通知に渡し、退会には売上予測の月額を設定しない', async () => {
  await applyAutomaticExaminationResults({
    pool: { async query(sql, params) {
      assert.match(sql, /\$7::integer\[\]/);
      assert.match(sql, /EXCLUDED\.student_id = ANY\(\$8::text\[\]\) OR NOT/);
      assert.deepEqual(params[1], ['スタンダード', 'プレミアム', 'EP継続', '退会']);
      assert.deepEqual(params[2], params[1]);
      assert.deepEqual(params[6], [22000, 55000, 5980, null]);
      assert.deepEqual(params[7], ['EP-A', 'EP-B', 'EP-C', 'EP-D']);
    } },
    cycle: 1,
    automaticResultsByStudent: new Map([
      ['EP-A', { result: 'スタンダード', automationEligible: true, entryPlan: true, entryPlanRevenueAmount: 22000 }],
      ['EP-B', { result: 'プレミアム', automationEligible: true, entryPlan: true, entryPlanRevenueAmount: 55000 }],
      ['EP-C', { result: 'EP継続', automationEligible: true, entryPlan: true, entryPlanRevenueAmount: 5980 }],
      ['EP-D', { result: '退会', automationEligible: true, entryPlan: true, entryPlanRevenueAmount: null }],
    ]),
  });
});

test('EPの初回同期は通常側の基準を使わずに独自の基準行を設定する', async () => {
  let baseline = null;
  const pool = { async query(sql, [maxRow]) {
    assert.match(sql, /SET ep_last_processed_row = COALESCE\(ep_last_processed_row, \$1\)/);
    baseline ??= maxRow;
    return { rows: [{ ep_last_processed_row: baseline }] };
  } };
  assert.equal(await getOrInitializeEntryPlanExaminationBaseline({ pool, currentMaxSourceRowNumber: 300 }), 300);
  assert.equal(await getOrInitializeEntryPlanExaminationBaseline({ pool, currentMaxSourceRowNumber: 301 }), 300);
});

test('基準行以前の回答だけならDB同期を実行しない', async () => {
  let queryCalled = false;
  const pool = {
    async query() {
      queryCalled = true;
    },
  };

  const result = await applyAutomaticExaminationResults({
    pool,
    cycle: 1,
    automaticResultsByStudent: new Map([
      ['OLTS-OLD', { result: '延長', automationEligible: false }],
    ]),
  });

  assert.equal(queryCalled, false);
  assert.deepEqual(result, { syncedCount: 0, mappedCount: 0 });
});

test('初回同期は既存フォーム行を基準登録し、次回以降だけ行番号を進める', async () => {
  const queries = [];
  const pool = {
    async query(query, params) {
      queries.push({ query, params });
      if (query.includes('INSERT INTO examination_form_sync_state')) {
        return { rowCount: 1, rows: [{ last_processed_row: 1910 }] };
      }
      return { rowCount: 1, rows: [] };
    },
  };

  const state = await getOrInitializeExaminationFormSyncState({
    pool,
    currentMaxSourceRowNumber: 1910,
  });
  assert.deepEqual(state, { lastProcessedRow: 1910, initialized: true });

  await advanceExaminationFormSyncState({
    pool,
    currentMaxSourceRowNumber: 1912,
  });
  assert.deepEqual(queries[0].params, [1910]);
  assert.match(queries[1].query, /GREATEST\(last_processed_row, \$1\)/);
  assert.deepEqual(queries[1].params, [1912]);
});

test('既存基準行を除外し、新規フォーム行だけ自動化対象にする', () => {
  const students = [
    { studentId: 'OLTS-OLD', lessonStartDate: lessonStartDateForMonth(5), status: 'アクティブ' },
    { studentId: 'OLTS-NEW', lessonStartDate: lessonStartDateForMonth(5), status: 'アクティブ' },
  ];
  const payloads = buildAutomaticExaminationSyncPayloads({
    students,
    suspensionData: {},
    proStartMap: {},
    formResultsByOffset: new Map([[0, {
      available: true,
      resultsByStudent: {
        'OLTS-OLD': { result: '延長', sourceValue: '延長', sourceRowNumber: 1910 },
        'OLTS-NEW': { result: '延長', sourceValue: '延長', sourceRowNumber: 1911 },
      },
    }]]),
    monthOffsets: [0],
    automationBaselineRow: 1910,
  });

  assert.equal(payloads.get(1).get('OLTS-OLD').result, '延長');
  assert.equal(payloads.get(1).get('OLTS-OLD').automationEligible, false);
  assert.equal(payloads.get(1).get('OLTS-NEW').result, '延長');
  assert.equal(payloads.get(1).get('OLTS-NEW').automationEligible, true);
});

test('Discord通知は生徒名・担当Tutor名と指定項目を含みPROプラン表示を使う', () => {
  const message = buildExaminationResultDiscordMessage({
    name: '山田太郎',
    tutor: '佐藤Tutor',
    studentId: 'OLTS-A',
    notionUrl: 'https://www.notion.so/example',
    resultLabel: 'PROプラン',
  });

  assert.match(message.content, /^@everyone\n延長審査報告/);
  assert.match(message.content, /生徒名：山田太郎/);
  assert.match(message.content, /担当Tutor名：佐藤Tutor/);
  assert.match(message.content, /学籍番号：OLTS-A/);
  assert.match(message.content, /NotionURL：https:\/\/www\.notion\.so\/example/);
  assert.match(message.content, /審査結果：PROプラン/);
  assert.deepEqual(message.allowed_mentions, { parse: ['everyone'] });
});

test('EPアップセルのDiscord通知は審査結果をアップセルと表示する', () => {
  const message = buildExaminationResultDiscordMessage({
    name: '山田太郎',
    tutor: '佐藤Tutor',
    studentId: 'OLTS-ENTRY',
    notionUrl: 'https://www.notion.so/example',
    resultLabel: 'アップセル',
  });

  assert.match(message.content, /審査結果：アップセル/);
});

test('退会・永久会員のDiscord通知はそれぞれの審査結果を表示する', () => {
  const mentionUserIds = [
    '766666980086120470',
    '973151062158630914',
    '703557224814870568',
    '1314834572407738419',
  ];

  for (const resultLabel of ['退会', '永久会員']) {
    const message = buildExaminationResultDiscordMessage({
      name: '山田太郎',
      tutor: '佐藤Tutor',
      studentId: 'OLTS-A',
      notionUrl: 'https://www.notion.so/example',
      resultLabel,
    });

    assert.match(message.content, new RegExp(`審査結果：${resultLabel}`));
    assert.match(
      message.content,
      new RegExp(`^${mentionUserIds.map(id => `<@${id}>`).join(' ')}`)
    );
    assert.deepEqual(message.allowed_mentions, { users: mentionUserIds });
    assert.equal(
      getExaminationDiscordWebhookEnvName(resultLabel),
      'NON_EXTENSION_EXAMINATION_DISCORD_WEBHOOK_URL'
    );
  }

  assert.equal(
    getExaminationDiscordWebhookEnvName('延長'),
    'EXAMINATION_DISCORD_WEBHOOK_URL'
  );
});

test('最初のレッスン日の翌日以降で審査結果が空欄なら未実施と判定する', () => {
  const now = new Date('2026-08-24T03:00:00.000Z'); // JST 2026/08/24 12:00

  assert.equal(isExaminationOverdue({
    lessonDates: ['2026/08/28 10:00', '2026/08/23 18:00', '2026/08/25 12:00'],
    examinationResult: '',
    now,
  }), true);
  assert.equal(isExaminationOverdue({
    lessonDates: ['2026/08/24 09:00', '2026/08/25 12:00'],
    examinationResult: '',
    now,
  }), false);
  assert.equal(isExaminationOverdue({
    lessonDates: ['2026/08/23 18:00'],
    examinationResult: '延長',
    now,
  }), false);
  assert.equal(isExaminationOverdue({
    lessonDates: [],
    examinationResult: '',
    now,
  }), false);
});
