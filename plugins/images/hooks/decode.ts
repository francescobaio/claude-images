import type { EngineInterface } from 'claude-code'

import { decodeBmp } from './bmp'
import type { Pixels } from './raster'
import { PDF_FILE } from './sources'
import type { Source } from './sources'

/** A picture decoded to disk: a full-size PNG and a small pixel copy for cells. */
export type Decoded = {
  png: string
  pixels: string
  format: 'rgba' | 'bmp'
  /** The pixel copy's size. */
  width: number
  height: number
  /** The picture's own size. */
  original: { width: number; height: number }
  /** A smaller PNG of the whole picture, made when `png` is past what an Image takes as bytes. */
  fit?: string
}

export type Picture = Decoded & { n: number }

// The pixel copy kept for cells: 480 across covers 120 columns of symbols.
export const CELL_SOURCE = '480'

export const DECODE_TIMEOUT_MS = 20_000

// A PDF is shown by its first page. ImageMagick draws it at this many pixels
// an inch, since its own 72 leave small print unreadable; sips at most this
// many pixels a side.
const PAGE_DENSITY = '200'

const PAGE_PIXELS = '2000'

const isPage = (source: Source) => 'path' in source && PDF_FILE.test(source.path)

const MAX_DECODES = 3

// The most bytes one Image is sent. A tree's Images take 2 MiB together, so
// this leaves half a MiB for the lightbox's navigator and thumbnails.
export const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024

// Every picture this load has decoded, numbered in the order it met them.
export const catalog: Picture[] = []

export const byContent = new Map<string, Promise<Picture | undefined>>()

export const pixelCache = new Map<string, Pixels | null>()

let cacheDir: string | undefined

let hasMagick: boolean | undefined

let decoding = 0

const queued: (() => void)[] = []

const digest = async (text: string) => {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash).slice(0, 12), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Runs `work` once fewer than MAX_DECODES decodes are running. */
const limited = async <T,>(work: () => Promise<T>): Promise<T> => {
  while (decoding >= MAX_DECODES) await new Promise<void>(resolve => queued.push(resolve))
  decoding++
  try {
    return await work()
  } finally {
    decoding--
    queued.shift()?.()
  }
}

/** A command's stdout when it ran and exited 0; undefined otherwise. */
export async function run($: EngineInterface, argv: string[], stdin?: string) {
  const init = stdin === undefined ? { timeoutMs: DECODE_TIMEOUT_MS } : { stdin, timeoutMs: DECODE_TIMEOUT_MS }
  const ran = await $.process.run(argv, init).catch(() => undefined)
  return ran?.exitCode === 0 ? ran.stdout : undefined
}

export async function dirFor($: EngineInterface) {
  if (cacheDir !== undefined) return cacheDir
  const tmp = ((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/+$/, '')
  const dir = `${tmp}/claude-images`
  // The person's alone: it holds what they pasted. An older one is narrowed too.
  await run($, ['mkdir', '-p', '-m', '700', dir])
  await run($, ['chmod', '700', dir])
  cacheDir = dir
  return dir
}

/** What names a picture's content: its bytes, or a file's path, size and age. */
async function contentId($: EngineInterface, source: Source) {
  if ('data' in source) return digest(source.data)
  const stat = await $.fs.stat(source.path).catch(() => undefined)
  if (stat?.kind !== 'file') return undefined
  return digest(`${source.path}\n${stat.size}\n${stat.mtimeMs}`)
}

/** A decode an earlier load left on disk, when its files are still there. */
async function cached($: EngineInterface, base: string): Promise<Decoded | undefined> {
  const text = await $.fs.read(`${base}.json`).catch(() => undefined)
  if (typeof text !== 'string') return undefined
  try {
    const decoded = JSON.parse(text) as Decoded
    return (await $.fs.exists(decoded.pixels)) && (await $.fs.exists(decoded.png)) ? decoded : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether ImageMagick 7 is installed, asked once. A decode that fails or runs
 * out of time says nothing about that, so it never turns ImageMagick off.
 */
export async function magickIsHere($: EngineInterface) {
  hasMagick ??= (await run($, ['magick', '-version'])) !== undefined
  return hasMagick
}

/** Decodes with ImageMagick: a PNG of the whole picture, and raw RGBA at most 480 across. */
async function withMagick($: EngineInterface, base: string, source: Source): Promise<Decoded | undefined> {
  if (!(await magickIsHere($))) return undefined
  // ImageMagick 7.1.2 refuses `inline:-` (a data URI on stdin) as a policy
  // error, so pasted bytes go through a file. GNU and macOS base64 both take -d.
  const input = 'data' in source ? `${base}.src` : source.path
  if ('data' in source && (await run($, ['sh', '-c', 'base64 -d >"$1"', 'sh', input], source.data)) === undefined) {
    return undefined
  }
  // A PDF's first page is read alone, since every page named is drawn before
  // -delete drops the rest, and on white paper, since a page has no
  // background of its own and dark print is lost on a dark terminal.
  const read = isPage(source) ? ['-density', PAGE_DENSITY, `${input}[0]`, '-background', 'white', '-alpha', 'remove', '-alpha', 'off'] : [input]
  const argv = [
    'magick', ...read, '-delete', '1--1', '-auto-orient',
    '-print', '%w %h ', '-write', `png:${base}.png`,
    '-resize', `${CELL_SOURCE}x${CELL_SOURCE}>`, '-depth', '8', '-write', `rgba:${base}.rgba`,
    '-format', '%w %h', 'info:',
  ]
  const printed = await run($, argv)
  if (printed === undefined) return undefined

  const [originalWidth = 0, originalHeight = 0, width = 0, height = 0] = printed.trim().split(/\s+/).map(Number)
  if (!(width > 0 && height > 0)) return undefined
  return {
    png: `${base}.png`,
    pixels: `${base}.rgba`,
    format: 'rgba',
    width,
    height,
    original: { width: originalWidth || width, height: originalHeight || height },
  }
}

/** Decodes with macOS's own sips: a PNG of the whole picture, and a BMP at most 480 across. */
async function withSips($: EngineInterface, base: string, source: Source): Promise<Decoded | undefined> {
  let input = 'data' in source ? `${base}.src` : source.path
  if ('data' in source && (await run($, ['/usr/bin/base64', '-D', '-o', input], source.data)) === undefined) {
    return undefined
  }
  // sips draws a PDF's first page at the size asked for, and as a JPEG it has
  // the white paper its PNG of a page lacks. The rest is decoded from that.
  const page = isPage(source) ? `${base}.page.jpg` : undefined
  if (page !== undefined) {
    const drawn = await run($, ['/usr/bin/sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', 'best', '-Z', PAGE_PIXELS, input, '--out', page])
    if (drawn === undefined) return undefined
    input = page
  }
  const size = await run($, ['/usr/bin/sips', '-g', 'pixelWidth', '-g', 'pixelHeight', input])
  const png = await run($, ['/usr/bin/sips', '-s', 'format', 'png', input, '--out', `${base}.png`])
  const bmp = await run($, ['/usr/bin/sips', '-s', 'format', 'bmp', '-Z', CELL_SOURCE, input, '--out', `${base}.bmp`])
  if (page !== undefined) await $.fs.remove(page).catch(() => undefined)
  if (size === undefined || png === undefined || bmp === undefined) return undefined

  const pixels = await readPixels($, `${base}.bmp`, 'bmp', 0, 0)
  if (pixels === undefined) return undefined
  const originalWidth = Number(/pixelWidth:\s*(\d+)/.exec(size)?.[1] ?? pixels.width)
  const originalHeight = Number(/pixelHeight:\s*(\d+)/.exec(size)?.[1] ?? pixels.height)
  return {
    png: `${base}.png`,
    pixels: `${base}.bmp`,
    format: 'bmp',
    width: pixels.width,
    height: pixels.height,
    original: { width: originalWidth, height: originalHeight },
  }
}

export async function readPixels($: EngineInterface, path: string, format: 'rgba' | 'bmp', width: number, height: number) {
  if (!pixelCache.has(path)) {
    const read = await $.fs.read(path, { as: 'bytes' }).catch(() => undefined)
    const bytes = read === undefined ? undefined : Uint8Array.fromBase64((read as { base64: string }).base64)
    const pixels =
      bytes === undefined ? null
      : format === 'bmp' ? decodeBmp(bytes)
      : bytes.length === width * height * 4 ? { width, height, rgba: bytes }
      : null
    pixelCache.set(path, pixels)
  }
  return pixelCache.get(path) ?? undefined
}

/** Whether the terminal surely runs on this machine: not over ssh, not in tmux or screen. */
export async function onThisMachine($: EngineInterface) {
  const elsewhere = [
    await $.env.get('TMUX'),
    await $.env.get('STY'),
    await $.env.get('SSH_CONNECTION'),
    await $.env.get('SSH_CLIENT'),
  ]
  return !elsewhere.some(Boolean)
}

/**
 * The decode with a smaller PNG beside it, where the terminal is sent bytes
 * and the PNG is past what one Image is sent: a PNG's size follows its
 * pixel count, so the copy keeps the share of the pixels that fits, less a fifth.
 */
async function fitted($: EngineInterface, base: string, decoded: Decoded): Promise<Decoded> {
  if (decoded.fit !== undefined || (await onThisMachine($)) || !(await magickIsHere($))) return decoded
  const stat = await $.fs.stat(decoded.png).catch(() => undefined)
  if (stat === undefined || stat.size <= MAX_IMAGE_BYTES) return decoded
  const percent = Math.floor(100 * Math.sqrt((MAX_IMAGE_BYTES * 0.8) / stat.size))
  const fit = `${base}.fit.png`
  return (await run($, ['magick', decoded.png, '-resize', `${percent}%`, `png:${fit}`])) === undefined ? decoded : { ...decoded, fit }
}

async function produce($: EngineInterface, id: string, source: Source, n: number): Promise<Picture | undefined> {
  const base = `${await dirFor($)}/${id}`
  const reused = await cached($, base)
  const made = reused ?? (await withMagick($, base, source)) ?? (await withSips($, base, source))
  if (made === undefined) return undefined
  // The bytes written to a file for the decoders have served.
  if (reused === undefined && 'data' in source) await $.fs.remove(`${base}.src`).catch(() => undefined)
  const decoded = await fitted($, base, made)
  if (decoded !== reused) await $.fs.write(`${base}.json`, JSON.stringify(decoded)).catch(() => undefined)

  const picture = { ...decoded, n }
  catalog.push(picture)
  return picture
}

/** Starts decoding a picture once per content, however many rows show it; `numberOf` names a new one. */
export async function decode($: EngineInterface, source: Source, numberOf: () => number) {
  const id = await contentId($, source)
  if (id === undefined) return { job: Promise.resolve(undefined) }
  let job = byContent.get(id)
  if (job === undefined) {
    const n = numberOf()
    job = limited(() => produce($, id, source, n)).catch(() => undefined)
    byContent.set(id, job)
  }
  return { job }
}

/** Whether ImageMagick was looked for and is not installed. */
export const magickIsMissing = () => hasMagick === false
