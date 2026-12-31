import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { monthlyTargets } from './monthly-targets.js';
import { portalIntake } from '../utils/reviewIntake.js';
import {
  check, ReviewError, validId, validStudentId, submitReview, submitCorrection, decideCorrection,
} from '../services/tutorPortalReviews.js';

const resultColumns = Array.from({ length: 10 }, (_, index) => 'examination_result_' + (index + 1));

export function portalEnabled(env = process.env) {
  return env.TUTOR_PORTAL_ENABLED === 'true';
}

export function requirePortalConfiguration(env) {
  if (!portalEnabled(env)) return;
  const token = env.EXTENSION_API_TOKEN;
  if (typeof token !== 'string' || token.length < 32 || /\s/.test(token)
    || [env.EXTENSION_TARGETS_READ_TOKEN, env.JWT_SECRET, env.KPI_SNAPSHOT_READ_TOKEN,
      env.CENTRAL_API_TOKEN, env.PORTAL_STATUS_TOKEN].includes(token)) {
    throw new Error('Configure a separate EXTENSION_API_TOKEN for the Tutor Portal.');
  }
}

// Refuse cutover before a listener or a background job can start with the old
// intake disabled but the new tables missing. Never apply DDL on app startup.
export async function checkPortalSchema(pool) {
  try {
    await pool.query(`SELECT r.submitted, r.current_report, c.request_body, c.before_report, c.after_report
        FROM tutor_portal_reviews r JOIN tutor_portal_review_corrections c USING (report_id)
        LIMIT 0`);
  } catch {
    throw new Error('Check the database connection and migrations/014_tutor_portal_reviews.sql before cutover.');
  }
}

function portalAuth(env) {
  return (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!portalEnabled(env)) return res.sendStatus(404);
    const bearer = req.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
    const expected = env.EXTENSION_API_TOKEN;
    if (req.get('Origin') || req.get('Sec-Fetch-Site') || req.get('Cookie') || !bearer
      || !expected || Buffer.byteLength(bearer) !== Buffer.byteLength(expected)
      || !timingSafeEqual(Buffer.from(bearer), Buffer.from(expected))) {
      return res.status(401).json({ success: false, error: '専用の認証が必要です。' });
    }
    next();
  };
}

function handler(work) {
  return async (req, res) => {
    try {
      res.json({ success: true, ...await work(req) });
    } catch (error) {
      if (error instanceof ReviewError) {
        return res.status(error.status).json({ success: false, error: error.message });
      }
      console.error('[Tutor Portal] Review operation unavailable');
      res.status(503).json({ success: false, error: '延長管理との連携を確認できません。' });
    }
  };
}

// Use the same target rules as the monthly lists. A delivery delayed past
// midnight on the last day of the month still belongs to the lesson month.
export async function loadTargets(deps, month, now = new Date()) {
  const ref = new Date(month + '-01T00:00:00Z');
  const offset = (ref.getUTCFullYear() - now.getFullYear()) * 12 + ref.getUTCMonth() - now.getMonth();
  const jstNow = new Date(now.getTime() + 9 * 3600000);
  const sheetOffset = (ref.getUTCFullYear() - jstNow.getUTCFullYear()) * 12
    + ref.getUTCMonth() - jstNow.getUTCMonth();
  check(sheetOffset <= 0, 409, '審査対象月を確認してください。');
  const [{ rows: students }, suspensions, schedule] = await Promise.all([
    deps.pool.query(`SELECT s.student_id AS "studentId", s.plan, s.status,
        TO_CHAR(s.lesson_start_date, 'YYYY-MM-DD') AS "lessonStartDate"
      FROM notion_student_access_snapshot a
      CROSS JOIN LATERAL jsonb_array_elements_text(a.student_ids) ids(student_id)
      JOIN notion_students_cache s ON s.student_id=ids.student_id
      WHERE a.id=1 AND a.synced_at>CURRENT_TIMESTAMP-INTERVAL '48 hours'`),
    deps.fetchSuspensionData({ strict: true }),
    deps.fetchLessonDatesForMonth(sheetOffset, { strict: true }),
  ]);
  if (!students.length || schedule.targetYearMonth !== month) throw new Error('Targets unavailable');
  const plans = new Map();
  for (const student of students) {
    if (!student.studentId) continue;
    plans.set(student.studentId, plans.has(student.studentId) ? null : student.plan);
  }
  const proDates = await deps.fetchProStartDates([...plans.keys()], { strict: true });
  const targets = monthlyTargets(students, suspensions, proDates, {
    lessonMonths: value => deps.lessonMonths(value, offset),
    suspensionMonths: value => deps.suspensionMonths(value, offset),
    proMonths: value => deps.proMonths(value, offset),
  });
  return targets.map(target => {
    const dates = deps.getLessonDatesForStudent(schedule.lessonDatesByStudent, target.studentId);
    const [day, time] = dates[0]?.split(' ') ?? [];
    return {
      ...target, plan: plans.get(target.studentId),
      firstLessonDate: day?.replaceAll('/', '-') ?? null,
      firstLessonTime: time ?? null,
    };
  });
}

async function getMonthlyTargets({ pool, getTargets }, formMode) {
  const month = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit',
  }).format(new Date());
  if (formMode) return { month, data: [], formMode: true };
  const targets = await getTargets(month);
  const { rows } = await pool.query(
    `SELECT student_id,${resultColumns.join(',')} FROM student_extensions WHERE student_id=ANY($1::text[])`,
    [targets.map(row => row.studentId)]);
  const byId = new Map(rows.map(r => [r.student_id, r]));
  const data = targets.map(({ plan, ...target }) => {
    const row = byId.get(target.studentId);
    const results = {};
    for (const [index, key] of resultColumns.entries()) {
      if (row?.[key]) results[index + 1] = row[key];
    }
    return { ...target, results };
  });
  return { month, data };
}

// Share the monthly roster for one minute as in /api/monthly-targets/current.
// Results are always read from Postgres. A submission bypasses this cache.
function cacheRoster(getTargets) {
  let roster;
  return async month => {
    if (!roster || month !== roster.month || Date.now() - roster.created >= 60000) {
      roster = { month, created: Date.now(), pending: getTargets(month) };
    }
    const current = roster;
    try {
      return await current.pending;
    } catch (error) {
      if (roster === current) roster = null;
      throw error;
    }
  };
}

// The old per-cycle notes column can also contain management and hearing notes.
// Return only the notes written by a Tutor in a portal review.
async function getHistory(pool, studentId) {
  check(validStudentId(studentId));
  const { rows } = await pool.query(
    `SELECT result.cycle, result.examination_result, r.report_id,
            r.current_report->>'lesson_date' AS lesson_date,
            r.current_report->>'lesson_time' AS lesson_time,
            r.current_report->>'notes' AS notes
       FROM student_extensions s
       CROSS JOIN LATERAL unnest(ARRAY[${resultColumns.join(',')}]) WITH ORDINALITY
         AS result(examination_result, cycle)
       LEFT JOIN tutor_portal_reviews r ON r.student_id=s.student_id AND r.cycle=result.cycle
       WHERE s.student_id=$1 AND NULLIF(trim(result.examination_result),'') IS NOT NULL
       ORDER BY result.cycle`, [studentId]);
  return { student_id: studentId, data: rows.map(row => ({ ...row, cycle: Number(row.cycle) })) };
}

async function getReport(pool, id) {
  check(validId(id));
  const { rows: [row] } = await pool.query(
    `SELECT r.current_report AS report,
         (SELECT c.status FROM tutor_portal_review_corrections c WHERE c.report_id=r.report_id
          ORDER BY c.requested_at DESC LIMIT 1) AS correction_status
       FROM tutor_portal_reviews r WHERE r.report_id=$1`, [id]);
  check(row, 404, '報告がありません。');
  return row;
}

// The commit is authoritative. Existing jobs consume the durable flags on
// restart/next run, including if either external service is unavailable now.
function runPending(deps, report) {
  const args = { pool: deps.pool, cycle: report.cycle, studentId: report.student_id };
  for (const operation of [deps.notify, deps.automate]) {
    Promise.resolve().then(() => operation(args)).catch(() => {
      console.error('[Tutor Portal] Pending review operations will be retried');
    });
  }
}

export function createPortalRoutes(deps, env = process.env) {
  requirePortalConfiguration(env);
  const router = express.Router();
  router.use(portalAuth(env));
  router.use(express.json({ limit: '32kb' }));
  router.use((error, req, res, next) => {
    res.status(error.status === 413 ? 413 : 400).json({ success: false, error: '入力を確認してください。' });
  });
  const listing = { pool: deps.pool, getTargets: cacheRoster(deps.getTargets) };
  router.get('/targets', handler(() => getMonthlyTargets(listing, !portalIntake(env))));
  router.get('/history/:studentId', handler(req => getHistory(deps.pool, req.params.studentId)));
  router.get('/reports/:reportId', handler(req => getReport(deps.pool, req.params.reportId)));
  router.post('/reviews', handler(async req => {
    check(portalIntake(env), 409, '審査結果は既存フォームから提出してください。');
    const saved = await submitReview(deps, req.body);
    if (saved) runPending(deps, req.body);
    return { report_id: req.body.report_id, status: 'applied' };
  }));
  router.post('/corrections', handler(async req => {
    await submitCorrection(deps.pool, req.body);
    return { request_id: req.body.request_id };
  }));
  router.use((req, res) => res.sendStatus(404));
  return router;
}

// Mounted after the existing SSO, CSRF and crew access middleware.
export function createReviewAdminRoutes(deps, env = process.env) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!portalEnabled(env)) return res.sendStatus(404);
    if (req.user?.role !== 'admin' || !req.user.id) return res.sendStatus(403);
    next();
  });
  router.get('/', handler(async () => {
    const { rows } = await deps.pool.query(
      `SELECT c.request_id, c.request_body, c.requested_at, c.before_report, r.plan
       FROM tutor_portal_review_corrections c JOIN tutor_portal_reviews r USING (report_id)
       WHERE c.status='pending' ORDER BY c.requested_at LIMIT 100`);
    return { data: rows };
  }));
  router.post('/:id', handler(async req => {
    const result = await decideCorrection(deps.pool, req.params.id, String(req.user.id), req.body);
    if (result) runPending(deps, result);
    return { status: req.body.status };
  }));
  return router;
}
