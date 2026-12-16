import type { EngineInterface, ImageSource } from 'claude-code'

import { MAX_IMAGE_BYTES, readPixels } from './decode'
import type { Decoded } from './decode'
import { renderCells, scalePixels } from './raster'
import { drawsPictures } from './sources'

export type Renderer = 'pixels' | 'symbols' | 'blocks'

export type Settings = { renderer: Renderer | 'auto'; maxColumns: number; maxRows: number }

// The narrowest a picture is drawn before the column limits apply.
export const MIN_COLUMNS = 8

export const cellCache = new Map<string, string>()

export const sentCache = new Map<string, ImageSource>()

export async function rendererFor($: EngineInterface, settings: Settings): Promise<Renderer> {
  if (settings.renderer !== 'auto') return settings.renderer
  const draws = drawsPictures({
    TERM: await $.env.get('TERM'),
    TERM_PROGRAM: await $.env.get('TERM_PROGRAM'),
    TMUX: await $.env.get('TMUX'),
    STY: await $.env.get('STY'),
    KITTY_WINDOW_ID: await $.env.get('KITTY_WINDOW_ID'),
    GHOSTTY_RESOURCES_DIR: await $.env.get('GHOSTTY_RESOURCES_DIR'),
    CLAUDE_CODE_FORCE_TERMINAL_IMAGES: await $.env.get('CLAUDE_CODE_FORCE_TERMINAL_IMAGES'),
    CLAUDE_CODE_SESSION_KIND: await $.env.get('CLAUDE_CODE_SESSION_KIND'),
  })
  return draws ? 'pixels' : 'symbols'
}

export async function cellsFor($: EngineInterface, picture: Decoded, columns: number, rows: number, renderer: Renderer) {
  const style = renderer === 'blocks' ? 'halves' : 'symbols'
  const key = `${picture.pixels}@${columns}x${rows}:${style}`
  if (!cellCache.has(key)) {
    const pixels = await readPixels($, picture.pixels, picture.format, picture.width, picture.height)
    if (pixels === undefined) return undefined
    cellCache.set(key, renderCells(pixels, columns, rows, style))
  }
  return cellCache.get(key)
}

const decodedSize = (base64: string) => Math.floor((base64.length * 3) / 4) - (base64.match(/=*$/)?.[0].length ?? 0)

/**
 * What an Image is sent. A file name draws only where the terminal can open
 * the file, so it goes only to a terminal on this machine. Elsewhere (over
 * ssh, or in tmux, where a client may be attached from another machine) the
 * picture's own bytes go: the PNG, past what one Image is sent its smaller
 * copy, or with none that fits, the small pixel copy.
 */
export async function sourceFor($: EngineInterface, picture: Decoded, local: boolean): Promise<ImageSource> {
  const named: ImageSource = { file: picture.png, format: 'png' }
  if (local) return named
  if (!sentCache.has(picture.png)) {
    const read = await $.fs.read(picture.fit ?? picture.png, { as: 'bytes' }).catch(() => undefined)
    const png = read === undefined ? undefined : (read as { base64: string }).base64
    let source: ImageSource = named
    if (png !== undefined && decodedSize(png) <= MAX_IMAGE_BYTES) {
      source = { png }
    } else {
      const pixels = await readPixels($, picture.pixels, picture.format, picture.width, picture.height)
      if (pixels !== undefined) source = { rgba: pixels.rgba.toBase64(), width: pixels.width, height: pixels.height }
    }
    sentCache.set(picture.png, source)
  }
  return sentCache.get(picture.png) ?? named
}

/**
 * What a thumbnail's Image is sent: the file's name where the terminal opens
 * it, else the small pixel copy shrunk to the thumbnail's own size (a cell
 * taken as 8x16 pixels), so a strip of them costs little of the tree's bytes.
 */
export async function thumbSource($: EngineInterface, picture: Decoded, size: { columns: number; rows: number }, local: boolean): Promise<ImageSource> {
  if (local) return sourceFor($, picture, local)
  const key = `${picture.pixels}@thumb${size.columns}x${size.rows}`
  if (!sentCache.has(key)) {
    const pixels = await readPixels($, picture.pixels, picture.format, picture.width, picture.height)
    if (pixels === undefined) return sourceFor($, picture, local)
    const small = scalePixels(pixels, Math.min(pixels.width, size.columns * 8), Math.min(pixels.height, size.rows * 16))
    sentCache.set(key, { rgba: small.rgba.toBase64(), width: small.width, height: small.height })
  }
  return sentCache.get(key)!
}
