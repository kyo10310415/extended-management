# WannaV 延長管理システム

生徒の延長審査管理を効率化するWebアプリケーション

## ビルド依存のセキュリティ更新

lockfileの`@babel/core`を7.29.7へ更新しています。CVE-2026-49356の修正版は7.29.6です。ビルドは管理されたソースだけを入力し、外部から渡されたJavaScript/CSSを変換しないでください。実行時の認証・画面・環境変数の変更はありません。

Tailwind CSS 3経由の`postcss-selector-parser`は、lockfileで修正バックポート済み6.1.5です。[上流PR #346](https://github.com/postcss/postcss-selector-parser/pull/346)の保守者はCVE-2026-104844修正の6系への取込み・6.1.5公開と、アドバイザリ範囲の更新手続きを説明しています。導入コードのSetによる修正と合成セレクターの処理も確認しました。npm auditは現時点でMedium 3件を報告し続けますが、本件は修正実装確認済み・アドバイザリ反映待ちとして管理します。警告を消すための強制overrideやTailwindのメジャー更新は不要です。現在の参照はリポジトリ内CSSのビルドで、本番Expressは生成済み`dist`を配信します。

## Google Sheets SDKの更新検証

Google API SDKは`googleapis@150.0.1`に固定しています。認証設定・シート構造・業務ジョブの設定変更は不要です。`npm test`には、実際のSheetsサービス処理から生成される読取り・書込みリクエスト（休会反映の`USER_ENTERED`、月次レポートの`RAW`と既存`resource`形式）を検証するテストを含みます。テストはHTTP adapterを模擬し、合成データだけを使用するため、Google・DB・Discordへ接続しません。実Google認証と本番シートへの書込みはこのテストの検証範囲外です。

## 🎯 機能

### ダッシュボード
- 総生徒数、ヒアリング対象数、延長審査対象数の統計表示
- 延長審査1〜6回目ごとに、審査対象に対する延長率と結果お伝え済みに対する延長率を表示

### ヒアリング一覧（4ヶ月目）
- レッスン開始月から4ヶ月目の生徒を自動表示
- エントリープランの生徒は対象外
- 延長確度、ヒアリング状況を手動入力・管理

### 延長審査一覧（5ヶ月目・11ヶ月目）
- レッスン開始月から5ヶ月目・11ヶ月目の生徒を自動表示
- エントリープランの生徒は対象外
- 延長確度、審査結果、備考を手動入力・管理

### EP延長審査（5ヶ月目・以降6ヶ月ごと）
- 契約プランが「エントリープラン」の生徒だけを表示
- 休会期間を除く継続月数が5ヶ月目・11ヶ月目・以降6ヶ月ごとの生徒を自動表示
- 初回のEPフォーム同期で既存行を記録し、以降に追加された回答だけを学籍番号・回答月で照合する
- I列の「スタンダード（EP専用）」「プレミアム（EP専用）」「EP継続」をそれぞれ「スタンダード」「プレミアム」「EP継続」として自動入力し、月額22,000円・55,000円・5,980円を売上予測シートへ6か月分追記する
- I列が「正規退会」の場合は「退会」として自動入力し、通常の退会用Discordチャンネルへ通知する。売上予測シートへの追記は行わない。
- 上記の継続3項目は手動でも選択できる。手動固定済みのEP審査結果は自動で上書きしない。過去の「延長」「アップセル」は閲覧可能
- 売上予測の追記後に統括チェックを「未確認」にし、「確認済」への手動変更後に生徒様へDiscord通知
- 管理者向けDiscord通知には審査結果（スタンダード・プレミアム・EP継続）を表示する。フォーム反映時は自動、手動保存時は確認画面で「送信」を選んだ場合に送信する

### Pro延長審査（17ヶ月目）
- 休会期間を除く継続月数が17ヶ月目の生徒を自動表示
- エントリープランの生徒は対象外

### 生徒情報マスタ
- Notionから取得した全生徒情報を一覧表示
- 担任Tutor、名前・学籍番号でフィルタリング可能
- 経過月数を自動計算して表示

### Tutor別KPI
- 今月のリアルタイムデータと保存済み月次スナップショットを表示
- 累計は開始月・終了月を指定して再集計でき、同じ期間をCSVへ出力可能

## 📊 データソース

1. **Notion API**: 生徒基本情報（名前、学籍番号、Tutor、プラン、レッスン開始月、ステータス）
2. **Google Spreadsheet**: 延長フォームの最終更新月（学籍番号で照合）
3. **PostgreSQL**: 手動入力データ（延長確度、ヒアリング、審査結果、備考）

## 認証と運用時の設定

業務画面・業務APIはWannaV DashboardのSSOが必須です。admin/leaderは従来の管理画面、crewは管理者が明示登録した担任Tutorの担当生徒専用画面を利用します。crewには全体一覧・KPI・同期・管理操作を許可しません。

- `JWT_SECRET`: Dashboardと一致する32文字以上のランダムな共有鍵。未設定・短い鍵・既定の例示値では起動を拒否します。鍵の値はログへ出力しないでください。
- `APP_ORIGIN`: このアプリの正規の公開origin（例 `https://extension.example.com`）。パス・query・fragmentは付けません。公開URLの`scheme/hostname/port`がDashboardのSSO発行時`targetUrl`と一致する必要があります。本番ではHTTPS必須です。
- `DASHBOARD_URL`: ログイン案内先。既定は既存のWannaV Dashboardです。

SSOの署名（HS256）・期限・種別・本人情報・役割・送信先originを検証します。既存の `?auth_token=...` によるSSO着地はHTMLのGETだけで受け付け、HttpOnly / SameSite=Lax Cookieへ保存後にURLからトークンを除きます。業務APIのqueryにトークンを付けても認証されません。APIの認証失敗は401、権限不足は403のJSONとなり、画面は再ログインまたはアクセス拒否表示へ切り替わります。

更新系APIはCookieに加え、`Origin`が`APP_ORIGIN`と一致し`X-WannaV-Request: 1`があることを要求します。画面の共通fetch処理がこのヘッダーを付けます。外部HTTPジョブで匿名APIを呼ぶ運用は利用できません。既存の定期同期・通知は同一プロセスからサービス関数を直接呼ぶため、この変更による認証除外は不要です。GET/HEAD `/api/health` とビルド済みassetsだけは匿名アクセス可能です。

本番への適用前に、上記の設定、Dashboardの対象URL、`admin`/`leader`の正規SSO、Cookie期限切れ、更新系APIと自動ジョブの動作を隔離環境で確認してください。Vite開発サーバーだけではHTMLのSSO着地を処理しないため、SSO確認は`npm run build`後のバックエンド配信と同一originで行います。

監査・依存導入のみの場合は `npm ci --ignore-scripts` を使用してください。依存導入時のpostinstall DBマイグレーションは撤去しました。スキーマ変更が必要な配備では、接続先・移行差分・バックアップを確認した管理者が`npm run migrate`を明示実行してください。今回の認証修正にDB変更やデータ移行はありません。

## 🛠️ 技術スタック

### フロントエンド
- React 18
- TailwindCSS
- Vite

### バックエンド
- Node.js + Express
- Notion API SDK
- Google Sheets API
- PostgreSQL

## 🚀 セットアップ

### 1. 環境変数の設定

`.env`ファイルを作成し、以下を設定:

```env
# Server Configuration
PORT=3000
NODE_ENV=development

# Notion API
NOTION_API_KEY=secret_xxxxxxxxxxxxxxxxxxxxx
NOTION_DATABASE_ID=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

# Google Sheets API
GOOGLE_SHEETS_ID=1m7P2nsX-M9BGP2RHIj3CjAZiDPs2K9gu1Y_md7xiazQ
GOOGLE_API_KEY=your_google_api_key_here

# 延長審査のDiscord通知
EXAMINATION_DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/your-extension-webhook
NON_EXTENSION_EXAMINATION_DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/your-withdrawal-webhook

# PostgreSQL Database
DATABASE_URL=postgresql://user:password@host:5432/database

# KPI API / weekly snapshot
KPI_SNAPSHOT_READ_TOKEN=generate-a-long-random-secret
KPI_TARGET_RATE=80 # 初回DB作成時の目標延長率。以降はダッシュボードの変更値をDBへ保存
WEEKLY_KPI_COMPLETION_DAY=20
```

### 2. Notion API設定

#### Integration作成
1. https://www.notion.so/my-integrations にアクセス
2. 「New integration」をクリック
3. Name: `WannaV延長管理`を入力
4. Capabilities: 「Read content」にチェック
5. 「Submit」をクリック
6. APIキー（`secret_xxxxx...`）をコピー

#### データベースへのアクセス許可
1. Notionで生徒名簿データベースを開く
2. 右上「…」→「Connect to」→ `WannaV延長管理`を選択

#### Database ID取得
1. データベースのURLを開く: `https://www.notion.so/{workspace}/{database_id}?v={view_id}`
2. `database_id`の部分（32文字）をコピー

### 3. Google Sheets API設定

1. Google Cloud Consoleで新しいプロジェクトを作成
2. Google Sheets APIを有効化
3. 認証情報でAPIキーを作成
4. APIキーを`.env`の`GOOGLE_API_KEY`に設定

### 4. 依存関係のインストール

```bash
npm install
```

### 5. 開発サーバーの起動

```bash
# フロントエンドとバックエンドを同時起動
npm run dev
```

- フロントエンド: http://localhost:5173
- バックエンドAPI: http://localhost:3000

## 📦 Renderへのデプロイ

### 1. GitHubリポジトリにプッシュ

```bash
git add .
git commit -m "Initial commit"
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

### 2. Renderでデータベース作成

1. Renderダッシュボードで「New +」→「PostgreSQL」
2. データベース名を入力（例: `wannav-extension-db`）
3. Freeプラン または Starterプラン（$7/月）を選択
4. 「Create Database」をクリック
5. Internal Database URLをコピー

### 3. Renderでウェブサービス作成

1. Renderダッシュボードで「New +」→「Web Service」
2. GitHubリポジトリを接続
3. 以下を設定:
   - **Name**: `wannav-extension-manager`
   - **Environment**: `Node`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Plan**: Free または Starter（$7/月）

4. Environment Variablesを追加:
   ```
   NODE_ENV=production
   PORT=3000
   NOTION_API_KEY=your_notion_api_key
   NOTION_DATABASE_ID=your_database_id
   GOOGLE_SHEETS_ID=1m7P2nsX-M9BGP2RHIj3CjAZiDPs2K9gu1Y_md7xiazQ
   GOOGLE_API_KEY=your_google_api_key
   DATABASE_URL=your_postgresql_internal_url
   KPI_SNAPSHOT_READ_TOKEN=your_long_random_read_only_token
   KPI_TARGET_RATE=80 # 初回DB作成時の既定値
   WEEKLY_KPI_COMPLETION_DAY=20
   ```

5. 「Create Web Service」をクリック

### 4. デプロイ確認

- デプロイが完了したら、提供されたURLにアクセス
- 例: `https://wannav-extension-manager.onrender.com`

### KPI月次スナップショット読み取りAPI

`GET /api/kpi-snapshots/YYYY-MM` は読み取り専用トークンで外部から参照できます。

当月の確定前KPIは `GET /api/kpi-snapshots/current` で取得できます。暫定値は30分ごとに更新され、レスポンスの `status` は `provisional`、`isFinalized` は `false` です。

月次スナップショットの対象者・休会月数・対象外判定・Pro成約率は、ダッシュボードと同じ計算ルールを使用します。保存済みデータの計算バージョンが古い場合は、サーバー起動時に前月分を再計算して上書きします。

休会申請の支払い状況は休会月の前月列に反映します。終了日が月初の1日の場合はその日を復帰日として終了月を除きます。たとえば1月1日開始・4月1日復帰なら、前年12月から2月の3列が対象です。支払い状況の反映を確認してからDiscordに投稿します。

```http
Authorization: Bearer <KPI_SNAPSHOT_READ_TOKEN>
```

トークンは必ずRender等の環境変数へ保存し、ソースコードやGitへ登録しないでください。ブラウザ内のKPI履歴画面は従来どおりSSO Cookieで参照できます。月次スナップショットには延長審査1〜6回目の集計値と、4〜6回目で延長になった学籍番号・審査回数の `advancedExtensionRecords` が含まれます。

## 🔑 必要なNotionプロパティ

Notionデータベースに以下のプロパティが必要です:

- **名前** (Title): 生徒様名
- **学籍番号** (Text): 学籍番号
- **担任Tutor** (Select): 担当Tutor名
- **契約プラン** (Select): プラン名
- **レッスン開始月** (Date): レッスン開始月（`2024/04/01`形式）
- **ステータス** (Select): 在籍/休会など

## 📝 Google Spreadsheet構造

- **A列**: 最終更新月
- **E列**: 学籍番号

## 🗄️ データベーススキーマ

```sql
CREATE TABLE student_extensions (
  id SERIAL PRIMARY KEY,
  student_id VARCHAR(50) UNIQUE NOT NULL,
  extension_certainty VARCHAR(20),
  hearing_status BOOLEAN DEFAULT false,
  examination_result VARCHAR(50),
  notes TEXT,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

## 🎨 画面構成

1. **ダッシュボード**: 統計情報の表示
2. **ヒアリング一覧**: 4ヶ月目生徒の管理
3. **延長審査一覧**: 5ヶ月目・11ヶ月目生徒の管理
4. **EP延長審査**: エントリープランの5ヶ月目・以降6ヶ月ごとの延長審査管理
5. **Pro延長審査**: 17ヶ月目生徒の管理（エントリープランを除く）
6. **生徒情報マスタ**: 全生徒情報の一覧

## 📄 ライセンス

© 2025 WannaV 延長管理システム

### 依存導入と明示移行（SEC-039）
`postinstall`を撤去し、通常の`npm install`/`npm ci`で`run-migration.js`を呼ばないようにしました。今回の変更自体にDBスキーマ変更はなく、本番migrationを手動で実行する必要はありません。
新規環境・将来のスキーマ変更時は、管理者が対象DBとバックアップ、必要なSQL差分を確認して明示移行を行ってください。既存の`npm run migrate`には過去のデータ修復SQLも含まれるため、無条件に全件を再実行しないでください。
サーバー起動時の既存`initDatabase()`（テーブル・列の初期化/一部データ更新）と通常の自動同期は今回変更していません。これは依存導入時の副作用を除く変更であり、起動時のDB更新を全廃したものではありません。

### 依存関係の互換更新（2026-10-23）
既存manifest範囲内のlock更新でproxy-addr2.0.8、Express4.22.3、Axios1.20.0、PostCSS8.5.31、Rollup4.65.0等へ更新。認証・同期・DB・API実装は変更していません。Node22.23.4でnpm ci（ignore-scripts）、68テスト、フロントbuildが成功。production auditはCritical1/High15/Moderate11/Low1からCritical0/High6/Moderate7/Low1です。残るHighはTailwind等のビルド依存とVite、ModerateはGoogle関連等を含み、解消済みとは判定していません。サーバーはビルド済みdistをExpressで配信し、Viteサーバーは開発用です。実DB・同期・通知・Google通信はテストで実行していません。
proxy-addrの公式影響条件は特定のIPv6 trust subnet誤設定で、確認したアプリコードにtrust proxy設定はありません。依存警告と攻撃成立は区別します。
https://github.com/advisories/GHSA-jqcg-44mw-7w3h
https://github.com/advisories/GHSA-mw96-cpmx-2vgc

### crewの担当生徒アクセス（2026-10-25）
1. 共通ダッシュボードを更新後、管理者がユーザー管理のcrew行にある「担任Tutor対応名」へNotionの単一の担任Tutor名を完全一致で登録します。ログイン名からは推測しません。
2. この更新後に管理者の既存データ更新または定期同期を1回成功させ、最新取得集合のsnapshotを作ります。crewの閲覧で全体同期は実行しません。snapshot不在・48時間超過・取得不能時はcrewを拒否します。最新取得集合から消えた生徒は、古いキャッシュ行が残っていても許可しません。既存の共有キャッシュを削除する変更ではありません。
3. crewは共通ダッシュボードから延長管理を開き直します。SSOに署名されたtutorNameと同期済み担当データの完全一致で、一覧・個別取得・更新を限定します。対応名の変更/解除後も既発行SSOは最大1時間有効です。担当変更は次の正常同期後に反映されます。
4. crewはヒアリング状況・延長確度・備考・審査結果を更新できます。審査結果変更は保存値から判定し既存の対象生徒限定の売上転記/通知へつなぎます。役員確認の変更、全体API、CSV/シート出力、全体通知、設定/診断は拒否。担当外ID・未対応名・未知APIは既定拒否です。
検証はfixtureのDB/HTTPだけで行い、実生徒更新・審査・通知・売上転記をテストとして実行しません。

### crewの利用権限（2026-10-25変更）

crewは担当者登録・担当者Notion同期・初回承認なしで全生徒を閲覧できます。専用画面から更新できるのはヒアリング状況・延長確度・備考のみで、審査結果は閲覧のみです。保存は既存のhearing専用APIを使用し、審査結果の変更・通知・売上転記・役員確認・管理用APIはサーバー側でも許可しません。

全生徒は正常同期した最新のキャッシュ集合から返し、48時間を超えた情報や集合にない生徒へのアクセスを拒否します。これは通常の生徒データ同期で維持され、crew個別の設定は不要です。admin/leaderの既存操作は維持します。旧担当者限定の説明より本節を優先します。

### crewの共通UI

crewもadmin/leaderと同じヘッダー・タブ・一覧・検索・KPI表示を使います。審査結果と統括チェックは閲覧のみで、保存はヒアリング状況・延長確度・備考の3項目に限定します。強制退会申請はcrewにも許可し、既存の入力検証・重複防止・Discord通知を適用します。管理用の同期・出力・Pro設定・KPI保存はcrewに許可しません。更新ボタンはcrewでは現在の読取りデータを再表示し、手動同期やキャッシュ削除は行いません。画面用のGET、検証済みbulk読取りPOST、強制退会申請以外のAPI制限は維持します。

### 2026-10-25 ビルド/開発依存の更新

Vite5系に当該警告の修正版がないため、互換検証のうえVite6.4.5（exact）へ更新しました。plugin-reactは既存4系、shell-quote等の推移依存は互換patchで更新。アプリ画面・認証・API・DBの変更なし。

Node22.23.4でclean install(ignore-scripts)、86テスト、Vite6のproduction build成功。架空データのブラウザーで共通タブ・一覧・crewの審査結果/統括チェック編集禁止を確認。全依存auditはCritical1/High4からCritical/High0、Moderate7/Low1残存。実業務データ更新なし。Vite6はNode18/20/22系など、採用版のengineに合うNodeを利用してください。

## DB接続のTLS方針（2026-10-26）

主DB・キャッシュ・保守migration・外部DBのPRO参照・管理用接続診断の5接続箇所を`server/utils/databaseConfig.js`へ集約しました。Render上（RENDER=true）の短いdpg内部ホストだけ自己署名TLSを許容し、外部接続は証明書とホスト名を検証します。Render内部は[公式仕様](https://render.com/docs/postgresql-creating-connecting)に合わせた限定的な例外です。内部ネットワークの信頼に依存し、検証失敗から弱い接続へ自動で戻しません。

主DB・キャッシュ・保守migrationにだけ、非production・非Renderのloopback（localhost/127.0.0.1/[::1]）かつTLS指定なしの場合の平文互換を明示許可します。既存の外部DB2経路はローカルでもTLSを維持します。URLのssl*による検証上書き・hostクエリ・グローバル検証無効化は拒否し、CA/mTLSのファイル設定は保持します。PGSSLMODEやURLにTLS指定があれば平文互換は使いません。

SQL・プール数/タイムアウト・認可・UI・審査処理は変更しません。DB URL未設定を許していたテスト2ファイルは合成URLを明示してプールを模擬し、実DBへ接続しません。実DB/TLSハンドシェイク・認証後DB業務は今回未試験で、保守migrationや外部診断も本番実行しません。既存ログ出力と過去ログは別途確認が必要です。
# 延長審査履歴のCSV出力

延長審査一覧・Pro延長審査・Pro審査（4回目～）の「過去の審査結果をCSV出力」から、開始月・終了月を指定して3一覧をまとめてダウンロードできます。管理者・リーダーが利用できます。EP専用審査は含みません。

生徒名・学籍番号に続き、年月ごとに「審査回・延長確度・審査結果」を出力します。退会済みも含め、未入力は空欄にします。同月に複数審査があれば審査回を併記します。CSVはExcel向けUTF-8 BOM付きです。

値は審査回ごとの保存済み最新値で、当時の月末確定値ではありません。対象月は既存一覧と同じ開始月・休会期間・中央管理のPRO開始月による計算です。現在の生徒情報・契約プランを使うため、後日の変更や削除、開始月未設定などによって当時の一覧を完全には再現できません。休会履歴・PRO開始月の取得エラー時は出力を中止します。期間は2000年以降、当月を除く過去月で最大240ヶ月です。

API: `GET /api/examination-history/export.csv?from=2026-09&to=2026-10`（既存SSO認証が必要、参照のみ）。環境変数・DBスキーマの追加はありません。
# 今月の審査・ヒアリング対象者API

`GET /api/monthly-targets/current` は専用の `Authorization: Bearer` トークンで参照できます。`EXTENSION_TARGETS_READ_TOKEN` に32文字以上のランダムな秘密値を設定し、中央管理にも同じ値を設定します。既存JWTやKPIトークンは流用しません。応答は日本時間の当月と、対象者の学籍番号・ヒアリング回・審査回のみです。完了状況では対象から除外しません。通常・PRO・EP専用の既存一覧と同じ月数基準（休会調整、PRO開始月）を用い、PRO4～10回目も含みます。対象情報は60秒キャッシュし、取得中の要求を共有します。データ取得失敗時は503を返します。APIの専用トークン認証はこのGET/HEADパスだけに適用し、他のSSO認証には影響しません。
# 中央管理向けPRO割り振り対象

`GET /api/monthly-targets/pro-assignments` は既存の専用 `EXTENSION_TARGETS_READ_TOKEN` で利用します。前月のPro延長審査一覧と同じ条件（アクティブ・EP以外・休会調整後17ヶ月目）で3回目の結果が「延長」の生徒、および永久会員ページと同じ表示条件で `pro_plan_data.pro_plan_start_month` が翌月の生徒を返します。後者に追加の確定ステータス条件はありません。月判定は日本時間です。学籍番号で重複を除去し、中央管理での表示補完用に名前・担当Tutor・契約プラン・開始月・Notionリンクも返します。取得エラーは503とし、不完全な空一覧には置き換えません。中央管理のPRO割り振りタブより先に反映してください。

## Tutorポータルの延長審査連携

本番では `TUTOR_PORTAL_ENABLED=true` を維持し、延長管理のRender環境変数 `TUTOR_PORTAL_FORM_MODE` で新規審査の受付先を切り替えます。`true` で旧フォームの自動取込（起動時・毎時00分と30分）を再開し、ポータルの審査案内と新規受付を停止します。`false` または未設定でポータル受付に戻ります。保存して再配備後、開いているポータルを更新してください。履歴・訂正・確定済み通知と転記は維持します。フォーム自体の設定は変更しません。切替前は送信待ち・取込済み行と最終回答を照合し、ポータル再開前には回次別の審査教材を公開してください。

初期状態では無効です。`TUTOR_PORTAL_ENABLED=true` の場合だけ専用APIと訂正画面を有効にし、旧フォームの審査結果取り込み・提出確認と既存画面からの審査結果の直接変更を停止します。ヒアリング、統括確認、処理待ちの通知と転記は継続します。

### 切り替え手順

1. Node.js 26.13.1 以上の26系で `npm ci`、`npm test`、`npm run build` を実行します。新規テストは開発専用の PGlite を使い、実DBや外部サービスへ書き込みません。
2. 隔離した検証環境から始めます。延長管理DBに既存の `student_extensions` があることを確認し、承認を得てから `migrations/014_tutor_portal_reviews.sql` を単独で適用します。受付・訂正履歴用テーブルを追加します。既存の結果は移行しません。このSQLは自動適用されません。
3. ポータルと延長管理のサーバーに、他の用途と共有しない32文字以上のランダムな `EXTENSION_API_TOKEN` を設定します。ブラウザーやビルド成果物に含めません。既存のNotion名簿同期、休会・レッスン予約シート、PRO開始月、通知・転記の設定も検証します。
4. 本番移行時は旧フォームの受付停止と最後の回答の反映を確認してから、旧プロセスを停止し、連携を有効にします。Googleフォーム本体の設定変更や回答削除は行いません。トークンが不正、または新規テーブルを参照できない場合は起動を中止します。
5. 切り戻す場合はポータルからの送信を止め、未処理の申請・転記・通知と旧回答を照合します。既存フォーム同期では「未払い」「音信不通」が上書きされる場合があります。重複や競合を解消してからフラグを解除して再起動します。反映済みの結果と監査記録は残ります。

### サーバー間API

`/internal/tutor-portal` 以下で専用の `Authorization: Bearer` 認証を使用します。通信はHTTPSのサーバー間に限定し、ポータル側でログイン、担当生徒・代講の閲覧権限、予約と提出者の関係を毎回確認してください。

| 操作 | 内容 |
| --- | --- |
| `GET /targets` | 日本時間の当月の `month` と `data`。既存月次一覧と同じ学籍番号・ヒアリング回・審査回に加え、先頭予約の `firstLessonDate`、`firstLessonTime`、回次ごとの `results` を返します。時刻がない場合は日付まで照合し、ポータルで最初の予約を特定します。 |
| `GET /history/:studentId` | 当月対象外も含め、1〜10回の入力済みの最新結果を回次順で返します。移行前の実施日時・報告IDは不明のため null とし、既存の管理用備考は返しません。 |
| `POST /reviews` | `report_id`・`reservation_id` はUUID、`calendar_event_id`、`student_id`、`lesson_date`（YYYY-MM-DD）、`lesson_time`（HH:mm）、`cycle`（1〜10）、`examination_result`、`send_discord_notification`（真偽値）、`tutor_id`、`confirmed_by`（社内メール）、`confirmed_at`（タイムゾーン付きISO日時）。`notes` は任意。 |
| `POST /corrections` | `request_id`（UUID）、`report_id`、`requested_by`（提出者の社内メール）、`reason`、`changes`（結果・備考のみ）。申請時点では結果を変更しません。 |
| `GET /reports/:reportId` | 訂正反映後の `report` と最新の `correction_status`（pending、approved、rejected または null）。 |

同じID・同じ内容の再送は成功扱いです。登録済みの回次、予約重複、対象日や内容の競合は409を返し、上書きしません。入力不備は400、認証不備は401、権限不足は403、依存先障害は503です。通信障害時も同じIDと内容で再送してください。

### 確定・訂正・通知

提出時に審査結果を即時反映します。既存のプラン別の選択肢と転記金額を使用し、管理者Discord通知は対象の結果で送信を選択した場合だけ依頼します。契約延長の生徒通知は既存の売上転記・統括確認後に送信します。外部処理はDB確定後に実行し、未完了分は既存の定期処理で再試行します。

延長管理の `admin` は「審査結果の訂正申請」で新旧の内容を確認し、理由を添えて承認・却下できます。申請者、判断者、理由、日時、変更前後の報告を記録します。

**売上転記後に審査結果を訂正する場合は、管理者が売上予測シートの該当箇所を手動で修正します。** 転記済みの記録を自動で上書きしたり、送信済みの通知を再送したりしません。退会など延長対象外に訂正した場合は、転記済みであっても新たな契約延長の生徒通知を止めます。
