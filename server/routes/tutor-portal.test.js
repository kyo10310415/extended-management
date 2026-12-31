import '../test-database-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { checkPortalSchema, createPortalRoutes, createReviewAdminRoutes, loadTargets } from './tutor-portal.js';
import { syncAllAutomaticExaminationResults } from '../services/examinationResultSyncService.js';
import { portalRenewalCondition } from '../services/examinationAutomationService.js';
import { portalIntake } from '../utils/reviewIntake.js';

const token = randomBytes(32).toString('base64url');
const enabled = { TUTOR_PORTAL_ENABLED: 'true', EXTENSION_API_TOKEN: token };
const studentId = 'TEST000001-XX';
const email = 'test-tutor@oneloopinc.net';
function review(overrides = {}) {
  return {
    report_id: randomUUID(), reservation_id: randomUUID(), calendar_event_id: 'event',
    lesson_date: '2026-05-20', lesson_time: '10:00', cycle: 1, student_id: studentId,
    examination_result: '延長', notes: '確認事項', send_discord_notification: true,
    tutor_id: 'staff-1', confirmed_by: email, confirmed_at: '2026-05-20T01:45:00Z', ...overrides,
  };
}

async function localApi(t, deps = {}, env = enabled) {
  const app = express();
  app.use('/internal', createPortalRoutes(deps, env));
  app.use('/admin', express.json(), (req, res, next) => {
    req.user = { role: req.get('X-Role'), id: 'approver' };
    next();
  }, createReviewAdminRoutes(deps, env));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (path, body, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...headers },
  });
}

test('feature is disabled by default, never accepts a browser session or a shared integration secret', async t => {
  const disabled = await localApi(t, {}, {});
  assert.equal((await disabled('/internal/targets')).status, 404);
  assert.equal((await disabled('/admin', undefined, { 'X-Role': 'admin' })).status, 404);
  assert.throws(() => createPortalRoutes({}, { ...enabled, JWT_SECRET: token }));
  assert.throws(() => createPortalRoutes({}, { TUTOR_PORTAL_ENABLED: 'true' }));
  const send = await localApi(t);
  for (const headers of [{ Authorization: '' }, { Origin: 'https://example.test' }, { Cookie: 'session=example' }]) {
    assert.equal((await send('/internal/reviews', review(), headers)).status, 401);
  }
  for (const role of ['crew', 'leader']) {
    assert.equal((await send('/admin', undefined, { 'X-Role': role })).status, 403);
  }
});

test('form mode suppresses targets and new reviews but retains authenticated history', async t => {
  const env = { ...enabled, TUTOR_PORTAL_FORM_MODE: 'true' };
  assert.equal(portalIntake(env), false);
  assert.equal(portalIntake({ ...env, TUTOR_PORTAL_FORM_MODE: 'false' }), true);
  const send = await localApi(t, { pool: { query: async () => ({ rows: [{ cycle: 1 }] }) } }, env);
  const targets = await (await send('/internal/targets')).json();
  assert.deepEqual(targets.data, []);
  assert.equal(targets.formMode, true);
  assert.equal((await send('/internal/reviews', review())).status, 409);
  assert.equal((await send('/internal/history/' + studentId)).status, 200);
  assert.equal((await send('/internal/history/' + studentId, undefined, { Authorization: '' })).status, 401);
});

test('invalid inputs fail before querying the target list, reviewing a hearing or writing anything', async t => {
  let reads = 0;
  const send = await localApi(t, {
    pool: { query: async () => ({ rows: [] }) },
    getTargets: async () => {
      reads++;
      return [{ studentId, hearing: [1], examination: [], firstLessonDate: '2026-05-20' }];
    },
  });
  for (const fields of [
    { cycle: 11 }, { cycle: '1' }, { cycle: 0 }, { calendar_event_id: '' },
    { examination_result: '' }, { confirmed_by: 'other@example.test' }, { executive_check: '確認済' },
    { lesson_date: '2026-02-31' }, { lesson_time: '25:00' }, { send_discord_notification: 'yes' },
  ]) assert.equal((await send('/internal/reviews', review(fields))).status, 400);
  assert.equal(reads, 0);
  assert.equal((await send('/internal/reviews', review())).status, 409);
});

test('target loading uses the first lesson, rejects source failures, and separates hearing from examination', async () => {
  const deps = {
    pool: { query: async () => ({ rows: [{ studentId, plan: '通常', status: 'アクティブ' }] }) },
    fetchProStartDates: async () => ({}), fetchSuspensionData: async () => ({}),
    fetchLessonDatesForMonth: async () => ({ targetYearMonth: '2026-05', lessonDatesByStudent: {} }),
    getLessonDatesForStudent: () => ['2026/05/20 10:00', '2026/05/20 15:00'],
    proMonths: () => null, suspensionMonths: () => 0, lessonMonths: () => 5,
  };
  const now = new Date('2026-06-03T00:00:00Z');
  const rows = await loadTargets(deps, '2026-05', now);
  assert.deepEqual(rows, [{ studentId, hearing: [], examination: [1], plan: '通常',
    firstLessonDate: '2026-05-20', firstLessonTime: '10:00' }]);
  const unknown = await loadTargets({ ...deps, getLessonDatesForStudent: () => [] }, '2026-05', now);
  assert.equal(unknown[0].firstLessonDate, null);
  await assert.rejects(loadTargets({ ...deps, fetchSuspensionData: async () => { throw Error('outage'); } }, '2026-05', now));
});

test('target list shares the roster but reads results on every request', async t => {
  let calls = 0;
  let result = null;
  const send = await localApi(t, {
    pool: { query: async () => ({ rows: [{ student_id: studentId, examination_result_1: result }] }) },
    getTargets: async () => {
      calls++;
      return [{ studentId, hearing: [], examination: [1], plan: '通常' }];
    },
  });
  const first = await send('/internal/targets');
  assert.equal(first.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual((await first.json()).data[0].results, {});
  result = '延長';
  assert.deepEqual((await (await send('/internal/targets')).json()).data[0].results, { 1: result });
  assert.equal(calls, 1);
});

test('portal cutover keeps existing pending jobs without reading form rows', async t => {
  const previous = process.env.TUTOR_PORTAL_ENABLED;
  process.env.TUTOR_PORTAL_ENABLED = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env.TUTOR_PORTAL_ENABLED;
    else process.env.TUTOR_PORTAL_ENABLED = previous;
  });
  const calls = [];
  const pool = { connect: async () => ({
    query: async sql => { calls.push(sql); return { rows: [{ locked: false }] }; },
    release() {},
  }) };
  const result = await syncAllAutomaticExaminationResults({ pool });
  assert.equal(result.formDisabled, true);
  assert.equal(result.syncedCount, 0);
  assert.equal(calls.length, 2);
  assert.match(calls.join(' '), /examination_discord_notifications/);
  assert.match(calls.join(' '), /examination_result_automations/);
});

test('Postgres integration: replay, existing result, pending notification flags and audited corrections', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const client = { query: (sql, values) => db.query(sql, values), release() {} };
  const pool = { ...client, connect: async () => client };
  const columns = Array.from({ length: 10 }, (_, i) => `
    examination_result_${i + 1} varchar(50), notes_${i + 1} text,
    examination_result_manual_override_${i + 1} boolean NOT NULL DEFAULT FALSE,
    discord_notification_sent_${i + 1} boolean NOT NULL DEFAULT FALSE,
    discord_notification_pending_${i + 1} boolean NOT NULL DEFAULT FALSE,
    discord_notification_result_label_${i + 1} varchar(20),
    revenue_extension_pending_${i + 1} boolean NOT NULL DEFAULT FALSE,
    revenue_extension_completed_${i + 1} boolean NOT NULL DEFAULT FALSE,
    revenue_extension_amount_${i + 1} integer,
    student_extension_notification_pending_${i + 1} boolean NOT NULL DEFAULT FALSE`);
  await db.exec(`CREATE TABLE student_extensions (
    student_id varchar(50) PRIMARY KEY, updated_at timestamp, hearing_status_1 boolean, ${columns.join(',')});
    CREATE TABLE notion_students_cache (student_id varchar(50) PRIMARY KEY, plan text, status text, lesson_start_date date);
    CREATE TABLE notion_student_access_snapshot (id int PRIMARY KEY, synced_at timestamp, student_ids jsonb NOT NULL);`);
  const migration = await readFile(new URL('../../migrations/014_tutor_portal_reviews.sql', import.meta.url), 'utf8');
  await assert.rejects(checkPortalSchema(pool), /014_tutor_portal_reviews/);
  await db.exec(migration);
  await db.exec(migration);
  await checkPortalSchema(pool);
  await db.query("INSERT INTO notion_students_cache VALUES ($1, '通常', 'アクティブ', '2026-01-01')", [studentId]);
  await db.query('INSERT INTO notion_student_access_snapshot VALUES(1, NOW(), $1::jsonb)', [JSON.stringify([studentId])]);
  const rosterDeps = {
    pool, fetchSuspensionData: async () => ({}), fetchProStartDates: async () => ({}),
    fetchLessonDatesForMonth: async () => ({ targetYearMonth: '2026-05', lessonDatesByStudent: {} }),
    getLessonDatesForStudent: () => ['2026/05/20'],
    lessonMonths: date => date === '2026-01-01' ? 5 : 0, suspensionMonths: () => 0, proMonths: () => null,
  };
  const roster = await loadTargets(rosterDeps, '2026-05', new Date('2026-05-10T12:00Z'));
  assert.equal(roster[0].firstLessonDate, '2026-05-20');
  assert.equal(roster[0].firstLessonTime, null);
  await db.query("INSERT INTO student_extensions(student_id,notes_1,hearing_status_1,examination_result_2) VALUES ($1,'履歴',true,'在籍')", [studentId]);
  const targets = [{ studentId, hearing: [], examination: [1,2], firstLessonDate: '2026-05-20',
    firstLessonTime: '10:00', plan: '通常' }];
  const calls = [];
  const send = await localApi(t, {
    pool, getTargets: async () => targets, notify: async () => calls.push('notify'), automate: async () => calls.push('automate'),
  });
  const submit = body => send('/internal/reviews', body);
  const row = async () => (await db.query('SELECT * FROM student_extensions')).rows[0];
  const report = review();
  await db.query("UPDATE notion_student_access_snapshot SET synced_at=NOW()-INTERVAL '49 hours'");
  assert.equal((await submit(report)).status, 409);
  await db.query('UPDATE notion_student_access_snapshot SET synced_at=NOW()');
  assert.equal((await submit(review({ cycle: 2 }))).status, 409);
  assert.equal((await submit(review({ examination_result: 'EP継続' }))).status, 400);
  assert.equal((await submit(review({ lesson_time: '11:00' }))).status, 409);
  assert.equal((await db.query('SELECT * FROM tutor_portal_reviews')).rows.length, 0);
  assert.equal((await submit(report)).status, 200);
  assert.equal((await submit(review({ reservation_id: report.reservation_id, cycle: 2 }))).status, 409);
  assert.equal((await submit(report)).status, 200);
  assert.equal((await submit(review())).status, 409);
  assert.equal((await submit({ ...report, notes: '上書き' })).status, 409);
  assert.deepEqual(calls, ['notify', 'automate']);
  const saved = await row();
  async function renewalAllowed(cycle, env) {
    const params = [studentId];
    const condition = portalRenewalCondition(cycle, params, env);
    const result = await db.query(`SELECT 1 FROM student_extensions WHERE student_id=$1 ${condition}`, params);
    return result.rows.length === 1;
  }
  assert.equal(await renewalAllowed(1, enabled), true);
  assert.equal(await renewalAllowed(2, enabled), true); // Not a portal review
  assert.equal(saved.hearing_status_1, true);
  assert.equal(saved.notes_1, '履歴\n確認事項');
  assert.equal(saved.examination_result_1, '延長');
  assert.equal(saved.discord_notification_pending_1, true);
  assert.equal(saved.revenue_extension_amount_1, 22000);
  assert.equal(saved.revenue_extension_pending_1, true);
  assert.equal(saved.student_extension_notification_pending_1, false);
  const response = await (await send('/internal/targets')).json();
  assert.deepEqual(response.data[0].results, { 1: '延長', 2: '在籍' });
  assert.equal(response.data[0].plan, undefined);

  const lookup = () => send('/internal/reports/' + report.report_id).then(r => r.json());
  const request = { request_id: randomUUID(), report_id: report.report_id, requested_by: email,
    changes: { examination_result: '退会', notes: '訂正' }, reason: '選択ミス' };
  const correct = body => send('/internal/corrections', body);
  assert.equal((await correct({ ...request, requested_by: 'someone@oneloopinc.net' })).status, 403);
  assert.equal((await correct({ ...request, changes: { executive_check: '確認済' } })).status, 400);
  assert.equal((await correct({ ...request, changes: { examination_result: 'EP継続' } })).status, 400);
  assert.equal((await correct(request)).status, 200);
  assert.equal((await correct(request)).status, 200);
  assert.equal((await correct({ ...request, reason: '変更' })).status, 409);
  assert.equal((await correct({ ...request, request_id: randomUUID() })).status, 409);
  assert.equal((await lookup()).correction_status, 'pending');
  const decision = { status: 'approved', reason: '確認済み', send_discord_notification: false };
  const decide = (id, body, role = 'admin') => send('/admin/' + id, body, { 'X-Role': role });
  assert.equal((await decide(request.request_id, decision, 'leader')).status, 403);
  const inbox = await send('/admin', undefined, { 'X-Role': 'admin' });
  assert.equal((await inbox.json()).data[0].request_id, request.request_id);
  assert.equal((await decide(request.request_id, { ...decision, reason: '' })).status, 400);
  await db.query("UPDATE student_extensions SET notes_1='別の人が追記'");
  assert.equal((await decide(request.request_id, decision)).status, 409);
  assert.equal((await row()).notes_1, '別の人が追記');
  await db.query('UPDATE student_extensions SET notes_1=$1', [saved.notes_1]);
  assert.equal((await decide(request.request_id, decision)).status, 200);
  assert.equal((await decide(request.request_id, decision)).status, 409);
  assert.equal((await submit(report)).status, 200);
  assert.equal((await lookup()).report.examination_result, '退会');
  assert.equal((await lookup()).correction_status, 'approved');
  assert.equal(await renewalAllowed(1, enabled), false);
  assert.equal(await renewalAllowed(1, {}), true);
  assert.equal((await row()).revenue_extension_pending_1, false);
  assert.equal((await row()).discord_notification_pending_1, false);
  assert.equal((await row()).notes_1, '履歴\n訂正');
  assert.equal((await send('/internal/history/invalid')).status, 400);
  assert.deepEqual((await (await send('/internal/history/TEST000002-XX')).json()).data, []);
  const history = await (await send('/internal/history/' + studentId)).json();
  assert.deepEqual(history.data, [
    { cycle: 1, examination_result: '退会', report_id: report.report_id,
      lesson_date: report.lesson_date, lesson_time: report.lesson_time, notes: '訂正' },
    { cycle: 2, examination_result: '在籍', report_id: null, lesson_date: null, lesson_time: null, notes: null },
  ]);
  const audit = (await db.query('SELECT * FROM tutor_portal_review_corrections')).rows[0];
  assert.equal(audit.before_report.examination_result, '延長');
  assert.equal(audit.after_report.examination_result, '退会');
  assert.equal(audit.decided_by, 'approver');
  assert.equal(audit.decision_reason, decision.reason);
  const second = { ...request, request_id: randomUUID(), changes: { notes: '別の訂正' } };
  assert.equal((await correct(second)).status, 200);
  assert.equal((await decide(second.request_id, { ...decision, status: 'rejected' })).status, 200);
  assert.equal((await lookup()).correction_status, 'rejected');
  assert.equal((await row()).notes_1, '履歴\n訂正');
  await db.query("UPDATE notion_students_cache SET plan='エントリープラン'");
  targets[0].plan = 'エントリープラン';
  targets[0].examination = [10];
  assert.equal((await submit(review({ cycle: 10 }))).status, 400);
  assert.equal((await submit(review({ cycle: 10, examination_result: 'EP継続', send_discord_notification: false }))).status, 200);
  assert.equal((await row()).revenue_extension_amount_10, 5980);
  assert.equal((await row()).discord_notification_pending_10, false);
});
