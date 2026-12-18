import type { EngineInterface } from 'claude-code'

import { byContent, catalog, decode } from './decode'
import type { Picture } from './decode'
import { historyIndex } from './sources'
import type { Source } from './sources'

export const byKey = new Map<string, Picture[]>()

type History = { index: Map<string, Source[]>; numbers: Map<string, number>; count: number }

let history: Promise<History> | undefined

// Images met after the loaded conversation's own, numbered after them.
let added = 0

// What a picture is, whichever read of the conversation it came from.
const sourceKey = (source: Source) => ('data' in source ? source.data : `file:${source.path}`)

/** Every image of the conversation as loaded, numbered in the order it holds them. */
async function loadHistory($: EngineInterface): Promise<History> {
  const messages = await $.session.messages({ as: 'api' }).catch(() => [])
  const cwd = await $.session.root().catch(() => '')
  const home = await $.env.get('HOME').catch(() => undefined)
  const index = historyIndex(messages, cwd, home)
  const numbers = new Map<string, number>()
  for (const sources of index.values()) {
    for (const source of sources) if (!numbers.has(sourceKey(source))) numbers.set(sourceKey(source), numbers.size + 1)
  }
  return { index, numbers, count: numbers.size }
}

async function historyFor($: EngineInterface) {
  history ??= loadHistory($)
  return history
}

/**
 * Decodes a row's pictures and files them under the key the row is drawn by:
 * one the loaded conversation holds keeps its number there, a new one is
 * numbered after them, in the order the row holds them.
 */
export async function remember($: EngineInterface, key: string, sources: Source[], known?: History) {
  const { numbers, count } = known ?? (await historyFor($))
  const jobs: Promise<Picture | undefined>[] = []
  for (const source of sources) {
    const { job } = await decode($, source, () => numbers.get(sourceKey(source)) ?? count + ++added)
    jobs.push(job)
  }
  const decoded = await Promise.all(jobs)
  // A file shown again under another title takes the later one: a picture has one number, so one title.
  decoded.forEach((picture, at) => {
    const source = sources[at]
    if (picture !== undefined && source !== undefined && 'path' in source && source.title !== undefined) picture.title = source.title
  })
  const filed = byKey.get(key) ?? []
  const fresh = decoded.filter((picture): picture is Picture => picture !== undefined && !filed.includes(picture))
  if (fresh.length > 0) byKey.set(key, [...filed, ...fresh])
}

/** The pictures drawn under these keys: seen live, or found in a loaded conversation. */
export async function picturesFor($: EngineInterface, keys: string[], promptText?: string) {
  const pictures: Picture[] = []
  for (const key of keys) {
    if (!byKey.has(key)) {
      const loaded = await historyFor($)
      const typed = promptText === undefined ? undefined : `prompt:${promptText.trim()}`
      // A prompt typed mid-turn: its pictures were filed by text when it was submitted.
      const submitted = typed === undefined ? undefined : byKey.get(typed)
      if (submitted !== undefined) byKey.set(key, submitted)
      const sources = submitted === undefined ? (loaded.index.get(key) ?? (typed === undefined ? undefined : loaded.index.get(typed))) : undefined
      if (sources !== undefined) await remember($, key, sources, loaded)
    }
    for (const picture of byKey.get(key) ?? []) if (!pictures.includes(picture)) pictures.push(picture)
  }
  return pictures
}

/** What a picture is called wherever it is named: its number, its title when it has one, its size. */
export const nameOf = (picture: Picture) =>
  [`image ${picture.n}`, ...(picture.title === undefined ? [] : [picture.title]), `${picture.original.width}×${picture.original.height}`].join(' · ')

export const listing = () =>
  catalog.length === 0
    ? 'No images in this conversation yet.'
    : [
        ...[...catalog].sort((a, b) => a.n - b.n).map(nameOf),
        'Open one with /image <number>, or /image for the latest.',
      ].join('\n')

/** Forgets the conversation as it was loaded, so the next row reads it again. */
export const forgetHistory = () => {
  history = undefined
}

/** Starts the numbering over, as a cleared conversation does; the decodes on disk stay. */
export function startOver() {
  added = 0
  catalog.length = 0
  byKey.clear()
  byContent.clear()
}
