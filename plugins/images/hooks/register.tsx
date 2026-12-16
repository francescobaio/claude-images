import type { EngineInterface, Register } from 'claude-code'

import { byKey, forgetHistory, listing, remember, startOver } from './catalog'
import { catalog, dirFor } from './decode'
import type { Settings } from './draw'
import { LIGHTBOX, clientMessage, drawLightbox, lightboxClosed, openLightbox, takeKey, wheel } from './pane'
import type { PadMessage } from './pad'
import { withPictures } from './rows'
import { SHOW_TOOL, absolute, imagesOf, isShown, rowKey, sentImages, typedPath } from './sources'
import type { Found } from './sources'
import type { TapMessage } from './tap'

// What the model is told, so it knows the person sees the pictures it reads.
const PICTURES_NOTE =
  "The person's terminal draws the images of this conversation in the transcript: the ones they paste, the ones a tool returns (a read of an image file, a screenshot) and the files sent to them. Each is drawn under its row with the caption `image N`, and `/image N` opens it larger. An image you read is one the person sees too: refer to it by its number, and never tell them it cannot be shown."

const SHOW_NOTE = ` To show them an image file without looking at it yourself, call ${SHOW_TOOL}.`

/** One picture of the prompt being submitted, its slices joined. */
async function submittedImage($: EngineInterface, id: string) {
  let data = ''
  let mediaType = 'image/png'
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const slice = await $.prompt.media({ id, offset })
    if (slice.unreadable !== undefined || slice.deny !== undefined) return undefined
    data += slice.base64
    mediaType = slice.mediaType
    offset = slice.next
  }
  return { mediaType, data }
}

/** Where a path the person or Claude gave points: `~` is the home directory, a relative one starts at the session's root. */
const whole = async ($: EngineInterface, path: string) =>
  absolute(path, await $.session.root().catch(() => ''), await $.env.get('HOME').catch(() => undefined))

async function answerImage($: EngineInterface, args: string) {
  const given = args.trim()
  const wanted = given.toLowerCase()
  if (wanted === 'list') return { text: listing() }

  // A file, by its path: shown in the lightbox and numbered like the rest.
  const file = typedPath(given)
  if (isShown(file)) {
    const path = await whole($, file)
    const key = `file:${path}`
    await remember($, key, [{ path }])
    const shown = byKey.get(key)?.at(-1)
    if (shown === undefined) return { text: `${path} could not be read as an image.` }
    void openLightbox($, shown.n)
    return { text: `${path} is image ${shown.n}, open in the lightbox. Esc closes it.` }
  }

  const latest = [...catalog].sort((a, b) => a.n - b.n).at(-1)
  const picture = wanted === '' || wanted === 'last' ? latest : catalog.find(one => String(one.n) === wanted.replace(/^#/, ''))
  if (picture === undefined) return { text: catalog.length === 0 ? listing() : `There is no image ${given}.\n${listing()}` }

  void openLightbox($, picture.n)
  return { text: `Image ${picture.n} is open in the lightbox. Esc closes it.` }
}

export const register: Register = (on, options) => {
  const renderer = String(options.renderer ?? 'auto')
  const settings: Settings = {
    renderer: renderer === 'pixels' || renderer === 'symbols' || renderer === 'blocks' ? renderer : 'auto',
    maxColumns: Math.max(1, Number(options.maxColumns ?? 64)),
    maxRows: Math.max(1, Number(options.maxRows ?? 22)),
  }

  on('session.start', async ($, e, next) => {
    forgetHistory()
    await $.command.register({
      name: 'image',
      description: 'Open an image of this conversation in a lightbox (/image 3, or /image for the latest), open an image file or the first page of a PDF (/image shot.png), or list them (/image list)',
      argumentHint: '[number|path|last|list]',
    })
    // Decodes are named by content, so a week-old one is only ever a leftover.
    const dir = await dirFor($)
    void $.process.run(['find', dir, '-type', 'f', '-mtime', '+7', '-delete']).catch(() => undefined)
    // Only where the mod draws: elsewhere the tool would show nothing.
    if (e.surface === 'terminal') {
      await $.tool.register({
        name: 'show_image',
        description:
          'Shows the person an image file (png, jpg, gif, webp, bmp, tiff, heic) or the first page of a PDF: it is drawn in the transcript under this call, numbered, and /image <number> opens it larger. Use it for a plot, a screenshot or a result they should look at; for several files, call it once for each. You do not see the picture; to look at it yourself, read the file instead.',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string', description: 'The image file, absolute or relative to the working directory.' } },
          required: ['path'],
        },
        isDeferred: false,
        isReadOnly: true,
        isConcurrencySafe: true,
      })
    }
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!e.surfaces.includes('terminal')) return composed
    const text = PICTURES_NOTE + (e.tools.includes(SHOW_TOOL) ? SHOW_NOTE : '')
    return { sections: [...composed.sections, { id: 'images:pictures', text, scope: 'session' }] }
  })

  on('tool.run', { tool: SHOW_TOOL }, async ($, e) => {
    const given = (e as { path?: unknown }).path
    if (typeof given !== 'string' || !isShown(given)) return { deny: 'show_image takes the path of an image file (png, jpg, gif, webp, bmp, tiff, heic) or of a PDF.' }
    const path = await whole($, given)
    await remember($, e.tool_use_id, [{ path }])
    const picture = byKey.get(e.tool_use_id)?.at(-1)
    if (picture === undefined) return { deny: `${path} could not be read as an image.` }
    const { width, height } = picture.original
    return { result: `Shown to the person as image ${picture.n} (${width}×${height}), under this call. /image ${picture.n} opens it.` }
  }).catch(() => ({ deny: 'show_image failed.' }))

  on('session.end', ($, e, next) => {
    forgetHistory()
    if (e.reason === 'clear') startOver()
    return next(e)
  })

  on('session.append', async ($, e, next) => {
    if (e.agentId === undefined) {
      const found = imagesOf(rowKey(e.uuid), e.message.content)
      const byRow = new Map<string, Found[]>()
      for (const one of found) byRow.set(one.key, [...(byRow.get(one.key) ?? []), one])
      await Promise.all([...byRow].map(([key, group]) => remember($, key, group)))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'SendUserFile' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined) {
      const paths = sentImages(ran.result)
      if (paths.length > 0) await remember($, e.tool_use_id, paths.map(path => ({ path })))
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'image' }, ($, e) => answerImage($, e.args))

  // A prompt typed mid-turn is stored as text alone: its pictures reach the
  // model but never session.append. Read them while it is being submitted and
  // file them under its text, which the row it draws as carries.
  on('prompt.submit', async ($, e, next) => {
    if (e.turnId !== undefined) {
      const sources = []
      for (const item of e.attachments ?? []) {
        if (item.type === 'image' && item.id !== undefined) {
          const read = await submittedImage($, item.id)
          if (read !== undefined) sources.push(read)
        }
      }
      if (sources.length > 0) await remember($, `prompt:${e.text.trim()}`, sources)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: LIGHTBOX }, ($, e) => drawLightbox($, e, settings))

  on('ui.message', async ($, e, next) => {
    await clientMessage($, e.data as PadMessage | TapMessage | undefined)
    return next(e)
  })

  // The keys of the pane, with no click on the picture: arrows, + and -.
  on('ui.key', { component: 'Pane', requestId: LIGHTBOX }, ($, e, next) => (takeKey($, e.key) ? {} : next(e)))

  // The pane itself never scrolls: the wheel and the scroll keys are the lightbox's.
  on('ui.scroll', { requestId: LIGHTBOX }, ($, e) => {
    if (e.origin.kind === 'person') wheel($, e.by, e.pointer)
    return {}
  })

  on('ui.close', ($, e, next) => {
    if (e.id === LIGHTBOX) lightboxClosed($)
    return next(e)
  })

  on('ui.render', { component: 'UserMessage' }, ($, e, next) =>
    withPictures($, e, next, settings, [rowKey(e.requestId)], e.props.text),
  )

  on('ui.render', { component: 'ToolResult' }, ($, e, next) =>
    withPictures($, e, next, settings, [e.props.tool_use_id]),
  )

  on('ui.render', { component: 'ToolGroup' }, ($, e, next) =>
    withPictures($, e, next, settings, e.props.calls.flatMap(call => (call.tool_use_id ? [call.tool_use_id] : []))),
  )
}
