import { createRoot } from 'react-dom/client'
import './theme.css'
import Recorder from './Recorder'

createRoot(document.getElementById('root')!).render(
  <Recorder
    standalone
    offline
    projectKey="offline"
    project={{ name: 'Local files', tracks: [] }}
    onClose={() => {}}
    onSaved={() => {}}
  />,
)
