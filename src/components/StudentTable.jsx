import { useIsCrew, useTutorPortal, useReviewFormMode } from '../session'
import { useState, useMemo, useCallback } from 'react'
import { isExaminationOverdue } from '../utils/examinationStatus'
import { ENTRY_PLAN_EXAMINATION_RESULTS } from '../../shared/entryPlanExamination.js'

function StudentTable({
  students,
  onUpdate,
  showHearingColumn,
  showExaminationColumn,
  showStatusColumn,
  showLessonDatesColumn = false,
  entryPlan = false,
}) {
  const isCrew = useIsCrew()
  const tutorPortal = useTutorPortal()
  const reviewFormMode = useReviewFormMode()
  const [editingStudent, setEditingStudent] = useState(null)
  const [formData, setFormData] = useState({})
  const [originalExaminationResult, setOriginalExaminationResult] = useState('')
  const [originalDiscordNotificationSent, setOriginalDiscordNotificationSent] = useState(false)
  const [discordPromptStudentId, setDiscordPromptStudentId] = useState(null)
  const [sortField, setSortField] = useState('tutor') // デフォルトで担任Tutorでソート
  const [sortDirection, setSortDirection] = useState('asc')

  const handleEdit = useCallback((student) => {
    setEditingStudent(student.studentId)
    setOriginalExaminationResult(student.extensionData?.examination_result || '')
    setOriginalDiscordNotificationSent(
      student.extensionData?.discord_notification_sent === true
    )
    setFormData({
      extension_certainty: student.extensionData?.extension_certainty || '',
      hearing_status: student.extensionData?.hearing_status || false,
      examination_result: student.extensionData?.examination_result || '',
      ...(showExaminationColumn
        ? { executive_check: student.extensionData?.executive_check || '' }
        : {}),
      notes: student.extensionData?.notes || '',
    })
  }, [showExaminationColumn])

  const performSave = useCallback(async (studentId, sendDiscordNotification) => {
    const response = await onUpdate(studentId, isCrew ? {
      extension_certainty: formData.extension_certainty, hearing_status: formData.hearing_status, notes: formData.notes,
    } : {
      ...formData,
      examination_result_manually_changed:
        formData.examination_result !== originalExaminationResult,
      send_discord_notification: sendDiscordNotification,
    })

    if (response?.success === false) {
      alert(`❌ 保存に失敗しました: ${response.error || '不明なエラー'}`)
      return
    }

    if (sendDiscordNotification) {
      if (response?.notification?.success) {
        alert('✅ Discordへ送信しました')
      } else if (response?.notification?.queued) {
        alert('⚠️ Discord送信に失敗したため、次回の自動同期で再試行します')
      } else {
        alert('❌ Discordへの送信に失敗しました')
      }
    }

    if (response?.automation?.revenue?.completedCount > 0) {
      alert('✅ 売上予測シートに6か月分を追記し、統括チェックを「未確認」にしました')
    }
    if (response?.automation?.studentNotification?.sentCount > 0) {
      alert('✅ 生徒様へ契約延長のDiscordメッセージを送信しました')
    }
    if (response?.automation?.queued) {
      alert('⚠️ 自動化処理は送信待ちです。30分ごとの自動同期で再試行します')
    }

    setEditingStudent(null)
    setOriginalExaminationResult('')
    setOriginalDiscordNotificationSent(false)
  }, [formData, onUpdate, originalExaminationResult, isCrew])

  const handleSave = useCallback(async (studentId) => {
    if (isCrew) return performSave(studentId, false)
    const notificationResults = entryPlan
      ? [...ENTRY_PLAN_EXAMINATION_RESULTS, '退会', '永久会員']
      : ['延長', '退会', '永久会員']
    const changedToNotificationResult = notificationResults.includes(formData.examination_result)
      && originalExaminationResult !== formData.examination_result

    if (changedToNotificationResult && !originalDiscordNotificationSent) {
      setDiscordPromptStudentId(studentId)
      return
    }

    await performSave(studentId, false)
  }, [
    isCrew,
    entryPlan,
    formData.examination_result,
    originalExaminationResult,
    originalDiscordNotificationSent,
    performSave,
  ])

  const handleCancel = useCallback(() => {
    setEditingStudent(null)
    setFormData({})
    setOriginalExaminationResult('')
    setOriginalDiscordNotificationSent(false)
    setDiscordPromptStudentId(null)
  }, [])

  // ソート機能
  const handleSort = useCallback((field) => {
    setSortField(prevField => {
      if (prevField === field) {
        setSortDirection(prevDir => prevDir === 'asc' ? 'desc' : 'asc')
        return prevField
      } else {
        setSortDirection('asc')
        return field
      }
    })
  }, [])

  // ソート後の生徒リスト
  const sortedStudents = useMemo(() => {
    if (!sortField) return students

    return [...students].sort((a, b) => {
      let aValue = a[sortField] || ''
      let bValue = b[sortField] || ''

      // 文字列比較
      if (sortDirection === 'asc') {
        return aValue.localeCompare(bValue, 'ja')
      } else {
        return bValue.localeCompare(aValue, 'ja')
      }
    })
  }, [students, sortField, sortDirection])

  return (
    <>
      <div className="bg-white rounded-lg shadow overflow-hidden">
      <div className="w-full overflow-hidden">
        <table className="w-full table-fixed divide-y divide-gray-200 text-[11px] leading-tight [&_th]:px-1 [&_th]:py-1 [&_th]:text-[10px] [&_td]:px-1 [&_td]:py-1 [&_td]:text-[10px] [&_td]:whitespace-normal [&_td]:break-words [&_td]:overflow-hidden [&_select]:px-1 [&_select]:py-0.5 [&_select]:text-[10px] [&_textarea]:px-1 [&_textarea]:py-0.5 [&_textarea]:text-[10px]">
          <colgroup>
            <col className={showExaminationColumn ? 'w-[8%]' : 'w-[9%]'} />
            <col className={showExaminationColumn ? 'w-[6%]' : 'w-[7%]'} />
            <col className={showExaminationColumn ? 'w-[5%]' : 'w-[6%]'} />
            {showStatusColumn && <col className={showExaminationColumn ? 'w-[6%]' : 'w-[7%]'} />}
            <col className={showExaminationColumn ? 'w-[5%]' : 'w-[6%]'} />
            <col className={showExaminationColumn ? 'w-[4%]' : 'w-[5%]'} />
            {showLessonDatesColumn && <col className={showExaminationColumn ? 'w-[6%]' : 'w-[7%]'} />}
            <col className={showExaminationColumn ? 'w-[6%]' : 'w-[7%]'} />
            <col className={showExaminationColumn ? 'w-[6%]' : 'w-[7%]'} />
            {showHearingColumn && <col className="w-[4%]" />}
            {showExaminationColumn && <col className="w-[10%]" />}
            {showExaminationColumn && <col className="w-[8%]" />}
            <col className={showExaminationColumn ? 'w-[12%]' : 'w-[22%]'} />
            <col className="w-[5%]" />
            {showExaminationColumn && <col className="w-[8%]" />}
          </colgroup>
          <thead className="bg-gray-50">
            <tr>
              <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                学籍番号
              </th>
              <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                生徒様名
              </th>
              <th 
                className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100"
                onClick={() => handleSort('tutor')}
              >
                <div className="flex items-center">
                  担任
                  {sortField === 'tutor' && (
                    <span className="ml-1 text-xs">
                      {sortDirection === 'asc' ? '▲' : '▼'}
                    </span>
                  )}
                </div>
              </th>
              {showStatusColumn && (
                <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                  ステータス
                </th>
              )}
              <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                プラン
              </th>
              <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                開始月
              </th>
              {showLessonDatesColumn && (
                <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                  レッスン日
                </th>
              )}
              <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                継続
              </th>
              <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                確度
              </th>
              {showHearingColumn && (
                <th className="px-2 py-1 text-center text-xs font-medium text-gray-500 uppercase">
                  H
                </th>
              )}
              {showExaminationColumn && (
                <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                  審査
                </th>
              )}
              {showExaminationColumn && (
                <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 leading-tight">
                  統括<br />チェック
                </th>
              )}
              <th className="px-2 py-1 text-left text-xs font-medium text-gray-500 uppercase">
                備考
              </th>
              <th className="px-2 py-1 text-center text-xs font-medium text-gray-500 uppercase">
                操作
              </th>
              {showExaminationColumn && (
                <th className="px-2 py-1 text-center text-xs font-medium text-gray-500 leading-tight">
                  Discord<br />送信済み
                </th>
              )}
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {sortedStudents.map((student) => {
              const isEditing = editingStudent === student.studentId
              const examinationOverdue = showExaminationColumn && isExaminationOverdue({
                lessonDates: student.lessonDates,
                examinationResult: student.extensionData?.examination_result,
              })
              
              // 休会歴があるかチェック（未来の休会予定は別テキスト）
              const suspensionWarning = (() => {
                if (!student.hasSuspensionHistory) return '';

                const today = new Date();
                // 今月初日（年/月 比較用）
                const thisMonthStart = new Date(today.getFullYear(), today.getMonth(), 1);

                // suspensionRecords（配列）があれば未来開始レコードを探す
                const records = student.suspensionRecords || [];
                const futureRecord = records.find(r => {
                  if (!r.suspensionStartDate) return false;
                  try {
                    const d = new Date(r.suspensionStartDate.replace(/\//g, '-'));
                    const recordMonthStart = new Date(d.getFullYear(), d.getMonth(), 1);
                    return recordMonthStart > thisMonthStart;
                  } catch { return false; }
                });

                if (futureRecord) {
                  // 未来開始の休会 → 「〇年〇月から休会予定」
                  try {
                    const d = new Date(futureRecord.suspensionStartDate.replace(/\//g, '-'));
                    return `${d.getFullYear()}年${d.getMonth() + 1}月から休会予定`;
                  } catch {
                    return '休会予定あり';
                  }
                }

                // suspensionRecords がない場合は suspensionStartDate で判定
                if (records.length === 0 && student.suspensionStartDate) {
                  try {
                    const d = new Date(student.suspensionStartDate.replace(/\//g, '-'));
                    const recordMonthStart = new Date(d.getFullYear(), d.getMonth(), 1);
                    if (recordMonthStart > thisMonthStart) {
                      return `${d.getFullYear()}年${d.getMonth() + 1}月から休会予定`;
                    }
                  } catch { /* fall through */ }
                }

                return '⚠️ 休会歴あり。要チェック';
              })();

              return (
                <tr key={student.id} className="hover:bg-gray-50">
                  <td className="px-2 py-1 text-xs font-medium text-gray-900 break-all">
                    {student.notionUrl ? (
                      <a
                        href={student.notionUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 hover:text-blue-800 hover:underline"
                        title="Notionページを開く"
                      >
                        {student.studentId}
                      </a>
                    ) : (
                      <span>{student.studentId}</span>
                    )}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap text-xs text-gray-900">
                    {student.name}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap text-xs text-gray-500">
                    {student.tutor || '-'}
                  </td>
                  {showStatusColumn && (
                    <td className="px-2 py-1 whitespace-nowrap">
                      <span className={`px-1 py-0.5 text-[10px] leading-tight rounded-full ${
                        student.status === 'アクティブ'
                          ? 'bg-green-100 text-green-800'
                          : student.status === '正規退会'
                          ? 'bg-red-100 text-red-800'
                          : student.status === '強制退会'
                          ? 'bg-red-200 text-red-900'
                          : student.status === '無断キャンセル'
                          ? 'bg-orange-100 text-orange-800'
                          : 'bg-gray-100 text-gray-700'
                      }`}>
                        {student.status || '-'}
                      </span>
                    </td>
                  )}
                  <td className="px-2 py-1 whitespace-nowrap text-xs text-gray-500">
                    {student.plan || '-'}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap text-xs text-gray-500">
                    {student.lessonStartDate}
                  </td>
                  {showLessonDatesColumn && (
                    <td className="px-2 py-1 text-xs text-gray-700 align-top">
                      {student.lessonDates?.length > 0 ? (
                        <div className="flex flex-col gap-1">
                          {student.lessonDates.map((lessonDate, index) => (
                            <span
                              key={`${lessonDate}-${index}`}
                              className="block rounded bg-sky-50 px-1 py-0.5 text-[10px] leading-tight text-sky-800 break-words"
                            >
                              {lessonDate}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-gray-400">-</span>
                      )}
                    </td>
                  )}
                  <td className="px-2 py-1 whitespace-nowrap">
                    {student.suspensionMonths > 0 ? (
                      <div className="flex flex-col gap-0.5">
                        <span className="px-1 py-0.5 text-[11px] font-semibold rounded-full bg-green-100 text-green-800">
                          {student.adjustedMonths}ヶ月
                        </span>
                        <span className="text-[9px] leading-tight text-gray-400">
                          (実{student.monthsElapsed}ヶ月-休{student.suspensionMonths}ヶ月)
                        </span>
                      </div>
                    ) : (
                      <span className="px-1 py-0.5 text-[11px] font-semibold rounded-full bg-blue-100 text-blue-800">
                        {student.adjustedMonths || student.monthsElapsed}ヶ月
                      </span>
                    )}
                  </td>
                  
                  {/* 延長確度 */}
                  <td className="px-2 py-1 whitespace-nowrap">
                    {isEditing ? (
                      <select
                        value={formData.extension_certainty}
                        onChange={(e) => setFormData({ ...formData, extension_certainty: e.target.value })}
                        className="px-2 py-1 border border-gray-300 rounded text-xs w-full"
                      >
                        <option value="">選択</option>
                        <option value="高">高</option>
                        <option value="中">中</option>
                        <option value="低">低</option>
                        <option value="対象外">対象外</option>
                      </select>
                    ) : (
                      <span className={`px-1 py-0.5 text-[11px] leading-tight rounded-full ${
                        student.extensionData?.extension_certainty === '高'
                          ? 'bg-green-100 text-green-800'
                          : student.extensionData?.extension_certainty === '中'
                          ? 'bg-yellow-100 text-yellow-800'
                          : student.extensionData?.extension_certainty === '低'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-gray-100 text-gray-800'
                      }`}>
                        {student.extensionData?.extension_certainty || '-'}
                      </span>
                    )}
                  </td>

                  {/* ヒアリング */}
                  {showHearingColumn && (
                    <td className="px-2 py-1 whitespace-nowrap text-center">
                      {isEditing ? (
                        <input
                          type="checkbox"
                          checked={formData.hearing_status}
                          onChange={(e) => setFormData({ ...formData, hearing_status: e.target.checked })}
                          className="h-4 w-4 text-primary focus:ring-primary border-gray-300 rounded"
                        />
                      ) : (
                        <span className="text-xl">
                          {student.extensionData?.hearing_status ? '✅' : '❌'}
                        </span>
                      )}
                    </td>
                  )}

                  {/* 審査結果 */}
                  {showExaminationColumn && (
                    <td className="px-2 py-1 whitespace-nowrap">
                      {isEditing ? (
                        <select
                          disabled={isCrew || tutorPortal}
                          title={reviewFormMode ? '審査結果は既存フォームから提出してください' : tutorPortal ? '審査結果の提出と訂正申請はTutorポータルで行ってください' : undefined}
                          value={formData.examination_result}
                          onChange={(e) => setFormData({ ...formData, examination_result: e.target.value })}
                          className="px-2 py-1 border border-gray-300 rounded text-xs w-full"
                        >
                          <option value="">選択</option>
                          {entryPlan ? (
                            <>
                              {['延長', 'アップセル'].includes(formData.examination_result) && (
                                <option value={formData.examination_result} disabled>
                                  {formData.examination_result}（過去の結果）
                                </option>
                              )}
                              {ENTRY_PLAN_EXAMINATION_RESULTS.map(result => (
                                <option key={result} value={result}>{result}</option>
                              ))}
                            </>
                          ) : <option value="延長">延長</option>}
                          <option value="在籍">在籍</option>
                          <option value="退会">退会</option>
                          <option value="永久会員">永久会員</option>
                          <option value="未払い">未払い</option>
                          <option value="音信不通">音信不通</option>
                        </select>
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          <span className={`px-1 py-0.5 text-[11px] leading-tight rounded-full ${
                            (student.extensionData?.examination_result === '延長'
                              || (entryPlan && ENTRY_PLAN_EXAMINATION_RESULTS.includes(
                                student.extensionData?.examination_result
                              )))
                              ? 'bg-green-100 text-green-800'
                              : student.extensionData?.examination_result === 'アップセル'
                              ? 'bg-cyan-100 text-cyan-800'
                              : student.extensionData?.examination_result === '在籍'
                              ? 'bg-blue-100 text-blue-800'
                              : student.extensionData?.examination_result === '退会'
                              ? 'bg-red-100 text-red-800'
                              : student.extensionData?.examination_result === '永久会員'
                              ? 'bg-purple-100 text-purple-800'
                              : student.extensionData?.examination_result === '未払い'
                              ? 'bg-orange-100 text-orange-800'
                              : student.extensionData?.examination_result === '音信不通'
                              ? 'bg-gray-200 text-gray-700'
                              : 'bg-gray-100 text-gray-800'
                          }`}>
                            {student.extensionData?.examination_result || '-'}
                          </span>
                          {student.extensionData?.examination_result_manual_override && (
                            <span className="text-[9px] font-medium text-amber-700 leading-tight">
                              🔒 手動固定
                            </span>
                          )}
                          {examinationOverdue && (
                            <span className="text-[10px] font-semibold leading-tight text-red-600">
                              ⚠️ 延長審査未実施
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                  )}

                  {/* 統括チェック */}
                  {showExaminationColumn && (
                    <td className="px-2 py-1 whitespace-nowrap">
                      {isEditing ? (
                        <select
                          disabled={isCrew}
                          value={formData.executive_check || ''}
                          onChange={(e) => setFormData({ ...formData, executive_check: e.target.value })}
                          className="px-1 py-1 border border-gray-300 rounded text-[10px] w-full"
                        >
                          <option value="">空白</option>
                          <option value="未確認">未確認</option>
                          <option
                            value="確認済"
                            disabled={student.extensionData?.revenue_extension_completed !== true}
                          >
                            確認済
                          </option>
                        </select>
                      ) : (
                        <div className="flex flex-col items-start gap-0.5">
                          <span className={`px-1 py-0.5 rounded-full text-[10px] font-medium ${
                            student.extensionData?.executive_check === '確認済'
                              ? 'bg-green-100 text-green-800'
                              : student.extensionData?.executive_check === '未確認'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-gray-100 text-gray-600'
                          }`}>
                            {student.extensionData?.executive_check || '-'}
                          </span>
                          {student.extensionData?.revenue_extension_pending && (
                            <span className="text-[9px] text-blue-700">売上追記待ち</span>
                          )}
                          {student.extensionData?.student_extension_notification_pending && (
                            <span className="text-[9px] text-orange-700">生徒通知待ち</span>
                          )}
                          {student.extensionData?.student_extension_notification_sent && (
                            <span className="text-[9px] text-green-700">生徒通知済み</span>
                          )}
                        </div>
                      )}
                    </td>
                  )}

                  {/* 備考 */}
                  <td className="px-2 py-1 text-xs text-gray-500">
                    {isEditing ? (
                      <textarea
                        value={formData.notes}
                        onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                        className="px-2 py-1 border border-gray-300 rounded text-xs w-full"
                        rows="2"
                        placeholder="備考を入力..."
                      />
                    ) : (
                      <div className="space-y-1">
                        {suspensionWarning && (
                          <div className="text-orange-600 font-semibold text-xs mb-1">
                            {suspensionWarning}
                          </div>
                        )}
                        <span className="line-clamp-2 text-xs">
                          {student.extensionData?.notes || '-'}
                        </span>
                      </div>
                    )}
                  </td>

                  {/* 操作 */}
                  <td className="px-1 py-1 text-center">
                    {isEditing ? (
                      <div className="flex flex-col gap-1">
                        <button
                          onClick={() => handleSave(student.studentId)}
                          className="px-1 py-0.5 bg-green-500 text-white rounded text-[10px] hover:bg-green-600"
                        >
                          保存
                        </button>
                        <button
                          onClick={handleCancel}
                          className="px-1 py-0.5 bg-gray-500 text-white rounded text-[10px] hover:bg-gray-600"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => handleEdit(student)}
                        className="px-1 py-0.5 bg-primary text-white rounded text-[10px] hover:bg-primary/90"
                      >
                        編集
                      </button>
                    )}
                  </td>

                  {/* Discord送信済み */}
                  {showExaminationColumn && (
                    <td className="px-2 py-1 whitespace-nowrap text-center">
                      <input
                        type="checkbox"
                        checked={student.extensionData?.discord_notification_sent === true}
                        readOnly
                        disabled
                        aria-label="Discord送信済み"
                        className="h-4 w-4 accent-green-600"
                      />
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      </div>

      {discordPromptStudentId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="discord-confirm-title"
            className="w-full max-w-sm rounded-lg bg-white p-6 shadow-xl"
          >
            <h3 id="discord-confirm-title" className="text-lg font-semibold text-gray-900">
              Discordに送信しますか？
            </h3>
            <p className="mt-2 text-sm text-gray-600">
              審査結果「{formData.examination_result}」を @everyone へ通知します。
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDiscordPromptStudentId(null)}
                className="rounded bg-gray-100 px-3 py-2 text-sm text-gray-700 hover:bg-gray-200"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={async () => {
                  const studentId = discordPromptStudentId
                  setDiscordPromptStudentId(null)
                  await performSave(studentId, false)
                }}
                className="rounded bg-gray-500 px-3 py-2 text-sm text-white hover:bg-gray-600"
              >
                送信しない
              </button>
              <button
                type="button"
                onClick={async () => {
                  const studentId = discordPromptStudentId
                  setDiscordPromptStudentId(null)
                  await performSave(studentId, true)
                }}
                className="rounded bg-primary px-3 py-2 text-sm text-white hover:bg-primary/90"
              >
                送信
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export default StudentTable
