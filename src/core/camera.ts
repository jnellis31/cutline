// The recorder and editor use the same source-relative inset geometry.
export function cameraInset(width: number, height: number, corner: string, circle: boolean) {
  const size = Math.round(Math.min(width, height) * 0.245)
  const margin = Math.round(Math.min(width, height) * 0.045)
  const w = circle ? size : Math.min(size * 1.6, width / 2)
  return {
    left: corner.endsWith('left') ? margin : width - margin - w,
    top: corner.startsWith('top') ? margin : height - margin - size,
    width: w,
    height: size,
  }
}
