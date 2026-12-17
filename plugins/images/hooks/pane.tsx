import type { EngineInterface, ImageSource } from 'claude-code'

import { DECODE_TIMEOUT_MS, CELL_SOURCE, catalog, magickIsHere, magickIsMissing, onThisMachine, pixelCache, readPixels, run } from './decode'
import type { Decoded, Picture } from './decode'
import { nameOf } from './catalog'
import { MIN_COLUMNS, cellCache, cellsFor, rendererFor, sentCache, sourceFor, thumbSource } from './draw'
import type { Settings } from './draw'
import { crispFactor, cropRect, fitView, navigatorBox, panBy, pointerAt, sentScale, step, thumbWindow, zoomAt } from './lightbox'
import type { Stage, View } from './lightbox'
import type { PadMessage } from './pad'
import { boxPixels, cropPixels, fitCells, renderCells, scalePixels } from './raster'
import type { Pixels } from './raster'
import type { TapMessage } from './tap'

// The lightbox pane, and how far a key or button zooms; a wheel tick zooms less.
export const LIGHTBOX = 'lightbox'

const ZOOM_STEP = 2

const WHEEL_STEP = 1.1

// Crops made so far, by path; a failed one is not kept, so it is tried again.
const cropsMade = new Map<string, Decoded>()

// The whole picture small, as the navigator shows it, kept for the picture open.
let overview: { key: string; pixels: Pixels } | undefined

// The one loop making crops, if it is running.
let working: Promise<void> | undefined

// The open lightbox: which picture and how it is viewed; the view a drag
// started from; where the picture sits in the pane, for the wheel.
let lightbox: { n: number; view: View } | undefined

let dragFrom: { gesture: number; view: View } | undefined

// The header takes the pane's first row.
let stage: Stage = { top: 1, left: 0, columns: 1, rows: 1 }

async function openInViewer($: EngineInterface, path: string) {
  for (const opener of ['open', 'xdg-open']) {
    if ((await run($, [opener, path])) !== undefined) return true
  }
  return false
}

/** Opens the lightbox at picture `n`. Call it before any await, so the pane is placed at any width. */
export function openLightbox($: EngineInterface, n: number) {
  lightbox = { n, view: fitView() }
  dragFrom = undefined
  const opened = $.ui.open({ id: LIGHTBOX, title: 'Images', focus: true, closeOnEscape: true, holdToasts: true, rows: 200, backgroundColor: 'transparent' })
  $.ui.invalidate('ui.render')
  return opened
}

/** Moves the lightbox, and resolves once the crop the new view needs is made. */
function changeLightbox($: EngineInterface, next: { n?: number; view?: View }) {
  if (lightbox === undefined) return Promise.resolve()
  lightbox = { ...lightbox, ...next }
  $.ui.invalidate('ui.render')
  return prepare($)
}

// The keys the lightbox takes while its pane holds the keyboard, as lightbox
// actions: the arrows, vim's h j k l beside them, and the toolbar's letters.
const KEYS: Record<string, string> = {
  left: 'left',
  right: 'right',
  h: 'left',
  l: 'right',
  j: 'pan-down',
  k: 'pan-up',
  up: 'pan-up',
  down: 'pan-down',
  '+': 'zoom-in',
  '=': 'zoom-in',
  '-': 'zoom-out',
  _: 'zoom-out',
  // Shift and + on an Italian keyboard.
  '*': 'zoom-in',
  '0': 'fit',
  n: 'next',
  p: 'previous',
  z: 'zoom-in',
  x: 'zoom-out',
  f: 'fit',
  w: 'pan-up',
  a: 'pan-left',
  s: 'pan-down',
  d: 'pan-right',
  v: 'viewer',
  q: 'close',
}

const PAN = 0.25

async function actLightbox($: EngineInterface, action: string) {
  if (lightbox === undefined) return
  const { view } = lightbox
  const numbers = catalog.map(picture => picture.n)
  switch (action) {
    // Left and right step through the pictures at fit, and pan a zoomed one.
    case 'left':
      return actLightbox($, view.zoom > 1 ? 'pan-left' : 'previous')
    case 'right':
      return actLightbox($, view.zoom > 1 ? 'pan-right' : 'next')
    case 'next':
    case 'previous':
      return changeLightbox($, { n: step(numbers, lightbox.n, action === 'next' ? 1 : -1), view: fitView() })
    case 'zoom-in':
      return changeLightbox($, { view: zoomAt(view, ZOOM_STEP) })
    case 'zoom-out':
      return changeLightbox($, { view: zoomAt(view, 1 / ZOOM_STEP) })
    case 'fit':
      return changeLightbox($, { view: fitView() })
    case 'pan-up':
      return changeLightbox($, { view: panBy(view, 0, -PAN) })
    case 'pan-down':
      return changeLightbox($, { view: panBy(view, 0, PAN) })
    case 'pan-left':
      return changeLightbox($, { view: panBy(view, -PAN, 0) })
    case 'pan-right':
      return changeLightbox($, { view: panBy(view, PAN, 0) })
    case 'viewer': {
      const picture = catalog.find(one => one.n === lightbox?.n)
      if (picture !== undefined) await openInViewer($, picture.png)
      return
    }
    default: {
      const n = Number(/^go-(\d+)$/.exec(action)?.[1])
      if (catalog.some(one => one.n === n)) return changeLightbox($, { n, view: fitView() })
      return
    }
    case 'close':
      lightbox = undefined
      $.ui.invalidate('ui.render')
      await dropCrops($)
      return $.ui.close({ id: LIGHTBOX })
  }
}

/** Removes the crops the lightbox made: a zoom or a pan writes a new one on every step. */
async function dropCrops($: EngineInterface) {
  const paths = [...cropsMade.values()].flatMap(crop => [crop.png, crop.pixels])
  cropsMade.clear()
  overview = undefined
  for (const key of [...cellCache.keys()]) if (key.includes('.crop-')) cellCache.delete(key)
  for (const path of paths) {
    pixelCache.delete(path)
    sentCache.delete(path)
  }
  await Promise.all(paths.map(path => $.fs.remove(path).catch(() => undefined)))
}

/**
 * Where the crop of `picture` for `view` goes, and the percentage it is scaled
 * by, for a stage `columns` wide: enlarged by nearest neighbour, so the
 * terminal's own scaling has no blur to add, and where its bytes are sent
 * (not `local`), kept to the pixels one Image has room for.
 */
function cropFor(picture: Picture, view: View, columns: number, local: boolean) {
  const rect = cropRect(view, picture.original.width, picture.original.height)
  const percent = local ? crispFactor(rect.width, columns) * 100 : sentScale(rect.width, rect.height, columns)
  const base = `${picture.png.replace(/\.png$/, '')}.crop-${rect.x}-${rect.y}-${rect.width}-${rect.height}-${percent}`
  return { rect, percent, base }
}

/** Makes the part of a picture a zoomed view shows, decoded like a picture of its own. */
async function makeCrop($: EngineInterface, picture: Picture, job: ReturnType<typeof cropFor>) {
  const { rect, percent, base } = job
  const argv = [
    'magick',
    picture.png,
    '-crop',
    `${rect.width}x${rect.height}+${rect.x}+${rect.y}`,
    '+repage',
    ...(percent > 100 ? ['-filter', 'point'] : []),
    ...(percent === 100 ? [] : ['-resize', `${percent}%`]),
    // Light compression: a crop is written on every zoom step.
    '-define',
    'png:compression-level=1',
    '-write',
    `png:${base}.png`,
    '-resize',
    `${CELL_SOURCE}x${CELL_SOURCE}>`,
    '-depth',
    '8',
    '-write',
    `rgba:${base}.rgba`,
    '-format',
    '%w %h',
    'info:',
  ]
  const ran = await $.process.run(argv, { timeoutMs: DECODE_TIMEOUT_MS }).catch(() => undefined)
  const [width = 0, height = 0] = ran?.exitCode === 0 ? ran.stdout.trim().split(/\s+/).map(Number) : []
  if (!(width > 0 && height > 0)) return undefined
  const crop: Decoded = { png: `${base}.png`, pixels: `${base}.rgba`, format: 'rgba', width, height, original: { width: rect.width, height: rect.height } }
  return crop
}

/**
 * Makes the crop the open view needs, one at a time, always for
 * the latest view: views passed while one was being made are skipped. Runs in
 * the input's own hook, never a render's, whose replacement would kill it.
 */
function prepare($: EngineInterface): Promise<void> {
  // Cleared once the loop has ended, never before it is set: a loop with
  // nothing to do ends at once.
  working ??= makeWanted($).finally(() => {
    working = undefined
  })
  return working
}

async function makeWanted($: EngineInterface) {
  let tried = ''
  for (;;) {
    const picture = lightbox === undefined ? undefined : catalog.find(one => one.n === lightbox?.n)
    if (lightbox === undefined || picture === undefined || lightbox.view.zoom <= 1 || !(await magickIsHere($))) return
    const crop = cropFor(picture, lightbox.view, stage.columns, await onThisMachine($))
    // Done, or this one just failed: the next input tries it again.
    if (cropsMade.has(crop.base) || crop.base === tried) return
    tried = crop.base
    const made = await makeCrop($, picture, crop)
    if (made !== undefined) cropsMade.set(crop.base, made)
    $.ui.invalidate('ui.render')
  }
}

const zoomLabel = (zoom: number) => (zoom === 1 ? 'fit' : `${Number(zoom.toFixed(1))}×`)

// A thumbnail's room inside its frame, and the frame's with its border and number.
// An odd height, so the arrows beside the frames sit on their middle row.
const THUMB = { columns: 12, rows: 5 }

const FRAME = { columns: THUMB.columns + 2, rows: THUMB.rows + 2 }

// The strip of thumbnails takes the frame and a row of numbers; the stage keeps at least this many rows.
const STRIP_ROWS = FRAME.rows + 1

const MIN_STAGE_ROWS = 8

// The columns between two of the key reminders under the picture.
const HINT_GAP = 3

/** The lightbox pane: a header, the picture with the pad over it, the strip of pictures and a key hint. */
export async function drawLightbox($: EngineInterface, e: any, settings: Settings) {
  const { Box, Button, Client, Image, Raster, Text } = $.ui.resolve(e)
  const picture = lightbox === undefined ? undefined : catalog.find(one => one.n === lightbox?.n)
  if (lightbox === undefined || picture === undefined) return <Text dimColor>No image open. /image lists them.</Text>

  const renderer = await rendererFor($, settings)
  const local = renderer === 'pixels' && (await onThisMachine($))
  const numbers = catalog.map(one => one.n).sort((a, b) => a - b)
  const bodyColumns = Math.max(8, Number(e.props?.bodyColumns ?? 80))
  const bodyRows = Number(e.props?.scroll?.bodyRows ?? 24)
  // The header and the hint take a row each; thumbnails where the pane is tall enough, else numbers.
  const thumbs = numbers.length > 1 && bodyRows - 2 - STRIP_ROWS >= MIN_STAGE_ROWS
  const stripRows = numbers.length > 1 ? (thumbs ? STRIP_ROWS : 1) : 0
  const room = { columns: bodyColumns, rows: Math.max(3, bodyRows - 2 - stripRows) }

  const { width, height } = picture.original
  // The stage is the whole picture at fit, never bigger than its own pixels
  // (a cell taken as 8x16); a zoomed view shows less of it in the same room.
  const { columns, rows } = fitCells(
    width,
    height,
    Math.min(room.columns, Math.max(MIN_COLUMNS, Math.ceil(width / 8))),
    Math.min(room.rows, Math.max(1, Math.ceil(height / 16))),
  )
  // Centred in its room, under the header's row.
  stage = { top: 1 + Math.floor((room.rows - rows) / 2), left: Math.floor((room.columns - columns) / 2), columns, rows }

  const zoomed = lightbox.view.zoom > 1
  // The crop this view needs once it is made. Till then the same part of the
  // small pixel copy stands in: blurred, but there at once, with no program run.
  const made = zoomed ? cropsMade.get(cropFor(picture, lightbox.view, columns, await onThisMachine($)).base) : undefined
  let preview: Pixels | undefined
  if (zoomed && made === undefined) {
    const pixels = await readPixels($, picture.pixels, picture.format, picture.width, picture.height)
    if (pixels !== undefined) preview = cropPixels(pixels, cropRect(lightbox.view, pixels.width, pixels.height))
  }
  const shown: Decoded = made ?? picture
  const alt = `[${nameOf(picture)}]`
  let body
  if (renderer === 'pixels') {
    const source: ImageSource =
      preview === undefined ? await sourceFor($, shown, local) : { rgba: preview.rgba.toBase64(), width: preview.width, height: preview.height }
    body = <Image key="lightbox-image" source={source} columns={columns} rows={rows} alt={alt} />
  } else {
    const cells =
      preview === undefined ? await cellsFor($, shown, columns, rows, renderer) : renderCells(preview, columns, rows, renderer === 'blocks' ? 'halves' : 'symbols')
    body = cells === undefined ? <Text dimColor>{alt}</Text> : <Raster key="lightbox-cells" columns={columns} rows={rows} cells={cells} />
  }

  // The navigator: in the stage's top right corner while zoomed in, real pixels only.
  let navigator
  if (zoomed && renderer === 'pixels' && columns >= 24) {
    // Drawn here from the small pixel copy, with no program run, so its box
    // moves with every step of a zoom or a pan; as bytes, which tmux draws too.
    const size = fitCells(width, height, Math.max(8, Math.round(columns / 4)), Math.max(3, Math.round(rows / 3)))
    const pixels = await readPixels($, picture.pixels, picture.format, picture.width, picture.height)
    if (pixels !== undefined) {
      const key = `${picture.pixels} ${size.columns}x${size.rows}`
      if (overview?.key !== key) overview = { key, pixels: scalePixels(pixels, Math.min(pixels.width, size.columns * 8), Math.min(pixels.height, size.rows * 16)) }
      const boxed = boxPixels(overview.pixels, navigatorBox(lightbox.view, overview.pixels.width, overview.pixels.height))
      navigator = (
        <Box position="absolute" top={0} right={0} borderStyle="round" borderColor="subtle">
          <Image key="navigator" source={{ rgba: boxed.rgba.toBase64(), width: boxed.width, height: boxed.height }} columns={size.columns} rows={size.rows} alt="[navigator]" />
        </Box>
      )
    }
  }

  const control = (key: string, hotkey: string, label: string, action = key) => (
    <Button key={key} hotkey={hotkey} plain onPress={() => actLightbox($, action)}>
      {label}
    </Button>
  )
  // The strip's arrows: the mark alone, centred on the thumbnails.
  const arrow = (key: string, action: string, label: string, rows: number) => (
    <Box flexDirection="column" height={rows} justifyContent="center">
      <Button key={key} plain onPress={() => actLightbox($, action)}>
        <Text color="subtle" bold>
          {label}
        </Text>
      </Button>
    </Box>
  )
  // Clickable, with no hotkey, so the terminal draws the label alone.
  const link = (key: string, action: string, label: string, current = false) => (
    <Button key={key} plain onPress={() => actLightbox($, action)}>
      <Text color={current ? 'claude' : 'subtle'} bold={current}>
        {label}
      </Text>
    </Button>
  )

  let strip
  if (thumbs) {
    // ❮ and ❯ take two columns each with their gaps; a frame and a gap fifteen.
    const shownNumbers = thumbWindow(numbers, picture.n, Math.max(1, Math.floor((room.columns - 4) / (FRAME.columns + 1))))
    const frames = []
    for (const n of shownNumbers) {
      const one = catalog.find(candidate => candidate.n === n)
      if (one === undefined) continue
      const size = fitCells(one.original.width, one.original.height, THUMB.columns, THUMB.rows)
      let thumb
      if (renderer === 'pixels') {
        thumb = <Image key={`thumb-${n}`} source={await thumbSource($, one, size, local)} columns={size.columns} rows={size.rows} alt={`[${n}]`} />
      } else {
        const cells = await cellsFor($, one, size.columns, size.rows, renderer)
        thumb = cells === undefined ? <Text dimColor>{`[${n}]`}</Text> : <Raster key={`thumb-${n}`} columns={size.columns} rows={size.rows} cells={cells} />
      }
      const current = n === picture.n
      frames.push(
        <Box key={`slot-${n}`} flexDirection="column" width={FRAME.columns}>
          <Box
            key={`frame-${n}`}
            flexDirection="row"
            width={FRAME.columns}
            height={FRAME.rows}
            borderStyle="round"
            borderColor={current ? 'claude' : 'subtle'}
            borderDimColor={!current}
            justifyContent="center"
            alignItems="center"
          >
            <Box width={size.columns} height={size.rows}>
              {thumb}
              {/* A click on a thumbnail opens it. Real pixels only: a Client over a Raster blanks it. */}
              {renderer === 'pixels' && !current && (
                <Box position="absolute" top={0} left={0}>
                  <Client key={`tap-${n}`} module="./tap.tsx" width={size.columns} height={size.rows} props={{ n, columns: size.columns, rows: size.rows }} />
                </Box>
              )}
            </Box>
          </Box>
          <Box flexDirection="row" width={FRAME.columns} justifyContent="center">
            {link(`go-${n}`, `go-${n}`, String(n), current)}
          </Box>
        </Box>,
      )
    }
    strip = (
      <Box flexDirection="row" justifyContent="center" alignItems="flex-start" columnGap={1} width={room.columns}>
        {arrow('strip-previous', 'previous', '❮', FRAME.rows)}
        {frames}
        {arrow('strip-next', 'next', '❯', FRAME.rows)}
      </Box>
    )
  } else if (numbers.length > 1) {
    const shownNumbers = thumbWindow(numbers, picture.n, 9)
    strip = (
      <Box flexDirection="row" justifyContent="center" columnGap={2} width={room.columns}>
        {arrow('strip-previous', 'previous', '❮', 1)}
        {shownNumbers[0] !== numbers[0] && <Text dimColor>…</Text>}
        {shownNumbers.map(n => link(`go-${n}`, `go-${n}`, String(n), n === picture.n))}
        {shownNumbers.at(-1) !== numbers.at(-1) && <Text dimColor>…</Text>}
        {arrow('strip-next', 'next', '❯', 1)}
      </Box>
    )
  }

  const zoomNote = zoomed && magickIsMissing() ? ' · zoom needs ImageMagick' : ''
  // The keys worth a reminder, the most useful first: where the pane is narrow the row loses them from its end.
  const hints: [keys: string, does: string][] = [
    ['+ −', 'zoom'],
    ['esc', 'close'],
    ['0', 'fit'],
    ['^x tab', 'chat'],
    ['v', 'open'],
  ]
  if (zoomed) hints.unshift(['←↓↑→ hjkl', 'pan'])
  else if (numbers.length > 1) hints.unshift(['←→ h l', 'step'])
  const hintColumns = () => hints.reduce((sum, [keys, does]) => sum + keys.length + 1 + does.length, 0) + HINT_GAP * (hints.length - 1)
  while (hints.length > 1 && hintColumns() > room.columns) hints.pop()

  return (
    <Box flexDirection="column" width={room.columns}>
      <Box flexDirection="row" justifyContent="space-between" width={room.columns}>
        <Box flexDirection="row" columnGap={2}>
          <Text bold>{`image ${picture.n} of ${catalog.length}`}</Text>
          {picture.title !== undefined && <Text>{picture.title}</Text>}
          <Text dimColor>{`${width}×${height}`}</Text>
        </Box>
        <Box flexDirection="row" columnGap={2}>
          {preview !== undefined && (
            <Text dimColor italic>
              sharpening…
            </Text>
          )}
          <Text color={zoomed ? 'claude' : 'subtle'} bold={zoomed}>
            {`${zoomLabel(lightbox.view.zoom)}${zoomNote}`}
          </Text>
        </Box>
      </Box>
      <Box flexDirection="column" justifyContent="center" alignItems="center" width={room.columns} height={room.rows}>
        <Box key="stage" width={columns} height={rows}>
          {body}
          {navigator}
          {/* The pad takes clicks, drags and keys over real pixels. Over block
              symbols it would blank them, so there the wheel and hotkeys drive. */}
          {renderer === 'pixels' && (
            <Box position="absolute" top={0} left={0}>
              <Client key="pad" module="./pad.tsx" width={columns} height={rows} props={{ columns, rows }} />
            </Box>
          )}
        </Box>
      </Box>
      {strip}
      <Box flexDirection="row" justifyContent="center" columnGap={HINT_GAP} width={room.columns}>
        {hints.map(([keys, does]) => (
          <Box key={`hint-${does}`} flexDirection="row" columnGap={1}>
            <Text bold>{keys}</Text>
            <Text dimColor>{does}</Text>
          </Box>
        ))}
      </Box>
      <Box display="none">
        {control('previous', 'p', 'prev')}
        {control('next', 'n', 'next')}
        {control('zoom-out', 'x', 'zoom out')}
        {control('zoom-in', 'z', 'zoom in')}
        {control('fit', 'f', 'fit')}
        {control('viewer', 'v', 'viewer')}
        {control('pan-up', 'w', 'up')}
        {control('pan-left', 'a', 'left')}
        {control('pan-down', 's', 'down')}
        {control('pan-right', 'd', 'right')}
        {control('plus', '+', 'zoom in', 'zoom-in')}
        {control('equals', '=', 'zoom in', 'zoom-in')}
        {control('star', '*', 'zoom in', 'zoom-in')}
        {control('minus', '-', 'zoom out', 'zoom-out')}
        {control('underscore', '_', 'zoom out', 'zoom-out')}
        {control('vim-left', 'h', 'left', 'left')}
        {control('vim-down', 'j', 'down', 'pan-down')}
        {control('vim-up', 'k', 'up', 'pan-up')}
        {control('vim-right', 'l', 'right', 'right')}
        {control('fit-0', '0', 'fit', 'fit')}
        {control('close', 'q', 'close')}
      </Box>
    </Box>
  )
}

/** What the pad over the picture or a thumbnail's tap posted: a key, a drag, or a picture to open. */
export async function clientMessage($: EngineInterface, data: PadMessage | TapMessage | undefined) {
  if (data?.type === 'tap' && catalog.some(one => one.n === data.n)) changeLightbox($, { n: data.n, view: fitView() })
  const action = data?.type === 'key' ? KEYS[data.key] : undefined
  if (action !== undefined) await actLightbox($, action)
  if (data?.type === 'drag' && lightbox !== undefined) {
    if (dragFrom?.gesture !== data.gesture) dragFrom = { gesture: data.gesture, view: lightbox.view }
    changeLightbox($, { view: panBy(dragFrom.view, data.dx, data.dy) })
    if (data.done) dragFrom = undefined
  }
}

/**
 * A key pressed while the pane holds the keyboard; true when the lightbox
 * takes it. The engine waits 50 ms for the answer, so the crop a key asks for
 * is not awaited. A letter with no use here is taken too: passed on, it would
 * be typed at the prompt and take the keyboard with it. Escape is the engine's.
 */
export function takeKey($: EngineInterface, key: string) {
  if (lightbox === undefined) return false
  const action = KEYS[key]
  if (action === undefined) return key.length === 1
  if (action === 'close') return false
  void actLightbox($, action)
  return true
}

/**
 * The wheel or trackpad over the picture zooms about the pointer; the scroll
 * keys, which carry no pointer, step through the pictures.
 */
export function wheel($: EngineInterface, by: number, pointer: { column: number; row: number } | undefined) {
  if (lightbox === undefined) return
  if (pointer === undefined) void actLightbox($, by < 0 ? 'previous' : 'next')
  else changeLightbox($, { view: zoomAt(lightbox.view, WHEEL_STEP ** -by, pointerAt(pointer, stage)) })
}

/** The pane was closed, by the person or the engine. */
export function lightboxClosed($: EngineInterface) {
  lightbox = undefined
  dragFrom = undefined
  void dropCrops($)
}
