// Private entry point for the bundled desktop executable. Never starts a browser.
import { serve } from './server'
import { Desktop } from './desktop'
import { errorText } from './platform'

let instance: Awaited<ReturnType<typeof serve>> | undefined
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  instance?.jobs.close()
  instance?.server.close()
  instance?.server.closeAllConnections()
  setTimeout(() => process.exit(0), 2500).unref()
  process.stdin.destroy()
}
const desktop = new Desktop(process.stdout, process.stdin, stop)
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
try {
  instance = await serve({ host: '127.0.0.1', port: 0, desktop })
  if (stopping) instance.server.close()
  else desktop.ready(instance.port)
} catch (error) {
  process.stderr.write(errorText(error) + '\n')
  process.exitCode = 1
  stop()
}
