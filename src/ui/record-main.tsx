import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { api, base, errorText, navigate } from './api'
import { Logo, Spinner } from './common'
import './theme.css'
import Recorder from './Recorder'
function RecordApp() {
  const [data, setData] = useState<{ key: string; project: { name: string } }>()
  const [error, setError] = useState('')
  useEffect(() => {
    async function load() {
      const key =
        new URLSearchParams(location.search).get('project') ||
        (await api<{ project: string }>('/api/config')).project
      setData({ key, project: await api<{ name: string }>(base(key) + '/recording-info') })
    }
    void load().catch((e) => setError(errorText(e)))
  }, [])
  if (!data)
    return (
      <div className="empty">
        <Logo />
        {error ? <p>{error}</p> : <Spinner />}
      </div>
    )
  return (
    <Recorder
      standalone
      projectKey={data.key}
      project={data.project}
      onClose={() => navigate(data.key)}
      onSaved={() => navigate(data.key)}
    />
  )
}
createRoot(document.getElementById('root')!).render(<RecordApp />)
