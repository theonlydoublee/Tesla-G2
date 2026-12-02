/**
 * Car dashboard widget, drawn with the Even Hub container model.
 *
 * The glasses canvas is 576×288. The compact card is the right-hand
 * 352×288. A tap expands it to the full 576×288. Each view uses
 * 8 text containers and 4 images. Every image is at most 100×100.
 * The charge bar is four tiles because one image cannot span it.
 */

import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerProperty,
  ImageContainerProperty,
  ImageRawDataUpdate,
  OsEventTypeList,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk';

type Face = 'compact' | 'expanded';

const CARD_X = 224;
const CARD_W = 352;
const SCREEN_W = 576;
const SCREEN_H = 288;

const TEXT_COUNT = 8;
const IMAGE_COUNT = 4;

interface TileSpec {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: number;
  edge: 'first' | 'mid' | 'last';
  tick: boolean;
}

let bridge: EvenAppBridge;
let face: Face = 'compact';
let painting = false;
const tileBytes = new Map<string, number[]>();

function text(
  id: number,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  content: string,
  capture = false,
): TextContainerProperty {
  return new TextContainerProperty({
    xPosition: x,
    yPosition: y,
    width,
    height,
    borderWidth: capture ? 1 : 0,
    borderColor: capture ? 15 : 0,
    borderRadius: capture ? 10 : 0,
    paddingLength: capture ? 12 : 0,
    containerID: id,
    containerName: name,
    content,
    isEventCapture: capture ? 1 : 0,
  });
}

function compactTexts(): TextContainerProperty[] {
  const x = CARD_X;
  return [
    text(1, 'card', x, 0, CARD_W, SCREEN_H, 'Model Y', true),
    text(2, 'lock', x + 248, 14, 92, 36, 'Locked'),
    text(3, 'pct', x + 12, 48, 160, 40, '64%'),
    text(4, 'range', x + 180, 44, 156, 72, '168 mi\nrange'),
    text(5, 'meta', x + 12, 148, 328, 36, 'Charging' + ' '.repeat(37) + 'Home'),
    text(6, 'park', x + 12, 214, 104, 40, 'Parked'),
    text(7, 'cabin', x + 118, 206, 112, 72, '68 °F\ncabin'),
    text(8, 'eta', x + 232, 206, 108, 72, '1h 40m\n11 kW'),
  ];
}

function expandedTexts(): TextContainerProperty[] {
  return [
    text(1, 'card', 0, 0, SCREEN_W, SCREEN_H, 'Model Y', true),
    text(2, 'state', 348, 14, 212, 36, 'Parked · Locked'),
    text(3, 'pct', 16, 50, 180, 72, '64%\nbattery'),
    text(4, 'range', 200, 50, 180, 72, '168 mi\nrange'),
    text(5, 'eta', 388, 50, 172, 72, '1h 40m\nto 80%'),
    text(6, 'cabin', 16, 200, 184, 72, '68 °F cabin\n41 °F outside'),
    text(7, 'climate', 204, 200, 176, 72, 'Climate on\nset 72 °F'),
    text(8, 'rate', 384, 200, 176, 72, '11 kW\n24 mi/hr · Home'),
  ];
}

function tilesFor(which: Face): TileSpec[] {
  const wide = which === 'expanded';
  const width = wide ? 100 : 80;
  const height = 20;
  const y = wide ? 136 : 124;
  const x0 = wide ? 16 : CARD_X + 16;
  const fills = [1, 1, 0.56, 0];
  const edges: TileSpec['edge'][] = ['first', 'mid', 'mid', 'last'];
  return fills.map((fill, index) => ({
    id: 9 + index,
    name: `bar${index + 1}`,
    x: x0 + index * width,
    y,
    width,
    height,
    fill,
    edge: edges[index] ?? 'mid',
    tick: wide && index === 3,
  }));
}

function imageContainers(specs: TileSpec[]): ImageContainerProperty[] {
  return specs.map(
    (tile) =>
      new ImageContainerProperty({
        xPosition: tile.x,
        yPosition: tile.y,
        width: tile.width,
        height: tile.height,
        containerID: tile.id,
        containerName: tile.name,
      }),
  );
}

function drawTile(tile: TileSpec): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = tile.width;
  canvas.height = tile.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, tile.width, tile.height);
  ctx.fillStyle = '#fff';

  const rail = 2;
  ctx.fillRect(0, 0, tile.width, rail);
  ctx.fillRect(0, tile.height - rail, tile.width, rail);
  if (tile.edge === 'first') ctx.fillRect(0, 0, rail, tile.height);
  if (tile.edge === 'last') ctx.fillRect(tile.width - rail, 0, rail, tile.height);

  const innerLeft = tile.edge === 'first' ? rail + 1 : 0;
  const innerRight = tile.edge === 'last' ? tile.width - rail - 1 : tile.width;
  const fillWidth = Math.round((innerRight - innerLeft) * tile.fill);
  if (fillWidth > 0) {
    ctx.fillRect(innerLeft, rail + 1, fillWidth, tile.height - rail * 2 - 2);
  }

  if (tile.tick) {
    const tickX = Math.round(tile.width * 0.2);
    ctx.fillRect(tickX, 0, 2, tile.height);
  }

  return canvas;
}

function pngBytes(canvas: HTMLCanvasElement): Promise<number[]> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('charge bar tile did not encode'));
        return;
      }
      resolve(Array.from(new Uint8Array(await blob.arrayBuffer())));
    }, 'image/png');
  });
}

async function prepareTiles(): Promise<void> {
  const specs = [...tilesFor('compact'), ...tilesFor('expanded')];
  for (const tile of specs) {
    const key = `${tile.width}x${tile.height}:${tile.fill}:${tile.edge}:${tile.tick ? 1 : 0}`;
    if (!tileBytes.has(key)) {
      tileBytes.set(key, await pngBytes(drawTile(tile)));
    }
  }
}

function bytesFor(tile: TileSpec): number[] {
  const key = `${tile.width}x${tile.height}:${tile.fill}:${tile.edge}:${tile.tick ? 1 : 0}`;
  const bytes = tileBytes.get(key);
  if (!bytes) throw new Error(`missing tile ${key}`);
  return bytes;
}

async function show(which: Face, first: boolean): Promise<void> {
  const specs = tilesFor(which);
  const texts = which === 'compact' ? compactTexts() : expandedTexts();
  const images = imageContainers(specs);
  if (texts.length !== TEXT_COUNT || images.length !== IMAGE_COUNT) {
    throw new Error('widget exceeded the 8 text / 4 image budget');
  }

  const page = {
    containerTotalNum: TEXT_COUNT + IMAGE_COUNT,
    textObject: texts,
    imageObject: images,
  };

  if (first) {
    const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page));
    console.log('[widget] create', result);
  } else {
    const ok = await bridge.rebuildPageContainer(new RebuildPageContainer(page));
    console.log('[widget] rebuild', ok);
  }

  for (const tile of specs) {
    const sent = await bridge.updateImageRawData(
      new ImageRawDataUpdate({
        containerID: tile.id,
        containerName: tile.name,
        imageData: bytesFor(tile),
      }),
    );
    console.log('[widget] image', tile.name, sent);
  }

  console.log(`[widget] ${which}`);
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  face = params.get('state') === 'expanded' ? 'expanded' : 'compact';

  await prepareTiles();
  bridge = await waitForEvenAppBridge();

  bridge.onEvenHubEvent((event) => {
    const textEvent = event.textEvent;
    const sysEvent = event.sysEvent;
    const type = textEvent?.eventType ?? sysEvent?.eventType;
    console.log('[widget] event', textEvent?.containerName ?? '', String(type), sysEvent ? 'sys' : 'text');
    if (painting) return;
    const fromCard = Boolean(textEvent && textEvent.containerID === 1);
    const fromPad = Boolean(sysEvent) && !textEvent;
    const tapped = type === OsEventTypeList.CLICK_EVENT || type === undefined;
    if ((!fromCard && !fromPad) || !tapped) return;
    face = face === 'compact' ? 'expanded' : 'compact';
    painting = true;
    void show(face, false).finally(() => {
      painting = false;
    });
  });

  painting = true;
  try {
    await show(face, true);
  } finally {
    painting = false;
  }
  console.log('[widget] ready');
}

void main();
