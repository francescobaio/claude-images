import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const PLUGIN = 'images'
const VIEWPORT = { columns: 100, rows: 40 }
const TMP = '/tmp/test-tmp'
// A 2x2 picture, red on the left and blue on the right.
const LEFT_RED = Uint8Array.from([0xff, 0, 0, 0xff, 0, 0, 0xff, 0xff, 0xff, 0, 0, 0xff, 0, 0, 0xff, 0xff])
// One cell wide, so `symbols` splits it down the middle and `blocks` cannot.
const ONE_CELL = { maxColumns: 1 }
// The decoded PNG, as the mock file system hands it back: a 2x2 red PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQMAAABIeJ9nAAAAA1BMVEX/AAAZ4gk3AAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC'

/** The same picture as a top-down 32-bit BMP, as `sips` writes it. */
const leftRedBmp = () => {
  const bytes = new Uint8Array(54 + 16)
  const view = new DataView(bytes.buffer)
  bytes.set([0x42, 0x4d])
  view.setUint32(10, 54, true)
  view.setUint32(14, 40, true)
  view.setInt32(18, 2, true)
  view.setInt32(22, -2, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 32, true)
  bytes.set([0, 0, 0xff, 0xff, 0xff, 0, 0, 0xff, 0, 0, 0xff, 0xff, 0xff, 0, 0, 0xff], 54)
  return bytes
}

type World = {
  terminal?: string
  hasMagick?: boolean
  canDecode?: boolean
  history?: unknown[]
  env?: Record<string, string>
  png?: string
  /** What magick prints for a decode: the picture's size, then the pixel copy's. */
  decoded?: string
  /** How many crops fail before they work. */
  cropFails?: number
  /** Asked before each crop: a promise holds it until it resolves. */
  cropGate?: () => Promise<void> | undefined
  /** The size of every PNG on disk, in bytes. */
  pngSize?: number
  /** How many decodes ImageMagick is cut off in, as one that ran out of time, before they work. */
  decodeTimeouts?: number
}
type Run = { argv: readonly string[]; stdin?: string }

// What the mock file system hands back for a picture's smaller copy.
const FIT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const ok = (stdout = '') => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})
const failed = { value: { exitCode: 1, stdout: '', stderr: 'no', isStdoutTruncated: false, isStderrTruncated: false } }

const world = (
  on: On,
  { terminal = 'WarpTerminal', hasMagick = true, canDecode = true, history = [], env = {}, png = PNG, decoded = '2 2 2 2', cropFails = 0, cropGate, pngSize = 10, decodeTimeouts = 0 }: World = {},
) => {
  const runs: Run[] = []
  const files = new Map<string, string>()
  mock.env(on, { TERM_PROGRAM: terminal, TMPDIR: `${TMP}/`, ...env })

  opened.length = 0
  openedWith.length = 0
  removed.length = 0
  // The test kit draws no panes: answer opens and closes as a surface placing them.
  on('ui.open', ($, e) => {
    opened.push(e.id)
    openedWith.push(e as Record<string, unknown>)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  let failsLeft = cropFails
  let timeoutsLeft = decodeTimeouts
  on('process.run', async ($, e) => {
    const [command] = e.argv
    // The one question whether ImageMagick is installed is not among the runs a test counts.
    if (command === 'magick' && e.argv[1] === '-version') return hasMagick ? ok('Version: ImageMagick 7.1.2') : { deny: 'magick: command not found' }
    runs.push({ argv: e.argv, stdin: e.init?.stdin })
    if (command === 'magick') {
      if (!hasMagick) return { deny: 'magick: command not found' }
      if (!canDecode) return failed
      if (e.argv.includes('-crop')) {
        if (failsLeft > 0) {
          failsLeft--
          return failed
        }
        await cropGate?.()
        // A crop prints only its pixel copy's size.
        return ok('2 2')
      }
      if (timeoutsLeft > 0) {
        timeoutsLeft--
        return { deny: 'timed out' }
      }
      return ok(decoded)
    }
    if (command === 'sips' || command === '/usr/bin/sips') {
      if (!canDecode) return failed
      return ok(e.argv.includes('-g') ? 'pixelWidth: 2\n  pixelHeight: 2\n' : '')
    }
    return ok()
  })
  on('fs.write', ($, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.remove', ($, e) => {
    removed.push(e.path)
    return { value: undefined }
  })
  on('fs.read', ($, e) => {
    if (e.path.endsWith('.fit.png')) return { value: { base64: FIT_PNG } }
    if (e.path.endsWith('.rgba')) return { value: { base64: LEFT_RED.toBase64() } }
    if (e.path.endsWith('.bmp')) return { value: { base64: leftRedBmp().toBase64() } }
    if (e.path.endsWith('.png')) return { value: { base64: png } }
    const text = files.get(e.path)
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: text }
  })
  on('fs.stat', ($, e) => ({ value: { kind: 'file', size: e.path.endsWith('.png') ? pngSize : 10, mtimeMs: 1, isLink: false } }))
  // Like the engine, every read hands back fresh copies of the messages.
  on('session.messages', () => ({ value: structuredClone(history) as never }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine row</Text>
  })

  return runs
}

const image = (data: string, mediaType = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } })

const pasted = ($: Engine, uuid: string, data = 'AAAA') =>
  $.session.append({
    door: 'prompt',
    origin: { kind: 'composer' },
    uuid,
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'what is this [Image #1]' }, image(data)] },
  })

const toolImage = ($: Engine, toolUseId: string) =>
  $.session.append({
    door: 'tool-result',
    origin: { kind: 'tool', tool: 'Read' },
    uuid: `9b76ac11-8348-4e1f-8b7f-${toolUseId.padEnd(12, '0').slice(0, 12)}`,
    message: {
      type: 'user',
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [image('BBBB', 'image/jpeg')] }],
    },
  })

const UUID = '6c522156-904f-4532-9436-9889a1e9386d'
const BLOCK_ID = '6c522156-904f-4532-9436-000000000000'
const PROMPT_ROW = { text: 'what is this [Image #1]', origin: { kind: 'composer' as const }, isExpanded: false }

const mountPrompt = ($: Engine, requestId = BLOCK_ID, props = PROMPT_ROW, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: PLUGIN, surface, component: 'UserMessage', props, requestId, viewport: VIEWPORT })

const firstCode = (cells: unknown) => new DataView(Uint8Array.fromBase64(String(cells)).buffer).getUint32(0, true)

test('draws a pasted image under its prompt, sharpened with block symbols in Warp', { options: ONE_CELL }, async ($, on) => {
  world(on)
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect(await ui.find({ type: 'Text', text: /engine row/ })).toBeDefined()
  const raster = await ui.find({ type: 'Raster' })
  expect(firstCode(raster?.props.cells)).toBe(0x258c)
})

test('captions each image with its number, so /image can open it', async ($, on) => {
  world(on)
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect(await ui.find({ type: 'Text', text: /image 1 · 2×2 · \/image 1/ })).toBeDefined()
})

test('the blocks renderer draws plain half blocks', { options: { ...ONE_CELL, renderer: 'blocks' } }, async ($, on) => {
  world(on)
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect(firstCode((await ui.find({ type: 'Raster' }))?.props.cells)).toBe(0x20)
})

// ImageMagick 7.1.2 refuses `inline:-` (a data URI on stdin) as a policy
// error, so pasted bytes go through a file. Linux has no sips to fall back on.
test('writes pasted image bytes to a file and hands magick its path', async ($, on) => {
  const runs = world(on)
  await pasted($, UUID)

  const write = runs.find(run => run.argv[0] === 'sh')
  const magick = runs.find(run => run.argv[0] === 'magick')
  expect(write?.argv.slice(0, 3)).toEqual(['sh', '-c', 'base64 -d >"$1"'])
  expect(write?.stdin).toBe('AAAA')
  expect(write?.argv[4]).toMatch(/\/claude-images\/[0-9a-f]+\.src$/)
  expect(magick?.argv[1]).toBe(write?.argv[4])
  expect(magick?.stdin).toBeUndefined()
})

test('decodes an image seen twice only once', async ($, on) => {
  const runs = world(on)
  await pasted($, UUID, 'SAME')
  await pasted($, '11111111-2222-3333-4444-555555555555', 'SAME')

  const ui = await mountPrompt($, '11111111-2222-3333-4444-000000000000')

  expect(runs.filter(run => run.argv[0] === 'magick')).toHaveLength(1)
  expect(await ui.find({ type: 'Text', text: /image 1 ·/ })).toBeDefined()
})

test('leaves a row with no image as the engine draws it', async ($, on) => {
  world(on)

  const ui = await mountPrompt($, 'no-image')

  expect(await ui.find({ type: 'Text', text: /engine row/ })).toBeDefined()
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
})

test('draws real pixels where Claude Code draws pictures, as in Ghostty', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await pasted($, UUID)

  const ui = await mountPrompt($)

  const source = (await ui.find({ type: 'Image' }))?.props.source as { file?: string; format?: string } | undefined
  expect(source?.format).toBe('png')
  expect(source?.file).toMatch(/\/claude-images\/[0-9a-f]+\.png$/)
})

// A file name draws only where the terminal can open the file. Inside tmux a
// client may be attached from another machine, and over ssh the terminal is on
// another machine, so both get the picture's own bytes.
const FORCED = { CLAUDE_CODE_FORCE_TERMINAL_IMAGES: '1' }

test('sends the picture itself inside tmux, where a client may sit on another machine', async ($, on) => {
  world(on, { terminal: 'tmux', env: { ...FORCED, TMUX: '/tmp/tmux-0/default,1,0' } })
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect((await ui.find({ type: 'Image' }))?.props.source).toEqual({ png: PNG })
})

test('sends the picture itself over ssh', async ($, on) => {
  world(on, { terminal: 'rex', env: { ...FORCED, SSH_CONNECTION: '203.0.113.5 50022 198.51.100.7 22' } })
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect((await ui.find({ type: 'Image' }))?.props.source).toEqual({ png: PNG })
})

test('sends the small pixel copy when the PNG is past the 1.5 MiB one Image is sent, and has no smaller copy', async ($, on) => {
  // 2,800,000 base64 characters are 2,100,000 bytes.
  world(on, { terminal: 'tmux', env: { ...FORCED, TMUX: '/tmp/tmux-0/default,1,0' }, png: 'A'.repeat(2_800_000) })
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect((await ui.find({ type: 'Image' }))?.props.source).toEqual({ rgba: LEFT_RED.toBase64(), width: 2, height: 2 })
})

test('sends a smaller PNG of the whole picture when its own is past the 1.5 MiB one Image is sent', async ($, on) => {
  // 2,100,000 bytes keep 1,572,864 * 0.8 / 2,100,000 = 0.5992 of their pixels: 77% a side.
  const runs = world(on, { terminal: 'tmux', env: { ...FORCED, TMUX: '/tmp/tmux-0/default,1,0' }, png: 'A'.repeat(2_800_000), pngSize: 2_100_000 })
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect((await ui.find({ type: 'Image' }))?.props.source).toEqual({ png: FIT_PNG })
  const resize = runs.find(run => run.argv[0] === 'magick' && run.argv.at(-1)?.endsWith('.fit.png'))
  expect(resize?.argv.slice(2, 4)).toEqual(['-resize', '77%'])
})

test('makes no smaller copy for a terminal on this machine, which opens the file', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty', pngSize: 2_100_000 })
  await pasted($, UUID)

  await mountPrompt($)

  expect(runs.some(run => run.argv.at(-1)?.endsWith('.fit.png'))).toBe(false)
})

test('removes the file it wrote a pasted image to, once decoded', async ($, on) => {
  world(on)
  await pasted($, UUID)

  await mountPrompt($)

  expect(removed).toEqual([expect.stringMatching(/\/claude-images\/[0-9a-f]+\.src$/)])
})

test('draws a tool result image under its tool row', async ($, on) => {
  world(on)
  await toolImage($, 'toolu_1')

  const ui = await $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'ToolResult',
    props: { tool_use_id: 'toolu_1', tool: 'Read', output: {}, isErrored: false },
    requestId: 'toolu_1', viewport: VIEWPORT,
  })

  expect(await ui.find({ type: 'Raster' })).toBeDefined()
})

test('draws the images of a folded group of reads', async ($, on) => {
  world(on)
  await toolImage($, 'toolu_2')

  const call = { tool_use_id: 'toolu_2', tool: 'Read', input: {}, isRunning: false, isErrored: false, isInterrupted: false }
  const ui = await $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'ToolGroup',
    props: { calls: [call], isActive: false, isExpanded: false }, viewport: VIEWPORT,
  })

  expect(await ui.find({ type: 'Raster' })).toBeDefined()
})

test('draws an image Claude sent with SendUserFile under its row', async ($, on) => {
  const runs = world(on)
  on('tool.call', { tool: 'SendUserFile' }, () => ({
    result: { attachments: [{ path: '/work/shot.png', size: 10, isImage: true, media_type: 'image/png' }] },
  }))

  await $.tool.call({ tool: 'SendUserFile', tool_use_id: 'toolu_sent', files: ['/work/shot.png'], status: 'normal' })
  const ui = await $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'ToolResult',
    props: { tool_use_id: 'toolu_sent', tool: 'SendUserFile', output: {}, isErrored: false },
    requestId: 'toolu_sent', viewport: VIEWPORT,
  })

  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect(runs.find(run => run.argv[0] === 'magick')?.argv).toContain('/work/shot.png')
})

test('falls back to macOS sips when ImageMagick is missing', { options: ONE_CELL }, async ($, on) => {
  const runs = world(on, { hasMagick: false })
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect(runs.some(run => run.argv[0] === 'sips' || run.argv[0] === '/usr/bin/sips')).toBe(true)
  expect(firstCode((await ui.find({ type: 'Raster' }))?.props.cells)).toBe(0x258c)
})

test('goes on decoding with ImageMagick after one decode ran out of time', async ($, on) => {
  const runs = world(on, { decodeTimeouts: 1 })
  await pasted($, UUID, 'SLOW')
  await mountPrompt($)
  const before = runs.filter(run => run.argv[0] === 'magick').length

  await toolImage($, 'toolu_next')

  expect(runs.filter(run => run.argv[0] === 'magick').length).toBe(before + 1)
})

test('draws the row alone when nothing can decode the image', async ($, on) => {
  world(on, { canDecode: false })
  await pasted($, UUID)

  const ui = await mountPrompt($)

  expect(await ui.find({ type: 'Text', text: /engine row/ })).toBeDefined()
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
})

test('finds a pasted image of a resumed conversation by its prompt text', async ($, on) => {
  world(on, {
    history: [{ role: 'user', content: [{ type: 'text', text: 'what is this [Image #1]' }, image('OLD')] }],
  })

  const ui = await mountPrompt($, '54cda9b7-46b8-4807-9b2e-000000000000')

  expect(await ui.find({ type: 'Raster' })).toBeDefined()
})

test('finds a tool result image of a resumed conversation by its tool_use_id', async ($, on) => {
  world(on, {
    history: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_old', content: [image('OLD')] }] }],
  })

  const ui = await $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'ToolResult',
    props: { tool_use_id: 'toolu_old', tool: 'Read', output: {}, isErrored: false },
    requestId: 'toolu_old', viewport: VIEWPORT,
  })

  expect(await ui.find({ type: 'Raster' })).toBeDefined()
})

test('numbers a resumed conversation\'s images in conversation order, whatever order rows draw in', async ($, on) => {
  world(on, {
    history: [
      { role: 'user', content: [{ type: 'text', text: 'what is this [Image #1]' }, image('FIRST')] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_later', content: [image('SECOND')] }] },
    ],
  })

  const later = await $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'ToolResult',
    props: { tool_use_id: 'toolu_later', tool: 'Read', output: {}, isErrored: false },
    requestId: 'toolu_later', viewport: VIEWPORT,
  })
  const first = await mountPrompt($, '54cda9b7-46b8-4807-9b2e-000000000000')

  expect(await later.find({ type: 'Text', text: /image 2 ·/ })).toBeDefined()
  expect(await first.find({ type: 'Text', text: /image 1 ·/ })).toBeDefined()
})

test('keeps a resumed conversation\'s numbers when the session starts after its rows drew', async ($, on) => {
  // A resumed session draws its rows first, then raises session.start.
  world(on, {
    history: [
      { role: 'user', content: [{ type: 'text', text: 'what is this [Image #1]' }, image('FIRST')] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_later', content: [image('SECOND')] }] },
    ],
  })
  on('command.register', () => ({ value: {} as never }))
  on('tool.register', () => ({ value: {} as never }))
  on('session.start', ($, e) => e)

  await mountPrompt($, '54cda9b7-46b8-4807-9b2e-000000000000')
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const later = await $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'ToolResult',
    props: { tool_use_id: 'toolu_later', tool: 'Read', output: {}, isErrored: false },
    requestId: 'toolu_later', viewport: VIEWPORT,
  })

  expect(await later.find({ type: 'Text', text: /image 2 ·/ })).toBeDefined()
})

test('numbers new images after the ones a resumed conversation holds', async ($, on) => {
  world(on, {
    history: [{ role: 'user', content: [{ type: 'text', text: 'an old one [Image #1]' }, image('OLD')] }],
  })
  await pasted($, UUID, 'NEW')

  const ui = await mountPrompt($)

  expect(await ui.find({ type: 'Text', text: /image 2 ·/ })).toBeDefined()
})

const runImage = ($: Engine, args: string) =>
  $.command.run({
    command: 'image',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })

const LIGHTBOX = 'lightbox'
const PANE = {
  title: 'Images', isFocused: true, bodyColumns: 80, placement: 'inline' as const,
  scroll: { offset: 0, bodyRows: 30 }, view: {},
}

const mountLightbox = ($: Engine) =>
  $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', props: PANE, requestId: LIGHTBOX, viewport: VIEWPORT })

/** The ids of the panes the mod opened since the last world, and how; the files it removed. */
const removed: string[] = []
const opened: string[] = []
const openedWith: Record<string, unknown>[] = []

const header = async (ui: Awaited<ReturnType<typeof mountLightbox>>) =>
  (await ui.find({ type: 'Text', text: /^image \d+ of \d+/ }))?.text

/** The header's zoom: `fit`, or how far in. */
const zoom = async (ui: Awaited<ReturnType<typeof mountLightbox>>) =>
  (await ui.find({ type: 'Text', text: /^(fit|[\d.]+×)($| ·)/ }))?.text.split(' · ')[0]

/** Two pictures: 1 pasted, 2 from a tool. */
const twoPictures = async ($: Engine) => {
  await pasted($, UUID)
  await toolImage($, 'toolu_1')
}

const crops = (runs: Run[]) => runs.filter(run => run.argv[0] === 'magick' && run.argv.includes('-crop'))

test('/image <n> opens that picture in the lightbox pane', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)

  await runImage($, '2')
  const ui = await mountLightbox($)

  expect(opened).toContain(LIGHTBOX)
  expect(await header(ui)).toMatch(/^image 2 of 2/)
  expect((await ui.find({ type: 'Image' }))?.props.source).toBeDefined()
})

test('the lightbox lets the terminal show through, as Claude Code\'s own panes do', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await pasted($, UUID)

  await runImage($, '1')

  expect(openedWith.at(-1)?.backgroundColor).toBe('transparent')
})

test('never draws a small picture bigger than it is', async ($, on) => {
  // A 100x100 picture is 13 columns of 8 pixels and 7 rows of 16, however big the pane.
  world(on, { terminal: 'ghostty', decoded: '100 100 2 2' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  const image = await ui.find({ type: 'Image' })
  expect(image?.props.columns).toBeLessThanOrEqual(13)
  expect(image?.props.rows).toBeLessThanOrEqual(7)
})

test('shows no hotkey buttons, only the strip to click', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '2')
  const ui = await mountLightbox($)

  await ui.press({ key: 'strip-previous' })
  expect(await header(ui)).toMatch(/^image 1 of 2/)
  await ui.press({ key: 'strip-next' })
  expect(await header(ui)).toMatch(/^image 2 of 2/)
  expect(await ui.find({ type: 'Text', text: /^esc$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^close$/ })).toBeDefined()
})

test('reminds of fewer keys where the pane is narrow, the most useful kept', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '1')

  // 30 columns hold "←→ h l step" and "+ − zoom" with their gap, 22 in all; "esc close" would make 34.
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', props: { ...PANE, bodyColumns: 30 }, requestId: LIGHTBOX, viewport: VIEWPORT })

  expect(await ui.find({ type: 'Text', text: /^step$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^zoom$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^close$/ })).toBeUndefined()
})

test('/image with nothing after it opens the latest picture', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)

  await runImage($, '')
  const ui = await mountLightbox($)

  expect(await header(ui)).toMatch(/^image 2 of 2/)
})

test('/image with a path opens that file in the lightbox, numbered after the others', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty' })
  await pasted($, UUID)

  const answer = await runImage($, 'plots/loss.png')
  const ui = await mountLightbox($)

  expect(runs.some(run => run.argv[0] === 'magick' && run.argv.some(arg => arg.endsWith('/plots/loss.png')))).toBe(true)
  expect(JSON.stringify(answer)).toMatch(/plots\/loss\.png is image 2, open in the lightbox/)
  expect(await header(ui)).toMatch(/^image 2 of 2/)
})

test('/image with a path under ~ opens the file in the home directory', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty', env: { HOME: '/home/me' } })

  const answer = await runImage($, '~/shots/a.png')

  expect(JSON.stringify(answer)).toMatch(/\/home\/me\/shots\/a\.png is image 1, open in the lightbox/)
  expect(runs.find(run => run.argv[0] === 'magick')?.argv).toContain('/home/me/shots/a.png')
})

test('/image takes a path in quotes, or with a backslash before its spaces, as a shell reads it', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty' })

  for (const typed of ['"/work/a shot.png"', "'/work/a shot.png'", '/work/a\\ shot.png']) {
    expect(JSON.stringify(await runImage($, typed))).toMatch(/\/work\/a shot\.png is image 1, open in the lightbox/)
  }

  expect(runs.find(run => run.argv[0] === 'magick')?.argv).toContain('/work/a shot.png')
})

test('/image with the path of a PDF opens its first page in the lightbox', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty' })

  const answer = await runImage($, 'paper/figure.pdf')
  const ui = await mountLightbox($)

  expect(JSON.stringify(answer)).toMatch(/paper\/figure\.pdf is image 1, open in the lightbox/)
  expect(runs.some(run => run.argv[0] === 'magick' && run.argv.some(arg => arg.endsWith('/paper/figure.pdf[0]')))).toBe(true)
  expect(await header(ui)).toMatch(/^image 1 of 1/)
})

test('/image with a path nothing can decode says so, and opens nothing', async ($, on) => {
  world(on, { hasMagick: false, canDecode: false })

  const answer = await runImage($, '/work/broken.png')

  expect(JSON.stringify(answer)).toMatch(/\/work\/broken\.png could not be read as an image/)
})

test('/image list lists the pictures of the conversation', async ($, on) => {
  world(on)
  await pasted($, UUID)

  const answer = await runImage($, 'list')

  expect(JSON.stringify(answer)).toMatch(/image 1 · 2×2/)
})

test('steps through the pictures with its buttons, wrapping round', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '2')
  const ui = await mountLightbox($)

  await ui.press({ key: 'next' })
  expect(await header(ui)).toMatch(/^image 1 of 2/)
  await ui.press({ key: 'previous' })
  expect(await header(ui)).toMatch(/^image 2 of 2/)
})

test('zooms in by drawing a crop of the picture, and fit shows it whole again', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.press({ key: 'zoom-in' })
  expect(await zoom(ui)).toBe('2×')
  expect(crops(runs)).toHaveLength(1)
  expect(String(((await ui.find({ type: 'Image' }))?.props.source as { file?: string } | undefined)?.file)).toMatch(/\.crop-[\d-]+\.png$/)

  // One picture needs no strip of numbers.
  expect(await ui.find({ key: 'go-1' })).toBeUndefined()

  await ui.press({ key: 'fit' })
  expect(String(((await ui.find({ type: 'Image' }))?.props.source as { file?: string } | undefined)?.file)).not.toMatch(/\.crop-/)
})

test('takes arrow keys and + from the pad laid over the picture', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.key({ key: 'right', in: 'pad' })
  expect(await header(ui)).toMatch(/^image 2 of 2/)
  await ui.key({ key: '+', in: 'pad' })
  expect(await zoom(ui)).toBe('2×')
})

const cropOf = (run: Run | undefined) => run?.argv[run.argv.indexOf('-crop') + 1]

test('the left and right arrows step through the pictures at fit, and pan a zoomed one', async ($, on) => {
  // A 100x100 picture, so a pan moves the crop by whole pixels.
  const runs = world(on, { terminal: 'ghostty', decoded: '100 100 2 2' })
  await twoPictures($)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.key({ key: 'right', in: 'pad' })
  expect(await header(ui)).toMatch(/^image 2 of 2/)
  await ui.key({ key: 'left', in: 'pad' })
  expect(await header(ui)).toMatch(/^image 1 of 2/)

  // Zoomed in twice over, the window is half the picture, in its middle.
  await ui.key({ key: '+', in: 'pad' })
  expect(cropOf(crops(runs).at(-1))).toBe('50x50+25+25')

  // A pan moves it by a quarter of the window: 12.5 pixels, rounded to 13.
  await ui.key({ key: 'right', in: 'pad' })
  expect(await header(ui)).toMatch(/^image 1 of 2/)
  expect(cropOf(crops(runs).at(-1))).toBe('50x50+38+25')
  // Back in the middle, the crop made before is drawn again.
  await ui.key({ key: 'left', in: 'pad' })
  expect(String(((await ui.find({ type: 'Image', key: 'lightbox-image' }))?.props.source as { file?: string } | undefined)?.file)).toMatch(/\.crop-25-25-50-50-\d+\.png$/)

  await ui.key({ key: '-', in: 'pad' })
  expect(await zoom(ui)).toBe('fit')
})

test('h and l step through the pictures at fit, and h j k l pan a zoomed one, as in vim', async ($, on) => {
  // A 100x100 picture, so a pan moves the crop by whole pixels.
  const runs = world(on, { terminal: 'ghostty', decoded: '100 100 2 2' })
  await twoPictures($)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.press({ key: 'vim-right' })
  expect(await header(ui)).toMatch(/^image 2 of 2/)
  await ui.press({ key: 'vim-left' })
  expect(await header(ui)).toMatch(/^image 1 of 2/)

  // From the middle of a picture zoomed twice over, each pan is a quarter of the 50-pixel window: 13 pixels.
  await ui.press({ key: 'zoom-in' })
  await ui.press({ key: 'vim-right' })
  expect(cropOf(crops(runs).at(-1))).toBe('50x50+38+25')
  await ui.press({ key: 'vim-down' })
  expect(cropOf(crops(runs).at(-1))).toBe('50x50+38+38')
  await ui.press({ key: 'vim-left' })
  expect(cropOf(crops(runs).at(-1))).toBe('50x50+25+38')
  await ui.key({ key: 'k', in: 'pad' })
  expect(await header(ui)).toMatch(/^image 1 of 2/)
  expect(String(((await ui.find({ type: 'Image', key: 'lightbox-image' }))?.props.source as { file?: string } | undefined)?.file)).toMatch(/\.crop-25-25-50-50-\d+\.png$/)
})

test('pans a zoomed picture with a drag on the pad', async ($, on) => {
  // A 100x100 picture, so a pan moves the crop by whole pixels.
  const runs = world(on, { terminal: 'ghostty', decoded: '100 100 2 2' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)
  await ui.press({ key: 'zoom-in' })
  await ui.resize({ columns: 10, rows: 10, in: 'pad' })

  // Dragging the picture right by half the pad shows more of its left side.
  await ui.pointer({ type: 'down', x: 2, y: 5, button: 'left' })
  await ui.pointer({ type: 'move', x: 7, y: 5, button: 'left' })
  await ui.pointer({ type: 'up', x: 7, y: 5, button: 'left' })

  const last = crops(runs).at(-1)?.argv
  expect(last?.[last.indexOf('-crop') + 1]).toBe('50x50+0+25')
})

test('jumps to a picture from the strip of numbers', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '2')
  const ui = await mountLightbox($)
  await ui.press({ key: 'zoom-in' })

  await ui.press({ key: 'go-1' })

  expect(await header(ui)).toMatch(/^image 1 of 2/)
  expect(await zoom(ui)).toBe('fit')
})

test('opens the picture in the system viewer with v', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.press({ key: 'viewer' })

  expect(runs.find(run => run.argv[0] === 'open')?.argv.at(-1)).toMatch(/\.png$/)
})

test('a click on a caption opens that picture in the lightbox', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await pasted($, UUID)
  const row = await mountPrompt($)

  await row.press({ key: 'open-1' })
  const ui = await mountLightbox($)

  expect(opened).toContain(LIGHTBOX)
  expect(await header(ui)).toMatch(/^image 1 of 1/)
})

test('shows the conversation\'s pictures as thumbnails, the open one framed in Claude\'s colour', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '2')
  const ui = await mountLightbox($)

  expect(await ui.find({ type: 'Image', key: 'thumb-1' })).toBeDefined()
  expect(await ui.find({ type: 'Image', key: 'thumb-2' })).toBeDefined()
  expect((await ui.find({ key: 'frame-2' }))?.props.borderColor).toBe('claude')
  expect((await ui.find({ key: 'frame-1' }))?.props.borderColor).not.toBe('claude')

  await ui.press({ key: 'go-1' })
  expect(await header(ui)).toMatch(/^image 1 of 2/)
})

test('sends each thumbnail as a few pixels where the terminal is sent bytes, never the whole picture', async ($, on) => {
  world(on, { terminal: 'tmux', env: { ...FORCED, TMUX: '/tmp/tmux-0/default,1,0' } })
  await twoPictures($)
  await runImage($, '1')
  const ui = await mountLightbox($)

  // The small copy is 2x2, already within a thumbnail's 96x80 pixels: sent as it is.
  expect((await ui.find({ type: 'Image', key: 'thumb-2' }))?.props.source).toEqual({ rgba: LEFT_RED.toBase64(), width: 2, height: 2 })
})

test('a click on a thumbnail opens that picture', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '2')
  const ui = await mountLightbox($)

  await ui.post({ type: 'tap', n: 1 }, { in: 'tap-1' })

  expect(await header(ui)).toMatch(/^image 1 of 2/)
})

test('falls back to numbers where the pane is too short for thumbnails', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '2')
  const ui = await $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'Pane',
    props: { ...PANE, scroll: { offset: 0, bodyRows: 12 } }, requestId: LIGHTBOX, viewport: VIEWPORT,
  })

  expect(await ui.find({ key: 'thumb-1' })).toBeUndefined()
  expect(await ui.find({ key: 'go-1' })).toBeDefined()
})

test('shows a navigator with the part in view boxed while zoomed in', async ($, on) => {
  // Big enough that the stage has room for a navigator.
  const runs = world(on, { terminal: 'ghostty', decoded: '1000 1000 2 2' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)
  expect(await ui.find({ key: 'navigator' })).toBeUndefined()

  await ui.press({ key: 'zoom-in' })

  // Drawn from the pixel copy as bytes, which tmux draws too, with no program run for it.
  const navigator = await ui.find({ type: 'Image', key: 'navigator' })
  expect((navigator?.props.source as { rgba?: string }).rgba).toBeDefined()
  expect(runs.some(run => run.argv[0] === 'magick' && run.argv.includes('-draw'))).toBe(false)
})

test('enlarges a zoomed crop by nearest neighbour, so its pixels stay sharp', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty', decoded: '100 100 2 2' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.press({ key: 'zoom-in' })

  const crop = crops(runs).at(-1)?.argv ?? []
  expect(crop[crop.indexOf('-filter') + 1]).toBe('point')
})

test('shrinks a large crop to the pixels one Image has room for, where the terminal is sent bytes', async ($, on) => {
  // Half of a 4000x4000 picture is 2000x2000, four million pixels: sent at 50%, a million.
  const runs = world(on, { terminal: 'tmux', env: { ...FORCED, TMUX: '/tmp/tmux-0/default,1,0' }, decoded: '4000 4000 2 2' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.press({ key: 'zoom-in' })

  const crop = crops(runs).at(-1)?.argv ?? []
  expect(crop[crop.indexOf('-resize') + 1]).toBe('50%')
  expect(crop).not.toContain('point')
})

const imageFile = async (ui: Awaited<ReturnType<typeof mountLightbox>>) =>
  String(((await ui.find({ type: 'Image', key: 'lightbox-image' }))?.props.source as { file?: string } | undefined)?.file)

test('tries a crop that failed again, and never blames ImageMagick while it is there', async ($, on) => {
  const runs = world(on, { terminal: 'ghostty', decoded: '100 100 2 2', cropFails: 1 })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  await ui.press({ key: 'zoom-in' })
  expect(await zoom(ui)).toBe('2×')
  await ui.press({ key: 'fit' })
  await ui.press({ key: 'zoom-in' })

  expect(crops(runs)).toHaveLength(2)
  expect(await imageFile(ui)).toMatch(/\.crop-/)
})

test('shows the part in view from the small copy at once, while its crop is being made', async ($, on) => {
  let hold: Promise<void> | undefined
  let release = () => {}
  world(on, { terminal: 'ghostty', decoded: '1000 1000 2 2', cropGate: () => hold })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  // The small copy is 2x2, red on the left and blue on the right. Zoomed twice
  // over, the window is its middle: one pixel from (1, 1), which is blue.
  hold = new Promise<void>(resolve => (release = resolve))
  const press = ui.press({ key: 'zoom-in' })
  expect((await ui.find({ type: 'Image', key: 'lightbox-image' }))?.props.source).toEqual({
    rgba: Uint8Array.from([0, 0, 0xff, 0xff]).toBase64(), width: 1, height: 1,
  })

  hold = undefined
  release()
  await press
  expect(await imageFile(ui)).toMatch(/\.crop-/)
})

test('makes only the latest crop of several asked for while one is being made', async ($, on) => {
  let hold: Promise<void> | undefined
  let release = () => {}
  const runs = world(on, { terminal: 'ghostty', decoded: '1000 1000 2 2', cropGate: () => hold })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)
  await ui.press({ key: 'zoom-in' })
  const first = await imageFile(ui)
  expect(first).toMatch(/\.crop-/)
  const before = crops(runs).length

  // Hold the crops, and zoom three more times while one is being made.
  hold = new Promise<void>(resolve => (release = resolve))
  const presses = [ui.press({ key: 'zoom-in' }), ui.press({ key: 'zoom-in' }), ui.press({ key: 'zoom-in' })]
  hold = undefined
  release()
  await Promise.all(presses)

  expect(await zoom(ui)).toBe('8×')
  // The one in flight, then the latest: never one per press.
  expect(crops(runs).length - before).toBeLessThanOrEqual(2)
  expect(await imageFile(ui)).not.toBe(first)
})

test('has arrows beside the thumbnails, and q closes it', async ($, on) => {
  world(on, { terminal: 'ghostty' })
  await twoPictures($)
  await runImage($, '2')
  const ui = await mountLightbox($)

  expect((await ui.find({ key: 'strip-previous' }))?.text).toMatch(/❮/)
  expect((await ui.find({ key: 'strip-next' }))?.text).toMatch(/❯/)
  await ui.press({ key: 'close' })
  expect(await header(ui)).toBeUndefined()
})

test('draws block symbols in the lightbox where the terminal draws no pictures', async ($, on) => {
  world(on)
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)

  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  // A Client laid over a Raster blanks it, so block symbols get no pad.
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
})

test('leaves the desktop app to draw images itself', async ($, on) => {
  world(on)
  await pasted($, UUID)

  const ui = await mountPrompt($, BLOCK_ID, PROMPT_ROW, 'desktop')

  expect(await ui.find({ type: 'Text', text: /engine row/ })).toBeDefined()
})

test('removes the crops it made when the lightbox closes', async ($, on) => {
  world(on, { terminal: 'ghostty', decoded: '1000 1000 2 2' })
  await pasted($, UUID)
  await runImage($, '1')
  const ui = await mountLightbox($)
  await ui.press({ key: 'zoom-in' })
  removed.length = 0

  await ui.press({ key: 'close' })

  expect(removed.filter(path => /\.crop-[\d-]+\.png$/.test(path))).toHaveLength(1)
  expect(removed.filter(path => /\.crop-[\d-]+\.rgba$/.test(path))).toHaveLength(1)
})

const SHOW_TOOL = 'mcp__images__show_image'
const showRow = ($: Engine, toolUseId: string) =>
  $.ui.mount({
    plugin: PLUGIN, surface: 'terminal', component: 'ToolResult',
    props: { tool_use_id: toolUseId, tool: SHOW_TOOL, output: {}, isErrored: false },
    requestId: toolUseId, viewport: VIEWPORT,
  })

test('show_image draws the file under its call and tells Claude its number', async ($, on) => {
  const runs = world(on)

  const ran = await $.tool.run({ tool: SHOW_TOOL, tool_use_id: 'toolu_show', path: '/work/shot.png' })
  const ui = await showRow($, 'toolu_show')

  expect(ran.result).toBe('Shown to the person as image 1 (2×2), under this call. /image 1 opens it.')
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect(runs.find(run => run.argv[0] === 'magick')?.argv).toContain('/work/shot.png')
})

test('show_image takes a path under ~, the home directory', async ($, on) => {
  const runs = world(on, { env: { HOME: '/home/me' } })

  const ran = await $.tool.run({ tool: SHOW_TOOL, tool_use_id: 'toolu_show', path: '~/plots/a.png' })

  expect(ran.result).toBe('Shown to the person as image 1 (2×2), under this call. /image 1 opens it.')
  expect(runs.find(run => run.argv[0] === 'magick')?.argv).toContain('/home/me/plots/a.png')
})

test('show_image shows a PDF by its first page, read alone and drawn on white paper', async ($, on) => {
  const runs = world(on)

  const ran = await $.tool.run({ tool: SHOW_TOOL, tool_use_id: 'toolu_show', path: '/work/figure.pdf' })
  const ui = await showRow($, 'toolu_show')

  expect(ran.result).toBe('Shown to the person as image 1 (2×2), under this call. /image 1 opens it.')
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  const magick = runs.find(run => run.argv[0] === 'magick')?.argv ?? []
  expect(magick.slice(1, 4)).toEqual(['-density', '200', '/work/figure.pdf[0]'])
  expect(magick.slice(4, 9)).toEqual(['-background', 'white', '-alpha', 'remove', '-alpha'])
})

test('without ImageMagick, sips draws the PDF page as a JPEG, which has white paper, and decodes that', async ($, on) => {
  const runs = world(on, { hasMagick: false })

  const ran = await $.tool.run({ tool: SHOW_TOOL, tool_use_id: 'toolu_show', path: '/work/figure.pdf' })

  expect(ran.result).toMatch(/^Shown to the person as image 1/)
  const sips = runs.filter(run => run.argv[0] === '/usr/bin/sips').map(run => run.argv)
  const page = sips[0]?.at(-1)
  expect(page).toMatch(/\/claude-images\/[0-9a-f]+\.page\.jpg$/)
  expect(sips[0]).toEqual(['/usr/bin/sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', 'best', '-Z', '2000', '/work/figure.pdf', '--out', page])
  // The size, the PNG and the pixel copy all come from the page as drawn.
  expect(sips.slice(1).every(argv => argv.includes(String(page)))).toBe(true)
  expect(sips).toHaveLength(4)
  expect(removed).toEqual([page])
})

test('an image file is read as before, with no density and no white laid under it', async ($, on) => {
  const runs = world(on)

  await $.tool.run({ tool: SHOW_TOOL, tool_use_id: 'toolu_show', path: '/work/shot.png' })

  expect(runs.find(run => run.argv[0] === 'magick')?.argv.slice(0, 3)).toEqual(['magick', '/work/shot.png', '-delete'])
})

test('show_image refuses a file that is no image, and decodes nothing', async ($, on) => {
  const runs = world(on)

  const ran = await $.tool.run({ tool: SHOW_TOOL, tool_use_id: 'toolu_show', path: '/work/notes.svg' })

  expect(ran.deny).toMatch(/path of an image file/)
  expect(runs.some(run => run.argv[0] === 'magick')).toBe(false)
})

test('show_image says so when nothing can decode the file', async ($, on) => {
  world(on, { hasMagick: false, canDecode: false })

  const ran = await $.tool.run({ tool: SHOW_TOOL, tool_use_id: 'toolu_show', path: '/work/shot.png' })

  expect(ran.deny).toBe('/work/shot.png could not be read as an image.')
})

test('offers show_image in a terminal session, and not where the mod draws nothing', async ($, on) => {
  world(on)
  const registered: string[] = []
  on('command.register', () => ({ value: {} as never }))
  on('tool.register', ($, e) => {
    registered.push(e.name)
    return { value: { tool: SHOW_TOOL } as never }
  })
  on('session.start', ($, e) => e)

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(registered).toEqual([])
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  expect(registered).toEqual(['show_image'])
})

const COMPOSE = { model: 'm', promptModel: 'm', outputStyle: null, traits: [] }
const INTRO = { id: 'intro', text: 'You are Claude Code.', scope: 'shared' as const }

test('tells Claude the person sees the images, and names show_image when it is offered', async ($, on) => {
  on('prompt.compose', () => ({ sections: [INTRO] }))

  const plain = await $.prompt.compose({ ...COMPOSE, surfaces: ['terminal'], tools: ['Read'] })
  const offered = await $.prompt.compose({ ...COMPOSE, surfaces: ['terminal'], tools: ['Read', SHOW_TOOL] })

  expect(plain.sections.map(section => section.id)).toEqual(['intro', 'images:pictures'])
  expect(plain.sections[1]?.scope).toBe('session')
  expect(plain.sections[1]?.text).toMatch(/An image you read is one the person sees too/)
  expect(plain.sections[1]?.text).not.toContain(SHOW_TOOL)
  expect(offered.sections[1]?.text).toContain(SHOW_TOOL)
})

test('leaves the system prompt alone where the mod draws nothing', async ($, on) => {
  on('prompt.compose', () => ({ sections: [INTRO] }))

  const composed = await $.prompt.compose({ ...COMPOSE, surfaces: ['desktop'], tools: [] })

  expect(composed.sections).toEqual([INTRO])
})
