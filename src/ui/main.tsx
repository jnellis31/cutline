import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { type Project } from '../core/model'
import { api, base, clientConfig, rememberProject, errorText } from './api'
import { Logo, Spinner } from './common'
import Workspace from './Workspace'
import './theme.css'
import './workspace.css'
import './timeline.css'
import './panel.css'
import './edit.css'
import './responsive.css'

function App() {
  const [data, setData] = useState<{ key: string; p: Project }>()
  const [error, setError] = useState('')
  useEffect(() => {
    async function load() {
      const config = await clientConfig()
      const key = new URLSearchParams(location.search).get('project') || config.project
      const p = await api<Project>(base(key))
      setData({ key, p })
      void rememberProject(key).catch(() => {})
    }
    void load().catch((e) => setError(errorText(e)))
  }, [])
  return data ? (
    <Workspace initial={data} />
  ) : (
    <div className="splash">
      <Logo />
      {error ? (
        <>
          <div role="alert" className="alert">
            {error}
          </div>
          <a className="secondary" href="/">
            Open default project
          </a>
        </>
      ) : (
        <Spinner />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
