// Archive the upstream source releases separately from the portable apps.
// Pins match the native packages in package-lock.json and the speech add-on.
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

const sources = [
  [
    'ffmpeg-9.0.2.tar.xz',
    'https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz',
    '8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e',
  ],
  [
    'ffmpeg-9.0.2.tar.xz.asc',
    'https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz.asc',
    'd617fd94ea354dadd2a8bb16243d37c44e1e9729b06b6ad58fe30bfb0fa943f2',
  ],
  [
    'ffmpeg-7adfbe40dc.tar.gz',
    'https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/7adfbe40dcde598f93a6963d2f7b22cd75202ccc',
    '4babda050dcfccb1194dd2a9e75b5e5ec1aa33b3e99d4f6a7106b6337b6b4a0c',
  ],
  [
    'ffmpeg-builds-5031c6f108.tar.gz',
    'https://codeload.github.com/FFmpeg-Builds/FFmpeg-Builds/tar.gz/5031c6f1082414e53688d39e521849905071070d',
    '3d82bbb1dd436116034bb4d945245e5550dff0d89db0094e9af90382527c2c17',
  ],
  [
    'mac-build-6a611e1987.tar.gz',
    'https://git.martin-riedl.de/ffmpeg/build-script/archive/6a611e19870e197bc37c6e4c7fccddebd3715466.tar.gz',
    '467803813ab9f090052b0913bd12f984dcee888b154eb3644f7b1cbf04b57887',
  ],
  [
    'libvips-8.17.3.tar.gz',
    'https://codeload.github.com/libvips/libvips/tar.gz/refs/tags/v8.17.3',
    'c1180d13f33742685c513ac42c0556dd1ce9e2b79cdb248a807576e2d8b63b32',
  ],
  [
    'sharp-libvips-1.2.4.tar.gz',
    'https://codeload.github.com/lovell/sharp-libvips/tar.gz/20b5e899954907a3039d6e3d4c200aaa0ec52c4c',
    '66ef0641a4a4955bee764fc0c332e19c8c7e84116d510b663e5c46df17e46d59',
  ],
  [
    'phonemizer-1.2.1.tar.gz',
    'https://codeload.github.com/xenova/phonemizer.js/tar.gz/6835144b7ee9043129222549c1ed2f6a27216278',
    'd829721a393b68e3d904d0783a0551bc60b17b2903638350b5bf473657ff9275',
  ],
]

export async function mediaSources({ zip, download, digest, cache, targets }) {
  const files = new Map()
  for (const [name, url, sha] of sources) files.set(name, await download(url, sha))
  const builds = []
  for (const target of targets) {
    for (const tool of ['ffmpeg', 'ffprobe']) {
      const pkg = tool + '-' + target
      const path = join(cache, 'extracted-' + target, 'node_modules', '@seankit', pkg)
      const info = JSON.parse(await readFile(join(path, 'BUILDINFO.json'), 'utf8'))
      const code = target.startsWith('linux-')
        ? 'https://github.com/FFmpeg/FFmpeg/tree/7adfbe40dc'
        : sources[0][1]
      if (
        info.platform !== target ||
        info.sourceCode !== code ||
        info.ffmpegVersion !== '9.0.2' ||
        info.binary.sha256 !== (await digest(join(path, info.binary.path)))
      )
        throw new Error('Review upstream source versions for ' + pkg)
      builds.push({ pkg, path })
    }
  }
  await zip('media-sources', async ({ add, put }) => {
    for (const [name, path] of files) await add(path, 'sources/' + name)
    for (const { pkg, path } of builds)
      for (const file of ['BUILDINFO.json', 'LICENSE', 'README.md', 'package.json'])
        await add(join(path, file), 'builds/' + pkg + '/' + file)
    await add('LICENSE')
    await add('NOTICE')
    await add('docs/COMPONENTS.md')
    await add('docs/ARTWORK.md')
    await add('package-lock.json')
    await add('addons/speech/package-lock.json')
    await add('addons/speech/models.json')
    put('sources/SHA256SUMS.txt', sources.map(([name, , hash]) => hash + '  ' + name + '\n').join(''))
    put(
      'README.md',
      [
        '# Media tool sources for Cutline 1.2.0',
        '',
        'The [component guide](docs/COMPONENTS.md) maps each platform to its upstream build. The media tools are unmodified third-party executables. They retain their own licenses.',
        '',
        'Windows and macOS use FFmpeg 9.0.2. Linux uses the separate 7adfbe40dc source tree. The builds directory contains each executable’s original package metadata, checksum and configure flags. See the FFmpeg-Builds scripts for Linux and the Martin Riedl build scripts for macOS. For Windows, the Gyan package supplies the build configuration in BUILDINFO.json.',
        '',
        'The libvips, sharp-libvips and phonemizer archives relate to the optional speech pack. The included lockfiles and model manifest identify additional dependencies and model revisions.',
        '',
        '## Upstream archives',
        '',
        ...sources.map(([name, url]) => '- [' + name + '](' + url + ')'),
        '',
      ].join('\n'),
    )
  })
}
