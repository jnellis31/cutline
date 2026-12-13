import type { Asset } from '../core/model'

// VP8 decoders can report limited-range BT.601 even when the WebM stream
// explicitly identifies full-range BT.709. Prefer those container hints.
export function sourceColors(asset?: Pick<Asset, 'colorSpace' | 'colorRange'>) {
  return (
    (asset?.colorSpace ? ':in_color_matrix=' + asset.colorSpace : '') +
    (asset?.colorRange ? ':in_range=' + asset.colorRange : '')
  )
}

// Convert the editorial picture, camera inset and RGB artwork to the same
// SDR matrix before compositing or encoding. These are not HDR tone maps.
export function yuvColors(asset: Asset) {
  // A direct 601 -> 709 swscale matrix conversion can round down dark pixels
  // twice. The colorspace filter has an integer matrix path without that bias.
  // Untagged footage uses the same 601 fallback as the RGB reader.
  if (!asset.colorSpace || asset.colorSpace === 'bt470bg' || asset.colorSpace === 'smpte170m') {
    return {
      scale: sourceColors(asset) + ':out_color_matrix=bt601:out_range=tv',
      tail: ',colorspace=iall=bt601-6-625:all=bt709:fast=1:irange=tv:range=tv',
    }
  }
  return { scale: sourceColors(asset) + ':out_color_matrix=bt709:out_range=tv', tail: '' }
}
export const graphicsColors = 'scale=out_color_matrix=bt709:out_range=tv'
export const colorTags = [
  '-color_range',
  'tv',
  '-colorspace',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
]
