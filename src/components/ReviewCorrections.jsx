import { useEffect, useState } from 'react'
import { ENTRY_PLAN_EXAMINATION_RESULTS } from '../../shared/entryPlanExamination.js'

const endpoint = '/api/tutor-portal/corrections'
const notifiable = ['延長', '退会', '永久会員', ...ENTRY_PLAN_EXAMINATION_RESULTS]

function Decision({ item, onDecided }) {
  const { before_report: before, request_body: request } = item
  const after = { ...before, ...request.changes }
  const resultChanged = before.examination_result !== after.examination_result
  const [reason, setReason] = useState('')
  const [notify, setNotify] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function decide(status) {
    const approved = status === 'approved'
    const action = approved ? '承認して審査結果を更新' : '却下'
    if (!window.confirm(`${before.student_id} 第${before.cycle}回の訂正を${action}しますか？`)) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch(`${endpoint}/${item.request_id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, reason, send_discord_notification: approved && notify }),
      })
      const data = await res.json()
      if (!res.ok || !data.success) {
        setError(data.error || '処理できませんでした。再読み込みしてください。')
        return
      }
      onDecided(item.request_id, approved ? '承認しました。' : '却下しました。')
    } catch {
      setError('処理結果を確認できません。一覧を再読み込みしてください。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <article className="border-t border-gray-300 bg-white p-5 space-y-4 text-sm">
      <h3 className="font-bold text-base">{before.student_id}　 第{before.cycle}回　 {before.lesson_date} {before.lesson_time}</h3>
      <p className="text-gray-700 break-words">{item.plan}　 申請者　{request.requested_by}</p>
      <p className="whitespace-pre-wrap break-words"><strong>申請理由　</strong>{request.reason}</p>
      <table className="w-full table-fixed text-left">
        <thead><tr className="border-b text-gray-600"><th className="w-16">項目</th><th className="p-2">現在</th><th className="p-2 bg-indigo-50">承認後</th></tr></thead>
        <tbody>
          {[['結果', 'examination_result'], ['備考', 'notes']].map(([label, key]) => (
            <tr key={key} className="border-b align-top whitespace-pre-wrap break-words">
              <th scope="row" className="py-2">{label}</th>
              <td className="p-2">{before[key] || 'なし'}</td>
              <td className={`p-2 bg-indigo-50 ${before[key] !== after[key] ? 'font-bold' : ''}`}>{after[key] || 'なし'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {resultChanged && <p className="text-amber-900">転記済みの売上は自動で修正されません。金額が変わる場合は、承認後に管理者が売上予測シートを手動で修正してください。</p>}
      {resultChanged && notifiable.includes(after.examination_result) && (
        <label className="flex gap-2 items-center">
          <input type="checkbox" checked={notify} onChange={event => setNotify(event.target.checked)} />
          承認時に管理者へDiscord通知を送る（送信済みなら再送しません）
        </label>
      )}
      <label className="block">判断の理由（必須）
        <textarea className="block w-full mt-1 p-2 border border-gray-400 rounded" maxLength={4000}
          rows={2} value={reason} onChange={event => setReason(event.target.value)} />
      </label>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <fieldset disabled={saving || !reason.trim()} className="flex flex-wrap gap-3 justify-end disabled:opacity-50">
        <button type="button" className="border rounded px-4 py-2 border-gray-500" onClick={() => decide('rejected')}>却下する</button>
        <button type="button" className="bg-indigo-700 text-white rounded px-4 py-2" onClick={() => decide('approved')}>承認して更新</button>
      </fieldset>
    </article>
  )
}

export default function ReviewCorrections() {
  const [items, setItems] = useState(null)
  const [message, setMessage] = useState('')
  const [limited, setLimited] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setItems(null)
    setLimited(false)
    setMessage('')
    fetch(endpoint, { signal: controller.signal }).then(async res => {
      const data = await res.json()
      if (!res.ok || !Array.isArray(data.data)) throw new Error()
      if (!controller.signal.aborted) {
        setItems(data.data)
        setLimited(data.data.length === 100)
      }
    }).catch(() => {
      if (!controller.signal.aborted) setMessage('訂正申請を取得できません。一覧を再読み込みしてください。')
    })
    return () => controller.abort()
  }, [revision])
  function onDecided(id, status) {
    setItems(rows => rows?.filter(item => item.request_id !== id))
    setMessage(status)
  }
  return (
    <section className="max-w-4xl mx-auto">
      <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
        <h2 className="text-xl font-bold">審査結果の訂正申請</h2>
        <button type="button" className="text-indigo-700 underline" onClick={() => setRevision(v => v + 1)}>一覧を再読み込み</button>
      </div>
      <p role="status" className="mb-4">{message || (!items && '読み込み中…')}</p>
      {!limited && items?.length === 0 && <p>承認待ちの申請はありません。</p>}
      {items?.map(item => <Decision key={item.request_id} item={item} onDecided={onDecided} />)}
      {limited && <p>古い申請から100件ずつ取得しています。処理後に再読み込みしてください。</p>}
    </section>
  )
}
