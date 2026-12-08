import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {Locator, Page} from 'playwright'
import {createCamera, shotExpression} from './camera.js'
import {createDirector, type Director, type Point, type Region} from './director.js'
import {probeDimensions, runFfmpeg} from './ffmpeg.js'
import {DEFAULT_CLIP_BOUNDS_MS, resolvePace, type PaceConfig} from './pacing.js'
import type {PointerOverlayOptions} from './pointer.js'
import {
	createRecordingTimeline,
	type RecordingMarker,
	type RecordingOmission,
	type RecordingTimeline,
} from './timeline.js'

export type OutputFormat = 'mp4' | 'webm' | 'poster'

export interface ScreencastOptions {
	/** Directory where output files (`<name>.mp4`, `<name>.webm`, `<name>.webp`) are written. */
	outputDir: string
	/** Base filename without extension. */
	name: string
	/** Output formats to encode (default: `['mp4', 'poster']`). */
	formats?: OutputFormat[]
	/** Delivered video width in pixels (default: `1920`). Height preserves viewport aspect ratio. */
	outputWidth?: number
	/** Output frame rate (default: `30`). */
	fps?: number
	/** Loop crossfade duration in ms (`0` disables crossfade; defaults to `pace.loopCrossfade`). */
	loopCrossfadeMs?: number
	/** Duration guardrail `[minMs, maxMs]` (default: `[12_000, 45_000]`; `null` disables). */
	boundsMs?: readonly [number, number] | null
	/** Per-recording pacing overrides merged onto `DEFAULT_PACE`. */
	pace?: Partial<PaceConfig>
	/** Pointer SVG / ring appearance overrides. */
	pointer?: PointerOverlayOptions
	/** Opening & closing pointer rest position. */
	startPoint?: Point
	/** Optional externally-created director (reuses its camera and timeline if provided). */
	director?: Director
	/** Optional externally-created timeline (otherwise a fresh one is created per recording). */
	timeline?: RecordingTimeline
	/** H.264 CRF for MP4 output (default: `20`). */
	mp4Crf?: number
	/** VP9 CRF for WebM output (default: `33`). */
	webmCrf?: number
	/** WebP quality for poster output (default: `82`). */
	posterQuality?: number
	/** CDP JPEG quality for raw captured frames (default: `95`). */
	captureQuality?: number
}

export interface ScreencastResult {
	/** Path to encoded H.264 MP4, if `'mp4'` was requested. */
	mp4?: string
	/** Path to encoded VP9 WebM, if `'webm'` was requested. */
	webm?: string
	/** Path to frame-0 WebP poster, if `'poster'` was requested. */
	poster?: string
	/** Encoded video width in pixels. */
	width: number
	/** Encoded video height in pixels. */
	height: number
	/** Retained editorial duration in seconds. */
	durationSec: number
	/** Total CDP frames retained (excluding omitted intervals). */
	frameCount: number
	/** All editorial omissions recorded via `timeline.omitWhile`. */
	omissions: RecordingOmission[]
	/** All editorial markers recorded via `timeline.mark`. */
	markers: RecordingMarker[]
}

export interface StillOptions {
	/** Output file path (e.g. `out/positions.webp`). */
	outputPath: string
	/** Optional focus target for context-preserving overscan. Omit for full viewport. */
	focus?: Locator | Region
	/** Maximum overscan zoom factor (default: `1.35`). Ignored when `detail: true`. */
	maxScale?: number
	/** When `true`, captures a tight detail crop of `focus` without overscan clamping. */
	detail?: boolean
	/** WebP quality (default: `88`). */
	quality?: number
	/** CSS selector for custom scrollbar elements to hide before capture. */
	hideScrollbarsSelector?: string
}

export interface StillResult {
	path: string
	width: number
	height: number
}

interface CapturedFrame {
	file: string
	atSec: number
}

/**
 * Default max zoom for stills (`1.35x`): the frame never shows less than 1/1.35
 * of the app window per axis so surrounding navigation and context remain visible.
 */
export const DEFAULT_MAX_STILL_ZOOM = 1.35

/**
 * Overscans a focus region into a viewport-shaped crop window clamped to `maxScale`
 * and kept inside the viewport bounds so navigation and surrounding UI remain visible.
 */
export function overscan(
	focus: Region,
	viewport: {width: number; height: number},
	maxScale = DEFAULT_MAX_STILL_ZOOM,
): Region {
	const aspect = viewport.width / viewport.height
	let width = Math.max(viewport.width / maxScale, focus.width, focus.height * aspect)
	width = Math.min(width, viewport.width)
	const height = Math.min(viewport.height, width / aspect)
	const x = Math.max(0, Math.min(viewport.width - width, focus.x + (focus.width - width) / 2))
	const y = Math.max(0, Math.min(viewport.height - height, focus.y + (focus.height - height) / 2))
	return {
		x: Math.round(x),
		y: Math.round(y),
		width: Math.round(width),
		height: Math.round(height),
	}
}

/**
 * Records a Playwright page through the Chrome DevTools Protocol screencast at full
 * device scale, applies stateful FFmpeg `zoompan` camera moves and an optional seamless
 * loop crossfade, and encodes the requested output formats (`mp4`, `webm`, `poster`).
 */
export async function recordScreencast(
	page: Page,
	options: ScreencastOptions,
	film: (director: Director, timeline: RecordingTimeline) => Promise<void>,
): Promise<ScreencastResult> {
	const pace = resolvePace(options.pace)
	const formats = options.formats ?? ['mp4', 'poster']
	const outputWidth = options.outputWidth ?? 1920
	const fps = options.fps ?? 30
	const loopCrossfadeMs = options.loopCrossfadeMs ?? pace.loopCrossfade
	const boundsMs = options.boundsMs === undefined ? DEFAULT_CLIP_BOUNDS_MS : options.boundsMs
	const mp4Crf = options.mp4Crf ?? 20
	const webmCrf = options.webmCrf ?? 33
	const posterQuality = options.posterQuality ?? 82
	const captureQuality = options.captureQuality ?? 95

	const timeline = options.timeline ?? options.director?.timeline ?? createRecordingTimeline()
	const camera = options.director?.camera ?? createCamera(timeline)
	const director =
		options.director ??
		createDirector(page, {
			camera,
			timeline,
			pace,
			pointer: options.pointer,
			startPoint: options.startPoint,
		})

	fs.mkdirSync(options.outputDir, {recursive: true})
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screencast-director-'))

	const cdp = await page.context().newCDPSession(page)
	const frames: CapturedFrame[] = []
	const writes: Promise<void>[] = []
	let screencastStarted = false

	cdp.on('Page.screencastFrame', ({data, sessionId}) => {
		if (!timeline.isPaused()) {
			const file = path.join(tempDir, `${String(frames.length).padStart(6, '0')}.jpg`)
			frames.push({file, atSec: timeline.elapsedSec()})
			writes.push(fs.promises.writeFile(file, Buffer.from(data, 'base64')))
		}
		void cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {})
	})

	try {
		const size = page.viewportSize() ?? {width: 1280, height: 800}
		const dpr = await page.evaluate(() => devicePixelRatio)

		await cdp.send('Page.startScreencast', {
			format: 'jpeg',
			quality: captureQuality,
			maxWidth: Math.round(size.width * dpr),
			maxHeight: Math.round(size.height * dpr),
			everyNthFrame: 1,
		})
		screencastStarted = true

		camera.take()
		const startedAtSec = timeline.elapsedSec()
		await film(director, timeline)
		const endedAtSec = timeline.elapsedSec()
		const track = camera.take()

		await cdp.send('Page.stopScreencast')
		screencastStarted = false
		await Promise.all(writes)
		await cdp.detach()

		if (frames.length < 2) {
			throw new Error(`Screencast "${options.name}" captured only ${frames.length} frame(s)`)
		}

		const durationSec = Math.max(0.001, endedAtSec - startedAtSec)
		if (boundsMs !== null) {
			const [minMs, maxMs] = boundsMs
			if (durationSec * 1000 < minMs || durationSec * 1000 > maxMs) {
				throw new Error(
					`Screencast "${options.name}" runs ${durationSec.toFixed(1)}s; keep clips within ${minMs / 1000}-${maxMs / 1000}s (or pass boundsMs: null)`,
				)
			}
		}

		// CDP emits frames only when pixels change; each frame lasts until the next one.
		const list = frames
			.map((frame, i) => {
				const until = i + 1 < frames.length ? frames[i + 1]!.atSec : endedAtSec
				const dur = Math.max(0.001, until - Math.max(frame.atSec, startedAtSec))
				return `file '${frame.file.replace(/'/g, "'\\''")}'\nduration ${dur.toFixed(4)}`
			})
			.join('\n')

		const concatFile = path.join(tempDir, 'frames.txt')
		const lastFile = frames[frames.length - 1]!.file.replace(/'/g, "'\\''")
		fs.writeFileSync(concatFile, `ffconcat version 1.0\n${list}\nfile '${lastFile}'\n`)

		const outputHeight = Math.round(((outputWidth * size.height) / size.width) / 2) * 2
		const z = shotExpression(track, s => s.scale, 1, startedAtSec)
		const cx = shotExpression(track, s => s.cx, 0.5, startedAtSec)
		const cy = shotExpression(track, s => s.cy, 0.5, startedAtSec)
		const zoompan = `zoompan=z='${z}':x='max(0,min(iw-iw/zoom,(${cx})*iw-iw/zoom/2))':y='max(0,min(ih-ih/zoom,(${cy})*ih-ih/zoom/2))':d=1:s=${outputWidth}x${outputHeight}:fps=${fps}`

		const fadeSec = loopCrossfadeMs > 0 ? Math.min(loopCrossfadeMs / 1000, durationSec / 3) : 0
		const graph =
			fadeSec > 0
				? [
						`[0:v]fps=${fps},${zoompan},format=yuv420p,setsar=1,split=2[body][head]`,
						`[head]trim=end_frame=1,loop=loop=${Math.ceil(fadeSec * fps) + 1}:size=1:start=0,setpts=N/(${fps}*TB)[first]`,
						`[body][first]xfade=transition=fade:duration=${fadeSec.toFixed(3)}:offset=${Math.max(0, durationSec - fadeSec).toFixed(3)}[out]`,
					].join(';')
				: `[0:v]fps=${fps},${zoompan},format=yuv420p,setsar=1[out]`

		const master = path.join(tempDir, 'master.mp4')
		await runFfmpeg([
			'-f',
			'concat',
			'-safe',
			'0',
			'-i',
			concatFile,
			'-filter_complex',
			graph,
			'-map',
			'[out]',
			'-c:v',
			'libx264',
			'-crf',
			'12',
			'-preset',
			'medium',
			'-pix_fmt',
			'yuv420p',
			master,
		])

		const result: ScreencastResult = {
			width: outputWidth,
			height: outputHeight,
			durationSec,
			frameCount: frames.length,
			omissions: timeline.getOmissions(),
			markers: timeline.getMarkers(),
		}

		if (formats.includes('mp4')) {
			const mp4Path = path.join(options.outputDir, `${options.name}.mp4`)
			await runFfmpeg([
				'-i',
				master,
				'-c:v',
				'libx264',
				'-crf',
				String(mp4Crf),
				'-preset',
				'slow',
				'-pix_fmt',
				'yuv420p',
				'-movflags',
				'+faststart',
				'-an',
				mp4Path,
			])
			result.mp4 = mp4Path
		}

		if (formats.includes('webm')) {
			const webmPath = path.join(options.outputDir, `${options.name}.webm`)
			await runFfmpeg([
				'-i',
				master,
				'-c:v',
				'libvpx-vp9',
				'-crf',
				String(webmCrf),
				'-b:v',
				'0',
				'-row-mt',
				'1',
				'-pix_fmt',
				'yuv420p',
				'-an',
				webmPath,
			])
			result.webm = webmPath
		}

		if (formats.includes('poster')) {
			const posterPath = path.join(options.outputDir, `${options.name}.webp`)
			await runFfmpeg([
				'-i',
				master,
				'-frames:v',
				'1',
				'-c:v',
				'libwebp',
				'-quality',
				String(posterQuality),
				posterPath,
			])
			result.poster = posterPath
		}

		return result
	} finally {
		if (screencastStarted) {
			await cdp.send('Page.stopScreencast').catch(() => {})
		}
		await cdp.detach().catch(() => {})
		fs.rmSync(tempDir, {recursive: true, force: true})
	}
}

/**
 * Captures a context-preserving WebP still of the page at device scale.
 * By default, `focus` is overscanned so surrounding UI stays visible (clamped to `maxScale`).
 * Set `detail: true` for a tight crop of a single widget/card.
 */
export async function captureStill(page: Page, options: StillOptions): Promise<StillResult> {
	const {
		outputPath,
		focus,
		maxScale = DEFAULT_MAX_STILL_ZOOM,
		detail = false,
		quality = 88,
		hideScrollbarsSelector,
	} = options

	fs.mkdirSync(path.dirname(outputPath), {recursive: true})
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screencast-still-'))

	try {
		if (hideScrollbarsSelector) {
			await page.evaluate(selector => {
				for (const el of document.querySelectorAll<HTMLElement>(selector)) {
					el.style.setProperty('display', 'none', 'important')
				}
			}, hideScrollbarsSelector)
		}

		const viewport = page.viewportSize() ?? {width: 1280, height: 800}
		const isLocator = (value: Locator | Region): value is Locator =>
			'boundingBox' in value && typeof value.boundingBox === 'function'
		let focusBox: Region | null = null
		if (focus) {
			focusBox = isLocator(focus) ? await focus.boundingBox() : focus
			if (!focusBox) {
				throw new Error(`Still focus target for "${outputPath}" has no visible bounds`)
			}
		}

		let clip: Region | undefined
		if (focusBox) {
			clip = detail
				? {
						x: Math.max(0, Math.round(focusBox.x)),
						y: Math.max(0, Math.round(focusBox.y)),
						width: Math.min(viewport.width - Math.max(0, Math.round(focusBox.x)), Math.round(focusBox.width)),
						height: Math.min(
							viewport.height - Math.max(0, Math.round(focusBox.y)),
							Math.round(focusBox.height),
						),
					}
				: overscan(focusBox, viewport, maxScale)
		}

		const pngPath = path.join(tempDir, 'still.png')
		await page.screenshot({
			path: pngPath,
			animations: 'disabled',
			caret: 'hide',
			style: '*{scrollbar-width:none !important} *::-webkit-scrollbar{display:none !important}',
			...(clip ? {clip} : {}),
		})

		await runFfmpeg([
			'-i',
			pngPath,
			'-c:v',
			'libwebp',
			'-quality',
			String(quality),
			'-compression_level',
			'6',
			outputPath,
		])

		const dims = await probeDimensions(outputPath)
		return {path: outputPath, ...dims}
	} finally {
		fs.rmSync(tempDir, {recursive: true, force: true})
	}
}
