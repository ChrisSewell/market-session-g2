// SDK container helpers + the paint pipeline. Every bridge write goes through one
// serial queue (the SDK forbids concurrent image sends, and a fast-tapping user can
// race rapid text upgrades) and is capped with a timeout so a flaky BLE hop can't wedge
// the UI. Adapted from g2-pawguard/src/glasses/containers.ts, plus list containers and
// SDK 0.0.16 text brightness (textColor 0–4).

import {
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerProperty,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ListContainerProperty,
  ListItemContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge, MenuContainerProperty, MenuItemProperty } from '@evenrealities/even_hub_sdk'
import { createSerial } from '../g2/serial'
import { WIDTH, BORDER_W, RADIUS, PAD } from './geometry'

const SAFE_PAINT_MS = 6000
const serial = createSerial()

export function withTimeout<T>(op: () => Promise<T>, label: string): Promise<T | undefined> {
  return serial<T | undefined>(() => {
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        console.warn(`${label} timed out`)
        resolve(undefined)
      }, SAFE_PAINT_MS)
    })
    return Promise.race([op(), timeout]).finally(() => clearTimeout(timer))
  })
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
  pad: number
}

export interface MakeTextOpts {
  id: number
  name: string
  box: Box
  content: string
  borderColor?: number
  borderWidth?: number
  capture?: boolean
  /** 0–4 text brightness (SDK 0.0.16). Omit for the device default (4). */
  textColor?: number
}

export function makeText(o: MakeTextOpts): TextContainerProperty {
  const bordered = (o.borderColor ?? 0) > 0
  return new TextContainerProperty({
    xPosition: o.box.x,
    yPosition: o.box.y,
    width: o.box.w,
    height: o.box.h,
    borderWidth: o.borderWidth ?? (bordered ? BORDER_W : 0),
    borderColor: o.borderColor ?? 0,
    borderRadius: RADIUS,
    paddingLength: o.box.pad,
    containerID: o.id,
    containerName: o.name,
    content: o.content,
    isEventCapture: o.capture ? 1 : 0,
    ...(o.textColor !== undefined ? { textColor: o.textColor } : {}),
  })
}

export function makeImage(o: { id: number; name: string; x: number; y: number; w: number; h: number }): ImageContainerProperty {
  return new ImageContainerProperty({
    xPosition: o.x,
    yPosition: o.y,
    width: o.w,
    height: o.h,
    containerID: o.id,
    containerName: o.name,
  })
}

/** Native firmware list (selection border + discrete scrolling done by the OS). */
export function makeList(o: { id: number; name: string; box: Box; items: string[]; borderColor?: number }): ListContainerProperty {
  const items = o.items.slice(0, 20).map((s) => s.slice(0, 60))
  return new ListContainerProperty({
    xPosition: o.box.x,
    yPosition: o.box.y,
    width: o.box.w,
    height: o.box.h,
    borderWidth: o.borderColor ? BORDER_W : 0,
    borderColor: o.borderColor ?? 0,
    borderRadius: RADIUS,
    paddingLength: o.box.pad,
    containerID: o.id,
    containerName: o.name,
    isEventCapture: 1,
    itemContainer: new ListItemContainerProperty({
      itemCount: items.length,
      itemWidth: o.box.w - 2 * o.box.pad - 2 * BORDER_W,
      isItemSelectBorderEn: 1,
      itemName: items,
    }),
  })
}

export interface Payload {
  text?: TextContainerProperty[]
  image?: ImageContainerProperty[]
  list?: ListContainerProperty[]
  /** Side menu (tap, then hold): replaced wholesale on every paint, so carry it each time. */
  menu?: { itemName: string; itemID: number }[]
}

let initialized = false

export async function paint(bridge: EvenAppBridge, opts: Payload): Promise<void> {
  const text = opts.text ?? []
  const image = opts.image ?? []
  const list = opts.list ?? []
  const payload = {
    containerTotalNum: text.length + image.length + list.length,
    textObject: text,
    imageObject: image,
    listObject: list,
    ...(opts.menu?.length ? { menuObject: new MenuContainerProperty({ menuItems: opts.menu.map((m) => new MenuItemProperty(m)) }) } : {}),
  }
  if (!initialized) {
    const result = await withTimeout(
      () => bridge.createStartUpPageContainer(new CreateStartUpPageContainer(payload)),
      'createStartUpPageContainer',
    )
    if (result === 0) {
      initialized = true
      return
    }
    // After a WebView reload the glasses may already hold a page, so create returns
    // "invalid": fall through to rebuild instead of wedging.
    if (result !== undefined) console.warn(`createStartUpPageContainer code ${result}; rebuilding instead`)
  }
  const ok = await withTimeout(() => bridge.rebuildPageContainer(new RebuildPageContainer(payload)), 'rebuildPageContainer')
  if (ok === false) {
    console.error('rebuildPageContainer returned false')
    return
  }
  initialized = true
}

/** In-place text update: no rebuild, no flicker. Use for live values. */
export async function upgradeText(bridge: EvenAppBridge, id: number, name: string, content: string): Promise<void> {
  await withTimeout(
    () =>
      bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: id, containerName: name, content, contentOffset: 0, contentLength: 0 }),
      ),
    'textContainerUpgrade',
  )
}

/** Push PNG bytes into an image container; false on failure (accents are additive). */
export async function pushImage(bridge: EvenAppBridge, id: number, name: string, data: Uint8Array): Promise<boolean> {
  if (data.length === 0) return false
  const t0 = performance.now()
  const s = await withTimeout(
    () => bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: id, containerName: name, imageData: data })),
    'updateImageRawData',
  )
  // Timing is logged so on-glasses runs re-calibrate the image budget (see LESSONS.md).
  console.info(`[ibkr] image ${name} ${data.length} B in ${Math.round(performance.now() - t0)} ms`)
  if (s !== undefined && String(s) !== 'success' && !String(s).endsWith('.success')) {
    console.warn(`updateImageRawData: ${s}`)
    return false
  }
  return true
}

export { WIDTH, PAD }
