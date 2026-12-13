// The display helper streams FFmpeg multipart JPEG frames. Content lengths
// let us allocate once per frame even when WebKit splits each into many reads.
// Holding at most the current frame avoids queuing a recording in memory.
export async function* displayFrames(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const header = new Uint8Array(1024)
  let frame: Uint8Array<ArrayBuffer> | undefined
  let used = 0
  const decode = new TextDecoder()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) return
      let start = 0
      while (start < value.length) {
        if (!frame) {
          if (used === header.length) throw new Error('Invalid screen frame header.')
          header[used++] = value[start++]
          if (
            used < 4 ||
            header[used - 1] !== 10 ||
            header[used - 2] !== 13 ||
            header[used - 3] !== 10 ||
            header[used - 4] !== 13
          )
            continue
          const text = decode.decode(header.subarray(0, used))
          const length = Number(/\r\nContent-length:\s*(\d+)\r\n/i.exec(text)?.[1])
          if (
            !text.trimStart().startsWith('--cutline\r\n') ||
            !Number.isSafeInteger(length) ||
            length < 1 ||
            length > 32 * 1024 * 1024
          )
            throw new Error('Invalid screen frame size.')
          frame = new Uint8Array(length)
          used = 0
        } else {
          const count = Math.min(frame.length - used, value.length - start)
          frame.set(value.subarray(start, start + count), used)
          used += count
          start += count
          if (used === frame.length) {
            yield frame
            frame = undefined
            used = 0
          }
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function desktopDisplay(height: number, fps: number, signal: AbortSignal) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx || !canvas.captureStream || typeof createImageBitmap !== 'function')
    throw new Error('Screen capture needs a newer system web view. Try the browser recorder.')
  const response = await fetch('/api/desktop/display', {
    method: 'POST',
    signal,
    headers: { 'X-Cutline': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ height, fps }),
  })
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error || 'Cannot start screen sharing.')
  }
  const id = response.headers.get('X-Cutline-Display')
  if (!id) throw new Error('Screen sharing could not be authorized.')
  const frames = displayFrames(response.body)
  const draw = async (bytes: Uint8Array<ArrayBuffer>) => {
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
    try {
      if (canvas.width !== image.width || canvas.height !== image.height) {
        canvas.width = image.width
        canvas.height = image.height
      }
      ctx.drawImage(image, 0, 0)
    } finally {
      image.close()
    }
  }
  const first = await frames.next()
  if (first.done) throw new Error('The display stopped sharing.')
  await draw(first.value)
  signal.throwIfAborted()
  const stream = canvas.captureStream(fps)
  const track = stream.getVideoTracks()[0]
  void (async () => {
    try {
      for await (const frame of frames) {
        if (signal.aborted) break
        await draw(frame)
      }
    } catch {
      // The track's normal end handler finalizes any in-progress take.
    } finally {
      if (!signal.aborted) {
        track.stop()
        track.dispatchEvent(new Event('ended'))
      }
    }
  })()
  return { id, stream }
}
