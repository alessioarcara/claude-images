import type { EngineInterface } from 'claude-code'

import { picturesFor } from './catalog'
import { onThisMachine } from './decode'
import { MIN_COLUMNS, cellsFor, rendererFor, sourceFor } from './draw'
import type { Settings } from './draw'
import { openLightbox } from './pane'
import { fitCells } from './raster'

/** A caption that opens its picture in the lightbox when pressed or clicked. */
function captionButton($: EngineInterface, Button: any, Text: any, n: number, caption: string) {
  return (
    <Button key={`open-${n}`} plain onPress={() => void openLightbox($, n)}>
      <Text dimColor>{caption}</Text>
    </Button>
  )
}

/** The engine's own row, with the pictures filed under `keys` drawn below it. */
export async function withPictures(
  $: EngineInterface,
  e: any,
  next: (e: any) => Promise<any>,
  settings: Settings,
  keys: string[],
  promptText?: string,
) {
  if (e.surface !== 'terminal') return next(e)
  const pictures = await picturesFor($, keys, promptText)
  const row = await next(e)
  if (pictures.length === 0) return row

  const { Box, Button, Image, Raster, Text } = $.ui.resolve(e)
  const renderer = await rendererFor($, settings)
  const local = renderer === 'pixels' && (await onThisMachine($))
  const room = Math.max(1, (e.viewport?.columns ?? 80) - 6)

  const drawn = []
  for (const picture of pictures) {
    const { width, height } = picture.original
    const natural = Math.max(MIN_COLUMNS, Math.ceil(width / 4))
    const { columns, rows } = fitCells(width, height, Math.min(settings.maxColumns, room, natural), settings.maxRows)
    const caption = `image ${picture.n} · ${width}×${height} · /image ${picture.n}`

    if (renderer === 'pixels') {
      drawn.push(
        <Box key={`picture-${picture.n}`} flexDirection="column" paddingLeft={2}>
          <Image key={`image-${picture.n}`} source={await sourceFor($, picture, local)} columns={columns} rows={rows} alt={`[${caption}]`} />
          {captionButton($, Button, Text, picture.n, caption)}
        </Box>,
      )
      continue
    }
    const cells = await cellsFor($, picture, columns, rows, renderer)
    drawn.push(
      <Box key={`picture-${picture.n}`} flexDirection="column" paddingLeft={2}>
        {cells === undefined ? (
          <Text dimColor>[image {picture.n} could not be read]</Text>
        ) : (
          <Raster key={`cells-${picture.n}`} columns={columns} rows={rows} cells={cells} />
        )}
        {captionButton($, Button, Text, picture.n, caption)}
      </Box>,
    )
  }

  return (
    <Box flexDirection="column">
      {row}
      {drawn}
    </Box>
  )
}
