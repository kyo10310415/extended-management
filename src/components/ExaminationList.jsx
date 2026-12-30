import { useIsCrew, useTutorPortal } from '../session'
import { requestStudentUpdate } from '../utils/studentUpdate'
import { useState, useEffect, useMemo } from 'react'
import StudentTable from './StudentTable'
import ExaminationHistoryExport from './ExaminationHistoryExport'
import { ENTRY_PLAN_EXAMINATION_RESULTS } from '../../shared/entryPlanExamination.js'

function getCycleForAdjustedMonths(adjustedMonths) {
  const months = Number(adjustedMonths)
  if (!Number.isInteger(months) || months < 5 || (months - 5) % 6 !== 0) return null
  const cycle = ((months - 5) / 6) + 1
  return cycle <= 10 ? cycle : null
}

function ExaminationList({ entryPlan = false }) {
  const isCrew = useIsCrew()
  const tutorPortal = useTutorPortal()
  const [students, setStudents] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [refreshing, setRefreshing] = useState(false) // 手動更新中フラグ
  const [monthOffset, setMonthOffset] = useState(0) // -6〜0: 過去月, 1: 翌月
  
  // 検索フィルター
  const [searchFilters, setSearchFilters] = useState({
    studentId: '',
    name: '',
    tutor: '',
    extension_certainty: '',
    examination_result: '',
  })

  useEffect(() => {
    fetchExaminationStudents()
  }, [monthOffset, entryPlan])

  const fetchExaminationStudents = async () => {
    try {
      setLoading(true)
      setRefreshing(false) // 初回読み込みの場合はrefreshingをfalseに
      const endpoint = entryPlan ? 'entry-plan-examination' : 'examination'
      const response = await fetch(`/api/notion/${endpoint}?monthOffset=${monthOffset}`)
      const data = await response.json()

      if (data.success) {
        const targetStudents = data.data
          .map(student => ({
            ...student,
            cycle: Number(student.cycle) || getCycleForAdjustedMonths(student.adjustedMonths),
          }))
          .filter(student => student.cycle !== null)

        const studentIdsByCycle = targetStudents.reduce((groups, student) => {
          if (!groups[student.cycle]) groups[student.cycle] = []
          groups[student.cycle].push(student.studentId)
          return groups
        }, {})

        const extensionDataByCycle = Object.fromEntries(await Promise.all(
          Object.entries(studentIdsByCycle).map(async ([cycle, studentIds]) => {
            const bulkResponse = await fetch('/api/students/bulk', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ studentIds, cycle: Number(cycle) }),
            })
            const bulkData = await bulkResponse.json()
            if (!bulkData.success) throw new Error(bulkData.error || '延長管理データの取得に失敗しました')
            return [cycle, bulkData.data || {}]
          })
        ))

        const enrichedStudents = targetStudents.map(student => ({
          ...student,
          extensionData: extensionDataByCycle[student.cycle]?.[student.studentId] || null,
        }))

        // 延長確度が「対象外」の生徒を除外
        const filteredStudents = enrichedStudents.filter(student => 
          student.extensionData?.extension_certainty !== '対象外'
        );

        setStudents(filteredStudents)
      } else {
        setError(data.error)
      }
    } catch (err) {
      console.error('Error fetching examination students:', err)
      setError(err.message)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  // 手動更新機能（キャッシュクリア）
  const handleRefresh = async () => {
    try {
      setRefreshing(true)
      
      // キャッシュクリア
      if (!isCrew) await fetch('/api/notion/cache/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      
      // データ再取得
      await fetchExaminationStudents()
      
      // 成功アラート
      alert('✅ 最新データに更新しました！')
    } catch (err) {
      console.error('更新エラー:', err)
      alert('❌ 更新に失敗しました: ' + err.message)
      setRefreshing(false)
    }
  }

  const handleUpdate = async (studentId, updatedData) => {
    try {
      // 対象生徒のサイクル情報を取得
      const student = students.find(s => s.studentId === studentId);
      const cycle = student?.cycle || 1;
      
      console.log('📝 handleUpdate 呼び出し (延長審査)');
      console.log('  学籍番号:', studentId);
      console.log('  継続月数:', student?.monthsElapsed);
      console.log('  サイクル:', cycle);
      console.log('  更新データ:', updatedData);
      
      // 審査結果が入力された場合、フォームの送信状況を確認
      if (!tutorPortal && !isCrew && !entryPlan && updatedData.examination_result) {
        console.log('  📋 審査結果が入力されました。フォームの送信状況を確認中...');
        
        try {
          const formCheckResponse = await fetch('/api/notifications/check-examination-form', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ studentId }),
          });
          
          const formCheckData = await formCheckResponse.json();
          
          console.log('  フォーム確認結果:', formCheckData);
          
          // フォームが未送信の場合、警告を表示
          if (formCheckData.success && !formCheckData.hasSubmission) {
            alert('⚠️ 審査結果フォームが未送信です。フォームを送信してください');
          }
        } catch (formCheckError) {
          console.error('  ⚠️ フォーム確認エラー:', formCheckError);
          // フォーム確認エラーは更新処理を妨げない
        }
      }
      
      const response = await requestStudentUpdate(isCrew, studentId, { ...updatedData, cycle })

      const data = await response.json()

      console.log('  レスポンス:', data);

      if (data.success) {
        console.log('  ✅ 更新成功 - ローカル状態を更新');
        // ローカル状態を更新
        setStudents(prev =>
          prev.map(s =>
            s.studentId === studentId
              ? { ...s, extensionData: data.data }
              : s
          )
        )
      } else {
        console.error('  ❌ 更新失敗:', data.error);
      }
      return data
    } catch (err) {
      console.error('  ❌ エラー:', err)
      return { success: false, error: err.message }
    }
  }

  // フィルター済み生徒リスト（フックはトップレベルで呼ぶ必要がある）
  const filteredStudents = useMemo(() => {
    return students.filter(student => {
      // 学籍番号フィルター
      if (searchFilters.studentId && !student.studentId?.toLowerCase().includes(searchFilters.studentId.toLowerCase())) {
        return false;
      }
      
      // 生徒名フィルター
      if (searchFilters.name && !student.name?.toLowerCase().includes(searchFilters.name.toLowerCase())) {
        return false;
      }
      
      // 担当Tutorフィルター
      if (searchFilters.tutor && !student.tutor?.toLowerCase().includes(searchFilters.tutor.toLowerCase())) {
        return false;
      }
      
      // 延長確度フィルター
      if (searchFilters.extension_certainty) {
        // "空白"が選択された場合はデータが空またはnullのものを検索
        if (searchFilters.extension_certainty === '空白') {
          const value = student.extensionData?.extension_certainty;
          if (value && value !== '') {
            return false;
          }
        } else {
          // 通常の検索
          if (student.extensionData?.extension_certainty !== searchFilters.extension_certainty) {
            return false;
          }
        }
      }
      
      // 審査結果フィルター
      if (searchFilters.examination_result) {
        // "空白"が選択された場合はデータが空またはnullのものを検索
        if (searchFilters.examination_result === '空白') {
          const value = student.extensionData?.examination_result;
          if (value && value !== '') {
            return false;
          }
        } else {
          // 通常の検索
          if (student.extensionData?.examination_result !== searchFilters.examination_result) {
            return false;
          }
        }
      }
      
      return true;
    });
  }, [students, searchFilters]);

  const getMonthLabel = () => {
    if (monthOffset === 0) return '今月';
    if (monthOffset === 1) return '翌月';
    const d = new Date();
    d.setMonth(d.getMonth() + monthOffset);
    return `${d.getFullYear()}/${String(d.getMonth()+1).padStart(2,'0')}`;
  };

  if (loading && !refreshing) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
      </div>
    )
  }

  // 読み込み中オーバーレイ
  if (refreshing) {
    return (
      <>
        {/* 読み込み中オーバーレイ */}
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-8 shadow-xl flex flex-col items-center">
            <div className="animate-spin rounded-full h-16 w-16 border-b-4 border-primary mb-4"></div>
            <p className="text-lg font-semibold text-gray-800">読み込み中...</p>
            <p className="text-sm text-gray-600 mt-2">最新データを取得しています</p>
          </div>
        </div>
        {/* 既存のコンテンツ（薄く表示） */}
        <div className="opacity-50 pointer-events-none">
          <div>
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-gray-900">
                {entryPlan ? '🧾 EP延長審査' : '📋 延長審査一覧'}
              </h2>
            </div>
          </div>
        </div>
      </>
    )
  }

  if (error) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-lg p-4">
        <p className="text-red-800">エラーが発生しました: {error}</p>
      </div>
    )
  }

  return (
    <div>
      {!entryPlan && <ExaminationHistoryExport />}
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-2xl font-bold text-gray-900">
          {entryPlan
            ? '🧾 EP延長審査（5ヶ月目・以降6ヶ月ごと）'
            : '📋 延長審査一覧（5ヶ月目・11ヶ月目）'}
        </h2>
        <div className="flex items-center gap-3">
          {/* 更新ボタン */}
          <button
            onClick={handleRefresh}
            className="px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary-dark transition shadow"
          >
            🔄 最新データに更新
          </button>
          {/* 月切り替えボタン */}
          <div className="flex items-center gap-2 bg-white rounded-lg shadow px-3 py-2 flex-wrap">
            <span className="text-xs text-gray-600">対象月:</span>
            {[-6, -5, -4, -3, -2, -1, 0, 1].map(offset => {
              const label = (() => {
                if (offset === 0) return '今月';
                if (offset === 1) return '翌月';
                const d = new Date();
                d.setMonth(d.getMonth() + offset);
                return `${d.getFullYear()}/${String(d.getMonth()+1).padStart(2,'0')}`;
              })();
              return (
                <button
                  key={offset}
                  onClick={() => setMonthOffset(offset)}
                  className={`px-2 py-1 text-xs rounded transition ${
                    monthOffset === offset
                      ? 'bg-primary text-white'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <button
            onClick={fetchExaminationStudents}
            className="px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 transition"
          >
            🔄 更新
          </button>
        </div>
      </div>

      {/* 検索フィルター */}
      <div className="bg-white rounded-lg shadow p-4 mb-6">
        <h3 className="text-sm font-semibold text-gray-700 mb-3">🔍 検索フィルター（AND検索）</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-xs text-gray-600 mb-1">学籍番号</label>
            <input
              type="text"
              placeholder="例：W12345"
              value={searchFilters.studentId}
              onChange={(e) => setSearchFilters({...searchFilters, studentId: e.target.value})}
              className="w-full px-2 py-1 text-xs border border-gray-300 rounded focus:ring-1 focus:ring-primary focus:border-primary"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">生徒名</label>
            <input
              type="text"
              placeholder="例：山田"
              value={searchFilters.name}
              onChange={(e) => setSearchFilters({...searchFilters, name: e.target.value})}
              className="w-full px-2 py-1 text-xs border border-gray-300 rounded focus:ring-1 focus:ring-primary focus:border-primary"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">担当Tutor</label>
            <input
              type="text"
              placeholder="例：ごう"
              value={searchFilters.tutor}
              onChange={(e) => setSearchFilters({...searchFilters, tutor: e.target.value})}
              className="w-full px-2 py-1 text-xs border border-gray-300 rounded focus:ring-1 focus:ring-primary focus:border-primary"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">延長確度</label>
            <select
              value={searchFilters.extension_certainty}
              onChange={(e) => setSearchFilters({...searchFilters, extension_certainty: e.target.value})}
              className="w-full px-2 py-1 text-xs border border-gray-300 rounded focus:ring-1 focus:ring-primary focus:border-primary"
            >
              <option value="">すべて</option>
              <option value="高">高</option>
              <option value="中">中</option>
              <option value="低">低</option>
              <option value="対象外">対象外</option>
              <option value="空白">空白（未入力）</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">審査結果</label>
            <select
              value={searchFilters.examination_result}
              onChange={(e) => setSearchFilters({...searchFilters, examination_result: e.target.value})}
              className="w-full px-2 py-1 text-xs border border-gray-300 rounded focus:ring-1 focus:ring-primary focus:border-primary"
            >
              <option value="">すべて</option>
              <option value="延長">{entryPlan ? '延長（過去の結果）' : '延長'}</option>
              {entryPlan && <option value="アップセル">アップセル（過去の結果）</option>}
              {entryPlan && ENTRY_PLAN_EXAMINATION_RESULTS.map(result => (
                <option key={result} value={result}>{result}</option>
              ))}
              <option value="在籍">在籍</option>
              <option value="退会">退会</option>
              <option value="永久会員">永久会員</option>
              <option value="未払い">未払い</option>
              <option value="音信不通">音信不通</option>
              <option value="空白">空白（未入力）</option>
            </select>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between">
          <p className="text-xs text-gray-600">
            表示中: <span className="font-semibold text-primary">{filteredStudents.length}</span> / {students.length} 件
          </p>
          <button
            onClick={() => setSearchFilters({
              studentId: '',
              name: '',
              tutor: '',
              extension_certainty: '',
              examination_result: '',
            })}
            className="px-3 py-1 text-xs bg-gray-200 text-gray-700 rounded hover:bg-gray-300 transition"
          >
            🔄 リセット
          </button>
        </div>
      </div>

      {students.length === 0 ? (
        <div className="bg-white rounded-lg shadow p-8 text-center text-gray-500">
          現在、{entryPlan ? 'EP延長審査' : '延長審査'}対象の生徒はいません
        </div>
      ) : filteredStudents.length === 0 ? (
        <div className="bg-white rounded-lg shadow p-8 text-center text-gray-500">
          検索条件に一致する生徒はいません
        </div>
      ) : (
        <StudentTable
          students={filteredStudents}
          onUpdate={handleUpdate}
          showExaminationColumn={true}
          showStatusColumn={true}
          showLessonDatesColumn={true}
          entryPlan={entryPlan}
        />
      )}
    </div>
  )
}

export default ExaminationList
