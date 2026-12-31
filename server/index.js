import { getDatabaseConfig } from './utils/databaseConfig.js';
import express from 'express';
import chatgptReader from '../chatgpt-readonly/reader.cjs';
import { createRequire } from 'node:module';
const chatgptCatalog = createRequire(import.meta.url)('../chatgpt-readonly/catalog.json');
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pkg from 'pg';
import cookieParser from 'cookie-parser';
const { Pool } = pkg;

// SSO Authentication Middleware
import { createSsoAuthMiddleware, readSsoConfiguration } from './middleware/sso-auth-middleware.js';
import { createCrewAccessMiddleware, createCrewStudentsHandler } from './middleware/crew-access.js';

// Routes
import notionRoutes from './routes/notion.js';
import studentsRoutes from './routes/students.js';
import sheetsRoutes from './routes/sheets.js';
import notificationsRoutes from './routes/notifications.js';
import proPlanRoutes from './routes/pro-plan.js';
import kpiExportRoutes from './routes/kpi-export.js';
import kpiSnapshotsRoutes from './routes/kpi-snapshots.js';
import forcedWithdrawalsRoutes from './routes/forced-withdrawals.js';
import { createKpiSettingsRouter } from './routes/kpi-settings.js';
import { createExaminationHistoryRouter } from './routes/examination-history.js';
import { createMonthlyTargetsRouter } from './routes/monthly-targets.js';
import { checkPortalSchema, createPortalRoutes, createReviewAdminRoutes, loadTargets, portalEnabled } from './routes/tutor-portal.js';
import { processPendingExaminationDiscordNotifications } from './services/examinationResultSyncService.js';
import { processPendingExaminationAutomations } from './services/examinationAutomationService.js';
import { fetchStudents } from './services/notionService.js';
import { fetchSuspensionData, fetchLessonDatesForMonth, getLessonDatesForStudent } from './services/sheetsService.js';
import { fetchProStartDates, calculateProPlanMonths } from './services/proPlanExternalService.js';
import { calculateMonthsElapsed, calculateEffectiveSuspensionMonths } from './utils/dateUtils.js';
import { getDefaultKpiTargetRate } from './services/kpiSettingsService.js';
import { quarantineEmptyOrphans } from './services/emptyOrphanRepair.js';

// Background services
import { 
  initializeDataPreload, 
  initializeAutomaticExaminationResultSync,
  initializeSuspensionPaymentSync,
  initializeCurrentKPISnapshot,
  initializeMonthlyKPISnapshot,
  scheduleDailyUpdate,
  scheduleAutomaticExaminationResultSync,
  scheduleSuspensionPaymentSync,
  scheduleSuspensionEndNotifications,
  scheduleMonthlyStudentListNotifications,
  scheduleIncompleteListNotifications,
  scheduleMonthlyKPIExport,
  scheduleMonthlyKPISnapshot,
  scheduleWeeklyKPISnapshot,
  scheduleCurrentKPISnapshot
} from './services/backgroundService.js';

dotenv.config();
const ssoConfiguration = readSsoConfiguration();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Database connection
export const pool = new Pool(getDatabaseConfig(process.env.DATABASE_URL, process.env, { allowLocalPlaintext: true }));

// Test database connection
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('Database connection error:', err);
  } else {
    console.log('✅ Database connected successfully');
  }
});

// Authenticate internal calls before parsing the body or applying browser CORS.
const portal = {
  pool,
  notify: processPendingExaminationDiscordNotifications,
  automate: processPendingExaminationAutomations,
  getTargets: month => loadTargets({
    pool, fetchSuspensionData, fetchProStartDates, fetchLessonDatesForMonth, getLessonDatesForStudent,
    lessonMonths: calculateMonthsElapsed, suspensionMonths: calculateEffectiveSuspensionMonths,
    proMonths: calculateProPlanMonths,
  }, month),
};
app.use('/internal/tutor-portal', createPortalRoutes(portal));
if (portalEnabled()) await checkPortalSchema(pool);

// Middleware
app.use(cors({ origin: ssoConfiguration.appOrigin, credentials: true }));
app.use(express.json());
app.use(cookieParser());

// Separately authenticated, read-only integration; does not grant an SSO session.
app.use('/integrations/chatgpt/v1', chatgptReader.expressHandler({ catalog: chatgptCatalog, pool }));

// SSO Authentication (must be before routes)
app.use(createSsoAuthMiddleware(ssoConfiguration));
app.use(createCrewAccessMiddleware({ queryable: pool }));
app.get('/api/auth/me', (req, res) => res.json({
  role: req.user.role,
  ...(portalEnabled() && { tutorPortal: true }),
  ...(portalEnabled() && process.env.TUTOR_PORTAL_FORM_MODE === 'true' && { reviewFormMode: true }),
}));
app.use('/api/tutor-portal/corrections', createReviewAdminRoutes(portal));
app.get('/api/crew/students', createCrewStudentsHandler({ queryable: pool }));

// Serve static files from dist directory
app.use(express.static(path.join(__dirname, '../dist')));

// API Routes
app.use('/api/notion', notionRoutes);
app.use('/api/students', studentsRoutes);
app.use('/api/sheets', sheetsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/pro-plan', proPlanRoutes);
app.use('/api/kpi-export', kpiExportRoutes);
app.use('/api/kpi-snapshots', kpiSnapshotsRoutes);
app.use('/api/kpi-settings', createKpiSettingsRouter({ queryable: pool }));
app.use('/api/forced-withdrawals', forcedWithdrawalsRoutes);
app.use('/api/examination-history', createExaminationHistoryRouter({
  queryable: pool, fetchStudents, fetchSuspensionData, fetchProStartDates,
  lessonMonths: calculateMonthsElapsed, suspensionMonths: calculateEffectiveSuspensionMonths, proMonths: calculateProPlanMonths,
}));
app.use('/api/monthly-targets', createMonthlyTargetsRouter({
  queryable: pool,
  fetchStudents, fetchSuspensionData, fetchProStartDates,
  lessonMonths: calculateMonthsElapsed, suspensionMonths: calculateEffectiveSuspensionMonths, proMonths: calculateProPlanMonths,
}));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Serve index.html for all non-API routes (SPA support)
app.get('*', (req, res) => {
  if (!req.path.startsWith('/api')) {
    res.sendFile(path.join(__dirname, '../dist/index.html'));
  } else {
    res.status(404).json({ error: 'API endpoint not found' });
  }
});

// Initialize database tables
async function initDatabase() {
  const createTableQuery = `
    CREATE TABLE IF NOT EXISTS student_extensions (
      id SERIAL PRIMARY KEY,
      student_id VARCHAR(50) UNIQUE NOT NULL,
      
      -- 1回目（4ヶ月目・5ヶ月目用）
      extension_certainty_1 VARCHAR(20),
      hearing_status_1 BOOLEAN DEFAULT false,
      examination_result_1 VARCHAR(50),
      examination_result_manual_override_1 BOOLEAN NOT NULL DEFAULT false,
      discord_notification_sent_1 BOOLEAN NOT NULL DEFAULT false,
      discord_notification_pending_1 BOOLEAN NOT NULL DEFAULT false,
      discord_notification_result_label_1 VARCHAR(20),
      discord_notification_sent_at_1 TIMESTAMP,
      notes_1 TEXT,
      
      -- 2回目（10ヶ月目・11ヶ月目用）
      extension_certainty_2 VARCHAR(20),
      hearing_status_2 BOOLEAN DEFAULT false,
      examination_result_2 VARCHAR(50),
      examination_result_manual_override_2 BOOLEAN NOT NULL DEFAULT false,
      discord_notification_sent_2 BOOLEAN NOT NULL DEFAULT false,
      discord_notification_pending_2 BOOLEAN NOT NULL DEFAULT false,
      discord_notification_result_label_2 VARCHAR(20),
      discord_notification_sent_at_2 TIMESTAMP,
      notes_2 TEXT,
      
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_student_id ON student_extensions(student_id);
  `;

  // 既存テーブルに新しいカラムを追加するマイグレーション
  const migrationQuery = `
    -- 1回目のカラム追加（存在しない場合のみ）
    DO $$
    DECLARE
      cycle_number INTEGER;
    BEGIN
      -- 既存のカラムを_1にリネーム
      IF EXISTS (SELECT 1 FROM information_schema.columns 
                 WHERE table_name = 'student_extensions' 
                 AND column_name = 'extension_certainty'
                 AND column_name NOT LIKE '%_1') THEN
        ALTER TABLE student_extensions 
          RENAME COLUMN extension_certainty TO extension_certainty_1;
        ALTER TABLE student_extensions 
          RENAME COLUMN hearing_status TO hearing_status_1;
        ALTER TABLE student_extensions 
          RENAME COLUMN examination_result TO examination_result_1;
        ALTER TABLE student_extensions 
          RENAME COLUMN notes TO notes_1;
      END IF;

      -- 2回目のカラム追加
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns 
                     WHERE table_name = 'student_extensions' 
                     AND column_name = 'extension_certainty_2') THEN
        ALTER TABLE student_extensions 
          ADD COLUMN extension_certainty_2 VARCHAR(20),
          ADD COLUMN hearing_status_2 BOOLEAN DEFAULT false,
          ADD COLUMN examination_result_2 VARCHAR(50),
          ADD COLUMN notes_2 TEXT;
      END IF;

      -- 3回目（Proプラン用）のカラム追加
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns 
                     WHERE table_name = 'student_extensions' 
                     AND column_name = 'extension_certainty_3') THEN
        ALTER TABLE student_extensions 
          ADD COLUMN extension_certainty_3 VARCHAR(20),
          ADD COLUMN hearing_status_3 BOOLEAN DEFAULT false,
          ADD COLUMN examination_result_3 VARCHAR(50),
          ADD COLUMN notes_3 TEXT;
      END IF;

      -- 4回目（PROプラン継続4か月目ヒアリング）のカラム追加
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns 
                     WHERE table_name = 'student_extensions' 
                     AND column_name = 'extension_certainty_4') THEN
        ALTER TABLE student_extensions 
          ADD COLUMN extension_certainty_4 VARCHAR(20),
          ADD COLUMN hearing_status_4 BOOLEAN DEFAULT false,
          ADD COLUMN examination_result_4 VARCHAR(50),
          ADD COLUMN notes_4 TEXT;
      END IF;

      -- 5回目（PROプラン継続10か月目ヒアリング）のカラム追加
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns 
                     WHERE table_name = 'student_extensions' 
                     AND column_name = 'extension_certainty_5') THEN
        ALTER TABLE student_extensions 
          ADD COLUMN extension_certainty_5 VARCHAR(20),
          ADD COLUMN hearing_status_5 BOOLEAN DEFAULT false,
          ADD COLUMN examination_result_5 VARCHAR(50),
          ADD COLUMN notes_5 TEXT;
      END IF;

      -- 6回目（PROプラン継続16か月目ヒアリング）のカラム追加
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns 
                     WHERE table_name = 'student_extensions' 
                     AND column_name = 'extension_certainty_6') THEN
        ALTER TABLE student_extensions 
          ADD COLUMN extension_certainty_6 VARCHAR(20),
          ADD COLUMN hearing_status_6 BOOLEAN DEFAULT false,
          ADD COLUMN examination_result_6 VARCHAR(50),
          ADD COLUMN notes_6 TEXT;
      END IF;

      -- 7〜10回目（画面上で選択可能な将来サイクル）のカラム追加
      FOR cycle_number IN 7..10 LOOP
        EXECUTE format(
          'ALTER TABLE student_extensions
             ADD COLUMN IF NOT EXISTS extension_certainty_%1$s VARCHAR(20),
             ADD COLUMN IF NOT EXISTS hearing_status_%1$s BOOLEAN DEFAULT false,
             ADD COLUMN IF NOT EXISTS examination_result_%1$s VARCHAR(50),
             ADD COLUMN IF NOT EXISTS notes_%1$s TEXT',
          cycle_number
        );
      END LOOP;

      -- 手動編集ロックを全サイクルに追加。
      -- 初回追加時のみ、既存の審査結果は手入力済みとして保護する。
      FOR cycle_number IN 1..10 LOOP
        IF NOT EXISTS (
          SELECT 1
            FROM information_schema.columns
           WHERE table_name = 'student_extensions'
             AND column_name = 'examination_result_manual_override_' || cycle_number
        ) THEN
          EXECUTE format(
            'ALTER TABLE student_extensions
               ADD COLUMN examination_result_manual_override_%1$s BOOLEAN NOT NULL DEFAULT false',
            cycle_number
          );
          EXECUTE format(
            'UPDATE student_extensions
                SET examination_result_manual_override_%1$s = true
              WHERE NULLIF(BTRIM(examination_result_%1$s), '''') IS NOT NULL',
            cycle_number
          );
        END IF;

        -- Discord通知状態。既存レコードは送信待ちにせず、導入後の「延長」遷移だけを通知する。
        EXECUTE format(
          'ALTER TABLE student_extensions
             ADD COLUMN IF NOT EXISTS discord_notification_sent_%1$s BOOLEAN NOT NULL DEFAULT false,
             ADD COLUMN IF NOT EXISTS discord_notification_pending_%1$s BOOLEAN NOT NULL DEFAULT false,
             ADD COLUMN IF NOT EXISTS discord_notification_result_label_%1$s VARCHAR(20),
             ADD COLUMN IF NOT EXISTS discord_notification_sent_at_%1$s TIMESTAMP',
          cycle_number
        );

        -- 審査結果に応じた売上予測追記・統括チェック・生徒様通知状態。
        EXECUTE format(
          'ALTER TABLE student_extensions
             ADD COLUMN IF NOT EXISTS executive_check_%1$s VARCHAR(20),
             ADD COLUMN IF NOT EXISTS revenue_extension_pending_%1$s BOOLEAN NOT NULL DEFAULT false,
             ADD COLUMN IF NOT EXISTS revenue_extension_completed_%1$s BOOLEAN NOT NULL DEFAULT false,
             ADD COLUMN IF NOT EXISTS revenue_extension_amount_%1$s INTEGER,
             ADD COLUMN IF NOT EXISTS revenue_extension_start_month_%1$s VARCHAR(7),
             ADD COLUMN IF NOT EXISTS revenue_extension_end_month_%1$s VARCHAR(7),
             ADD COLUMN IF NOT EXISTS revenue_extension_synced_at_%1$s TIMESTAMP,
             ADD COLUMN IF NOT EXISTS student_extension_notification_pending_%1$s BOOLEAN NOT NULL DEFAULT false,
             ADD COLUMN IF NOT EXISTS student_extension_notification_sent_%1$s BOOLEAN NOT NULL DEFAULT false,
             ADD COLUMN IF NOT EXISTS student_extension_notification_sent_at_%1$s TIMESTAMP',
          cycle_number
        );
        EXECUTE format(
          'UPDATE student_extensions
              SET revenue_extension_amount_%1$s = 22000
            WHERE revenue_extension_amount_%1$s IS NULL
              AND (COALESCE(revenue_extension_pending_%1$s, FALSE)
                OR COALESCE(revenue_extension_completed_%1$s, FALSE))',
          cycle_number
        );
      END LOOP;
    END $$;
  `;

  try {
    await pool.query(createTableQuery);
    await pool.query(migrationQuery);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS examination_form_sync_state (
        singleton_id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton_id = TRUE),
        last_processed_row INTEGER NOT NULL CHECK (last_processed_row >= 1),
        initialized_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE examination_form_sync_state
        ADD COLUMN IF NOT EXISTS ep_last_processed_row INTEGER CHECK (ep_last_processed_row >= 1);
    `);

    // KPI月次スナップショットテーブルの作成
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kpi_monthly_snapshots (
        id SERIAL PRIMARY KEY,
        year_month VARCHAR(7) NOT NULL,           -- 例: '2026-05'
        month_label VARCHAR(20) NOT NULL,         -- 例: '2026年05月'
        snapshot_data JSONB NOT NULL,             -- 全体KPI（examination/extension/withdrawal/remaining/rates）
        tutor_data JSONB DEFAULT '[]'::jsonb,     -- Tutor別KPI配列
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(year_month)
      );
      CREATE INDEX IF NOT EXISTS idx_kpi_snapshots_year_month ON kpi_monthly_snapshots(year_month);
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS kpi_weekly_snapshots (
        week_end_date DATE PRIMARY KEY,
        year_month VARCHAR(7) NOT NULL,
        target_rate NUMERIC(6,2) NOT NULL,
        weekly_target_rate NUMERIC(6,2) NOT NULL,
        achievement_rate NUMERIC(8,2) NOT NULL,
        remaining_count INTEGER NOT NULL,
        actual_rate NUMERIC(6,2) NOT NULL,
        target_count INTEGER NOT NULL,
        extension_count INTEGER NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_kpi_weekly_snapshots_year_month
        ON kpi_weekly_snapshots(year_month, week_end_date);
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS kpi_current_snapshot (
        singleton_id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton_id = TRUE),
        year_month VARCHAR(7) NOT NULL,
        month_label VARCHAR(20) NOT NULL,
        snapshot_data JSONB NOT NULL,
        tutor_data JSONB NOT NULL DEFAULT '[]'::jsonb,
        calculated_at TIMESTAMP WITH TIME ZONE NOT NULL
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS kpi_settings (
        singleton_id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton_id = TRUE),
        target_rate NUMERIC(6,2) NOT NULL CHECK (target_rate >= 0 AND target_rate <= 100),
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await pool.query(`
      INSERT INTO kpi_settings (singleton_id, target_rate)
      VALUES (TRUE, $1)
      ON CONFLICT (singleton_id) DO NOTHING;
    `, [getDefaultKpiTargetRate()]);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS forced_withdrawals (
        id SERIAL PRIMARY KEY,
        student_id VARCHAR(50) UNIQUE NOT NULL,
        student_name VARCHAR(100) NOT NULL,
        lesson_start_date DATE NOT NULL,
        forced_withdrawal_date DATE NOT NULL,
        withdrawal_reason VARCHAR(50) NOT NULL,
        months_elapsed INTEGER NOT NULL CHECK (months_elapsed >= 1),
        discord_notification_sent BOOLEAN NOT NULL DEFAULT false,
        discord_notification_sent_at TIMESTAMP,
        student_discord_notification_sent BOOLEAN NOT NULL DEFAULT false,
        student_discord_notification_sent_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_forced_withdrawals_date
        ON forced_withdrawals(forced_withdrawal_date DESC);
      ALTER TABLE forced_withdrawals
        ADD COLUMN IF NOT EXISTS student_discord_notification_sent BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS student_discord_notification_sent_at TIMESTAMP;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS suspension_payment_sync_state (
        id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        initialized BOOLEAN NOT NULL DEFAULT false,
        initialized_at TIMESTAMP,
        last_sync_at TIMESTAMP,
        last_error TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO suspension_payment_sync_state (id)
      VALUES (1)
      ON CONFLICT (id) DO NOTHING;

      CREATE TABLE IF NOT EXISTS suspension_payment_syncs (
        source_key VARCHAR(64) PRIMARY KEY,
        source_row_number INTEGER NOT NULL,
        submitted_at VARCHAR(50),
        student_id VARCHAR(50),
        student_name VARCHAR(100),
        suspension_start_date VARCHAR(20),
        suspension_end_date VARCHAR(20),
        start_year_month VARCHAR(7),
        end_year_month VARCHAR(7),
        notion_url TEXT,
        sync_status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (sync_status IN ('baseline', 'pending', 'completed', 'failed', 'invalid')),
        target_row_number INTEGER,
        target_range VARCHAR(100),
        payment_status_completed_at TIMESTAMP,
        discord_notification_status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (discord_notification_status IN ('pending', 'sent', 'skipped')),
        discord_notification_sent_at TIMESTAMP,
        discord_thread_id VARCHAR(30),
        discord_message_id VARCHAR(30),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        completed_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_suspension_payment_syncs_status
        ON suspension_payment_syncs(sync_status, source_row_number);
      ALTER TABLE suspension_payment_syncs
        ADD COLUMN IF NOT EXISTS student_name VARCHAR(100),
        ADD COLUMN IF NOT EXISTS notion_url TEXT,
        ADD COLUMN IF NOT EXISTS payment_status_completed_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS discord_notification_status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (discord_notification_status IN ('pending', 'sent', 'skipped')),
        ADD COLUMN IF NOT EXISTS discord_notification_sent_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS discord_thread_id VARCHAR(30),
        ADD COLUMN IF NOT EXISTS discord_message_id VARCHAR(30);
      UPDATE suspension_payment_syncs
         SET payment_status_completed_at = COALESCE(payment_status_completed_at, completed_at),
             discord_notification_status = 'skipped',
             updated_at = CURRENT_TIMESTAMP
       WHERE sync_status IN ('baseline', 'completed')
         AND discord_notification_status = 'pending';
      CREATE INDEX IF NOT EXISTS idx_suspension_payment_discord_status
        ON suspension_payment_syncs(discord_notification_status, source_row_number);
    `);

    console.log('✅ Database tables initialized and migrated');
  } catch (error) {
    console.error('❌ Database initialization error:', error);
  }
}

// Start server
app.listen(PORT, async () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`🌍 Environment: ${process.env.NODE_ENV}`);
  
  // データベース初期化
  await initDatabase();
  try {
    const repair = await quarantineEmptyOrphans(pool);
    console.log('[Data integrity] Empty orphan repair', repair);
  } catch {
    console.error('[Data integrity] Empty orphan repair stopped; inspect database before retrying');
  }
  
  // バックグラウンドでデータをプリロード（起動時に即座に取得）
  console.log('📊 Starting data preload...');
  await initializeDataPreload();

  // 審査結果は起動時に一度同期し、以降はページ表示と切り離して30分ごとに更新
  await initializeAutomaticExaminationResultSync();

  // 休会申請も起動時に確認し、以降は30分ごとに新規レコードだけを反映
  await initializeSuspensionPaymentSync();

  // 当月の暫定KPIを起動時に生成し、APIは以降DBだけを読む
  await initializeCurrentKPISnapshot();

  // 前月の確定KPIが未保存なら起動時に補完（定刻停止・デプロイ中断にも対応）
  await initializeMonthlyKPISnapshot();
  
  // 定期更新スケジュールを設定
  scheduleDailyUpdate(); // 毎日 AM 2:00 JST
  scheduleAutomaticExaminationResultSync(); // 毎時00分・30分
  scheduleSuspensionPaymentSync(); // 毎時00分・30分
  scheduleSuspensionEndNotifications(); // 毎月15日 AM 9:00 JST
  scheduleMonthlyStudentListNotifications(); // 毎月1日 AM 9:00 JST
  scheduleIncompleteListNotifications(); // 毎月20日 AM 9:00 JST
  scheduleMonthlyKPIExport(); // 毎月末日 PM 11:00 JST
  scheduleMonthlyKPISnapshot(); // 毎月1日 AM 2:00 JST（前月分スナップショット自動保存）
  scheduleWeeklyKPISnapshot(); // 毎週日曜 PM 11:55 JST
  scheduleCurrentKPISnapshot(); // 毎時05分・35分（30分ごと）
  console.log('✅ Server initialization completed');
});

export default app;
