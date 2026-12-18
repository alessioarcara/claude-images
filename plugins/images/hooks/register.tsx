import type { EngineInterface, Register } from 'claude-code'

import { byKey, forgetHistory, listing, nameOf, remember, startOver } from './catalog'
import { catalog, dirFor } from './decode'
import type { Settings } from './draw'
import { LIGHTBOX, clientMessage, drawLightbox, lightboxClosed, openLightbox, takeKey, wheel } from './pane'
import type { PadMessage } from './pad'
import { withPictures } from './rows'
import { IMAGE_FILE, SHOW_TOOL, absolute, fileSource, imagesOf, rowKey, sentImages, titleOf, typedPath } from './sources'
import type { Found } from './sources'
import type { TapMessage } from './tap'

// What the model is told, so it knows the person sees the pictures it reads.
const PICTURES_NOTE =
  "The person's terminal draws the images of this conversation in the transcript: the ones they paste, the ones a tool returns (a read of an image file, a screenshot) and the files sent to them. Each is drawn under its row with the caption `image N`, followed by its title when it has one, and `/image N` opens it larger. An image you read is one the person sees too: refer to it by its number, with its title when it has one, and never tell them it cannot be shown."

const SHOW_NOTE = ` To show them an image file without looking at it yourself, call ${SHOW_TOOL}, with a title that says what the picture is: a number alone tells them nothing.`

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
  if (IMAGE_FILE.test(file)) {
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
      description: 'Open an image of this conversation in a lightbox (/image 3, or /image for the latest), open an image file (/image shot.png), or list them (/image list)',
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
          'Shows the person an image file (png, jpg, gif, webp, bmp, tiff, heic): it is drawn in the transcript under this call, numbered and titled, and /image <number> opens it larger. Use it for a plot, a screenshot or a result they should look at; for several files, call it once for each, each with a title of its own. You do not see the picture; to look at it yourself, read the file instead.',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'The image file, absolute or relative to the working directory.' },
            title: {
              type: 'string',
              description:
                'What the picture shows, in a few words of the language the person writes in ("Loss by epoch", "Login page after the fix"). It is the caption under the picture and its name in the lightbox, which is how they tell one picture from another: say what sets this one apart, not "image" or the file name.',
            },
          },
          required: ['path', 'title'],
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
    if (typeof given !== 'string' || !IMAGE_FILE.test(given)) return { deny: 'show_image takes the path of an image file (png, jpg, gif, webp, bmp, tiff, heic).' }
    const path = await whole($, given)
    // A call without a title still shows its picture: an older conversation's calls have none.
    await remember($, e.tool_use_id, [fileSource(path, titleOf((e as { title?: unknown }).title))])
    const picture = byKey.get(e.tool_use_id)?.at(-1)
    if (picture === undefined) return { deny: `${path} could not be read as an image.` }
    return { result: `Shown to the person as ${nameOf(picture)}, under this call. /image ${picture.n} opens it.` }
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
