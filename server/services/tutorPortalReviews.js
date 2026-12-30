import { isDeepStrictEqual } from 'node:util';
import { ENTRY_PLAN_EXAMINATION_RESULTS } from '../../shared/entryPlanExamination.js';
import { ENTRY_PLAN_NAME, MAX_EXTENSION_CYCLE, getExaminationRevenueAmount } from '../utils/examinationCycle.js';

export class ReviewError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function check(condition, status = 400, message = '入力内容を確認してください。') {
  if (!condition) throw new ReviewError(status, message);
}

const fields = ['report_id', 'reservation_id', 'student_id', 'calendar_event_id', 'lesson_date',
  'lesson_time', 'cycle', 'examination_result', 'notes', 'send_discord_notification',
  'tutor_id', 'confirmed_by', 'confirmed_at'];
const ordinary = ['在籍', '退会', '永久会員', '未払い', '音信不通'];
const notify = ['延長', '退会', '永久会員', ...ENTRY_PLAN_EXAMINATION_RESULTS];
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
export const validId = value => typeof value === 'string' && uuid.test(value);
export const validStudentId = value => typeof value === 'string' && /^[A-Z]{4}[0-9]{6}-[A-Z]{2}$/.test(value);
const singleLine = (value, max) => typeof value === 'string' && value.trim().length > 0
  && value === value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const email = value => singleLine(value, 254) && /^[^@\s]+@oneloopinc\.net$/i.test(value);
const validText = value => typeof value === 'string' && value.length <= 4000 && !value.includes('\0');
const knownKeys = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).every(key => keys.includes(key));

function validateChoice(result, plan, send) {
  const choices = plan === ENTRY_PLAN_NAME ? ENTRY_PLAN_EXAMINATION_RESULTS : ['延長'];
  check(ordinary.includes(result) || choices.includes(result), 400, 'このプランで選択できない結果です。');
  check(!send || notify.includes(result), 400, 'この結果は通知対象外です。');
}

export function validateReview(body) {
  check(knownKeys(body, fields) && validId(body.report_id) && validId(body.reservation_id));
  check(validStudentId(body.student_id));
  check(singleLine(body.calendar_event_id, 255) && singleLine(body.tutor_id, 50) && email(body.confirmed_by));
  check(Number.isInteger(body.cycle) && body.cycle >= 1 && body.cycle <= MAX_EXTENSION_CYCLE);
  check(singleLine(body.examination_result, 50) && typeof body.send_discord_notification === 'boolean');
  check(body.notes === undefined || validText(body.notes));
  check(typeof body.lesson_time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(body.lesson_time));
  check(typeof body.lesson_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.lesson_date)
    && Number.isFinite(Date.parse(body.lesson_date))
    && new Date(body.lesson_date).toISOString().slice(0, 10) === body.lesson_date);
  check(typeof body.confirmed_at === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(body.confirmed_at)
    && Number.isFinite(Date.parse(body.confirmed_at)));
}

export function validReason(reason) {
  return validText(reason) && reason.trim().length > 0;
}

function validateRequest(body) {
  check(knownKeys(body, ['request_id', 'report_id', 'requested_by', 'reason', 'changes'])
    && validId(body.request_id) && validId(body.report_id) && email(body.requested_by) && validReason(body.reason));
  check(knownKeys(body.changes, ['examination_result', 'notes']) && Object.keys(body.changes).length);
  if ('notes' in body.changes) check(validText(body.changes.notes));
}

async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') throw new ReviewError(409, '既存の審査または申請を確認してください。');
    throw error;
  } finally {
    client.release();
  }
}

// Serialize retries by receipt ID, including requests racing on different students.
async function lockId(client, id) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
}

async function replay(db, body) {
  const { rows } = await db.query('SELECT submitted FROM tutor_portal_reviews WHERE report_id = $1', [body.report_id]);
  if (!rows.length) return false;
  check(isDeepStrictEqual(rows[0].submitted, body), 409, '同じ報告IDの内容が異なります。');
  return true;
}

// These flags feed the existing post-commit Discord / sales jobs. Leave hearing,
// certainty, executive approval, completed transfers and already sent messages intact.
async function writeResult(client, report, plan, previous = null) {
  const { cycle, student_id: studentId, examination_result: result } = report;
  check(Number.isInteger(cycle) && cycle >= 1 && cycle <= MAX_EXTENSION_CYCLE);
  const { rows: [existing] } = await client.query(
    `SELECT examination_result_${cycle} AS result, notes_${cycle} AS notes,
        revenue_extension_completed_${cycle} AS posted,
        discord_notification_sent_${cycle} AS sent
      FROM student_extensions WHERE student_id=$1 FOR UPDATE`, [studentId]);
  check(existing && (previous ? existing.result === previous.examination_result : !existing.result?.trim()),
    409, '登録済みの審査結果と競合しました。');
  let notes = existing.notes;
  if ((previous?.notes ?? '') !== (report.notes ?? '')) {
    // Only replace our own appended note; never drop a subsequent hearing edit.
    if (previous?.notes) {
      check(notes === previous.notes || notes?.endsWith('\n' + previous.notes),
        409, '既存の備考が変更されています。');
      notes = notes === previous.notes ? '' : notes.slice(0, -previous.notes.length - 1);
    }
    notes = [notes, report.notes].filter(Boolean).join('\n');
  }
  const changed = result !== existing.result;
  const amount = getExaminationRevenueAmount(plan, result);
  const shouldSend = report.send_discord_notification && !existing.sent;
  await client.query(
    `UPDATE student_extensions SET
        examination_result_${cycle}=$2::text,
        examination_result_manual_override_${cycle}=TRUE,
        notes_${cycle}=$3,
        revenue_extension_pending_${cycle}=CASE WHEN $4 THEN $5 ELSE revenue_extension_pending_${cycle} END,
        revenue_extension_amount_${cycle}=CASE WHEN $4 AND NOT revenue_extension_completed_${cycle}
          THEN $6::integer ELSE revenue_extension_amount_${cycle} END,
        discord_notification_pending_${cycle}=CASE WHEN $4 THEN $7 ELSE discord_notification_pending_${cycle} END,
        discord_notification_result_label_${cycle}=CASE WHEN $4 AND NOT discord_notification_sent_${cycle}
          THEN CASE WHEN $7 THEN $2::text ELSE NULL END ELSE discord_notification_result_label_${cycle} END,
        student_extension_notification_pending_${cycle}=CASE WHEN $4 THEN FALSE ELSE student_extension_notification_pending_${cycle} END,
        updated_at=CURRENT_TIMESTAMP
     WHERE student_id=$1`,
    [studentId, result, notes, changed, amount !== null && !existing.posted, amount, shouldSend]);
}

export async function submitReview({ pool, getTargets }, body) {
  validateReview(body);
  if (await replay(pool, body)) return false;
  const { student_id: studentId, cycle, report_id: reportId, reservation_id: reservationId } = body;
  const targets = await getTargets(body.lesson_date.slice(0, 7));
  const target = targets.find(t => t.studentId === studentId);
  check(target?.examination.includes(cycle) && target.firstLessonDate === body.lesson_date
    && (!target.firstLessonTime || target.firstLessonTime === body.lesson_time),
    409, '対象回と最初のレッスン日時を確認してください。');
  validateChoice(body.examination_result, target.plan, body.send_discord_notification);
  return transaction(pool, async client => {
    await lockId(client, reportId);
    if (await replay(client, body)) return false;
    const student = await client.query(
      `SELECT s.plan FROM notion_students_cache s CROSS JOIN notion_student_access_snapshot a
       WHERE s.student_id=$1 AND s.status=$2 AND a.id=1
         AND a.synced_at>CURRENT_TIMESTAMP-INTERVAL '48 hours'
         AND a.student_ids @> jsonb_build_array(s.student_id) FOR SHARE`,
      [studentId, 'アクティブ']);
    check(student.rows.length === 1 && target.plan && student.rows[0].plan === target.plan,
      409, '名簿と契約プランを確認してください。');
    await client.query('INSERT INTO student_extensions(student_id) VALUES ($1) ON CONFLICT DO NOTHING', [studentId]);
    await client.query(
      `INSERT INTO tutor_portal_reviews (report_id,reservation_id,student_id,cycle,plan,submitted,current_report)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$6::jsonb)`,
      [reportId, reservationId, studentId, cycle, target.plan, body]);
    await writeResult(client, body, target.plan);
    return true;
  });
}

export async function submitCorrection(pool, body) {
  validateRequest(body);
  await transaction(pool, async client => {
    await lockId(client, body.request_id);
    const { rows: [old] } = await client.query(
      'SELECT request_body FROM tutor_portal_review_corrections WHERE request_id=$1', [body.request_id]);
    if (old) {
      check(isDeepStrictEqual(old.request_body, body), 409, '同じ申請IDの内容が異なります。');
      return;
    }
    const { rows: [review] } = await client.query(
      'SELECT current_report, plan FROM tutor_portal_reviews WHERE report_id=$1 FOR UPDATE', [body.report_id]);
    check(review, 404, '元の報告がありません。');
    const current = review.current_report;
    check(current.confirmed_by.toLowerCase() === body.requested_by.toLowerCase(), 403, '提出者が一致しません。');
    if ('examination_result' in body.changes) validateChoice(body.changes.examination_result, review.plan, false);
    check(!isDeepStrictEqual(current, { ...current, ...body.changes }), 400, '変更がありません。');
    await client.query(
      `INSERT INTO tutor_portal_review_corrections (request_id,report_id,request_body,before_report)
       VALUES ($1,$2,$3,$4)`, [body.request_id, body.report_id, body, current]);
  });
}

export async function decideCorrection(pool, id, actor, decision) {
  check(validId(id) && knownKeys(decision, ['status', 'reason', 'send_discord_notification'])
    && ['approved','rejected'].includes(decision.status) && validReason(decision.reason)
    && typeof decision.send_discord_notification === 'boolean');
  return transaction(pool, async client => {
    // Keep any in-flight notification or sheet transfer from racing a correction.
    for (const lock of ['examination_discord_notifications','examination_result_automations']) {
      const { rows } = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [lock]);
      check(rows[0].locked, 409, '通知または売上転記中です。少し待って再度お試しください。');
    }
    const { rows: [request] } = await client.query(
      `SELECT c.*, r.current_report, r.plan FROM tutor_portal_review_corrections c
       JOIN tutor_portal_reviews r USING (report_id) WHERE c.request_id=$1 FOR UPDATE`, [id]);
    check(request, 404, '対象の申請がありません。');
    check(request.status === 'pending', 409, 'この申請は処理済みです。');
    const current = request.current_report;
    let updated = current;
    if (decision.status === 'approved') {
      check(isDeepStrictEqual(current, request.before_report), 409, '元の報告が変更されています。');
      updated = { ...current, ...request.request_body.changes };
      if (current.examination_result !== updated.examination_result) {
        updated.send_discord_notification = decision.send_discord_notification;
        validateChoice(updated.examination_result, request.plan, updated.send_discord_notification);
      }
      await writeResult(client, updated, request.plan, current);
      await client.query('UPDATE tutor_portal_reviews SET current_report=$1 WHERE report_id=$2',
        [updated, request.report_id]);
    }
    await client.query(
      `UPDATE tutor_portal_review_corrections SET status=$2, decided_at=NOW(),
         decided_by=$3, decision_reason=$4, after_report=$5 WHERE request_id=$1`,
      [id, decision.status, actor, decision.reason, updated]);
    return decision.status === 'approved' ? updated : null;
  });
}
